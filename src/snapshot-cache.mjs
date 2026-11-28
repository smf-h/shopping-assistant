import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LRUCache } from 'lru-cache';
import writeFileAtomic from 'write-file-atomic';
import lockfile from 'proper-lockfile';
import pLimit from 'p-limit';
import { z } from 'zod';

const defaultDirectory = fileURLToPath(new URL('../data/cache/', import.meta.url));
// 实例之间共用进程内队列；文件锁继续负责其他进程。
const fileQueues = new Map();

async function withFileQueue(file, operation) {
  const resolved = path.resolve(file);
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  let queue = fileQueues.get(key);
  if (!queue) {
    queue = { limit: pLimit(1), users: 0 };
    fileQueues.set(key, queue);
  }
  queue.users += 1;
  try { return await queue.limit(operation); }
  finally {
    queue.users -= 1;
    if (queue.users === 0) fileQueues.delete(key);
  }
}

const recordSchema = z.object({
  version: z.literal(1),
  keyHash: z.string().regex(/^[a-f0-9]{64}$/),
  storedAt: z.string().datetime({ precision: 3 }),
  expiresAt: z.string().datetime({ precision: 3 }),
  value: z.json(),
}).strict().refine((record) => Date.parse(record.expiresAt) > Date.parse(record.storedAt), {
  message: 'expiresAt 必须晚于 storedAt',
});

function fingerprint(fileStat) {
  return `${fileStat.dev}:${fileStat.ino}:${fileStat.size}:${fileStat.mtimeNs}:${fileStat.ctimeNs}`;
}

async function statRecord(file) {
  try {
    const fileStat = await stat(file, { bigint: true });
    if (!fileStat.isFile()) throw new Error(`缓存记录不是普通文件：${file}`);
    return fileStat;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * 商品快照缓存。maxEntries 只限制内存；磁盘每个 key 保存一个最新快照。
 * 过期记录保留供调用方显式读取，缓存不会修改原始 value.collectedAt。
 */
export class SnapshotCache {
  constructor({ directory = defaultDirectory, ttlMs = 300_000, maxEntries = 200, now = Date.now } = {}) {
    if (typeof directory !== 'string' || !directory.trim()) throw new TypeError('缓存 directory 必须是非空路径字符串');
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new RangeError('缓存 ttlMs 必须为正的安全整数');
    if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0) throw new RangeError('缓存 maxEntries 必须为正的安全整数');
    if (typeof now !== 'function') throw new TypeError('缓存 now 必须是时钟函数');
    this.directory = path.resolve(directory);
    this.ttlMs = ttlMs;
    this.now = now;
    // 不启用 LRU 自带的到期删除，显式读取时仍需取得过期快照。
    this.memory = new LRUCache({ max: maxEntries });
  }

  identify(key) {
    if (typeof key !== 'string' || !key.trim()) throw new TypeError('缓存 key 必须是非空字符串');
    const hash = createHash('sha256').update(key).digest('hex');
    return { hash, file: path.join(this.directory, `${hash}.json`) };
  }

  currentTime() {
    const value = this.now();
    if (!Number.isSafeInteger(value) || !Number.isFinite(new Date(value).getTime())) {
      throw new RangeError('缓存时钟必须返回有效的整数毫秒时间戳');
    }
    return value;
  }

  metadata(record, hit) {
    const now = this.currentTime();
    const storedAt = Date.parse(record.storedAt);
    if (now < storedAt) throw new Error('当前时钟早于缓存写入时间，无法可靠计算缓存年龄');
    return {
      hit,
      storedAt: record.storedAt,
      expiresAt: record.expiresAt,
      ageMs: now - storedAt,
      stale: now >= Date.parse(record.expiresAt),
    };
  }

  async withLock(file, operation) {
    // Windows 的原子替换可能与打开中的读句柄冲突；同 key 的协作读写共用短锁。
    return withFileQueue(file, async () => {
      const release = await lockfile.lock(file, {
        realpath: false,
        stale: 10_000,
        // 跨进程占用最多等待约 5 秒；权限或持续占用错误仍向上传递。
        retries: { retries: 25, factor: 1, minTimeout: 200, maxTimeout: 200, randomize: false },
      });
      try { return await operation(); }
      finally { await release(); }
    });
  }

  async get(key, { allowStale = false } = {}) {
    if (typeof allowStale !== 'boolean') throw new TypeError('allowStale 必须是布尔值');
    const { hash, file } = this.identify(key);
    try {
      const directoryStat = await stat(this.directory);
      if (!directoryStat.isDirectory()) throw new Error(`缓存目录被其他文件占据：${this.directory}`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.memory.delete(hash);
      return null;
    }
    return this.withLock(file, () => this.readSnapshot(hash, file, allowStale));
  }

  async readSnapshot(hash, file, allowStale) {
    const before = await statRecord(file);
    if (!before) {
      this.memory.delete(hash);
      return null;
    }
    const cached = this.memory.get(hash);
    let record;
    if (cached?.fingerprint === fingerprint(before)) {
      record = cached.record;
    } else {
      let encoded;
      try { encoded = await readFile(file, 'utf8'); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        this.memory.delete(hash);
        return null;
      }
      try { record = recordSchema.parse(JSON.parse(encoded)); }
      catch (error) { throw new Error(`缓存记录损坏或格式不受支持：${file}`, { cause: error }); }
      if (record.keyHash !== hash) throw new Error(`缓存记录与请求 key 不匹配：${file}`);
      const after = await statRecord(file);
      if (after && fingerprint(before) === fingerprint(after)) {
        this.memory.set(hash, { record, fingerprint: fingerprint(after) });
      } else {
        // 原子替换发生于读取期间：返回这次读到的完整快照，后续读取再核对磁盘。
        this.memory.delete(hash);
      }
    }
    const metadata = this.metadata(record, true);
    if (metadata.stale && !allowStale) return null;
    return { value: structuredClone(record.value), metadata };
  }

  async set(key, value) {
    const { hash, file } = this.identify(key);
    // 拒绝 undefined、函数、非有限数值等会被 JSON 静默改变的输入。
    const snapshot = z.json().parse(value);
    const storedAt = this.currentTime();
    const expiresAt = storedAt + this.ttlMs;
    if (!Number.isSafeInteger(expiresAt) || !Number.isFinite(new Date(expiresAt).getTime())) {
      throw new RangeError('缓存过期时间超出有效时间范围');
    }
    const record = {
      version: 1, keyHash: hash,
      storedAt: new Date(storedAt).toISOString(),
      expiresAt: new Date(expiresAt).toISOString(),
      value: snapshot,
    };
    await mkdir(this.directory, { recursive: true });
    return this.withLock(file, async () => {
      this.memory.delete(hash);
      await writeFileAtomic(file, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
      // 不把刚写的值与另一个并发写入的文件指纹误配对。
      this.memory.delete(hash);
      return this.metadata(record, false);
    });
  }

  async delete(key) {
    const { hash, file } = this.identify(key);
    this.memory.delete(hash);
    if (!await statRecord(file)) return false;
    return this.withLock(file, async () => {
      this.memory.delete(hash);
      try { await unlink(file); return true; }
      catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
    });
  }
}
