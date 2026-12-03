import { mkdir, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import writeFileAtomic from 'write-file-atomic';
import { z } from 'zod';

const defaultFile = fileURLToPath(new URL('../data/session/web-session.json', import.meta.url));

const Status = z.enum([
  'idle', 'working', 'waiting_browser', 'clarify', 'done', 'empty', 'blocked', 'error', 'cancelled', 'interrupted',
]);
const Message = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string(),
}).strict();
const Cursor = z.union([z.literal('done'), z.number().int().positive()]);

/**
 * 可在进程重启后恢复的网页会话状态。
 * 浏览器待操作任务（pending/sessionId）不在其中：它只属于原工具进程，不能跨进程复活。
 */
export const PersistedSession = z.object({
  revision: z.number().int().nonnegative(),
  mode: z.enum(['demo', 'live']).nullable(),
  status: Status,
  messages: z.array(Message).max(24),
  view: z.json().nullable(),
  notice: z.string().nullable(),
  stats: z.json().nullable(),
  clarifyOptions: z.array(z.string()).max(4),
  demoCategory: z.enum(['mouse', 'kettle']).nullable(),
  lastPlan: z.json().nullable(),
  lastProducts: z.array(z.json()).max(500),
  lastCards: z.array(z.json()).max(400),
  lastCursor: z.record(z.string(), Cursor),
  lastCachedSearch: z.boolean(),
  lastSearches: z.array(z.json()).max(20),
  lastSeen: z.array(z.string()).max(400),
  lastDirect: z.boolean(),
  lastStats: z.json().nullable(),
}).strict();

const SessionRecord = z.object({
  version: z.literal(1),
  savedAt: z.string().datetime({ precision: 3 }),
  state: PersistedSession,
}).strict();

/**
 * 网页会话的本机 JSON 存储：一次只保留最新状态，原子替换写入。
 * 同一实例内的写入串行；多个服务进程共用一个文件时以最后写入为准，不作为并发存储使用。
 */
export class SessionStore {
  constructor({ file = defaultFile, debounceMs = 150, now = Date.now, onError = null } = {}) {
    if (typeof file !== 'string' || !file.trim()) throw new TypeError('选购记录 file 必须是非空路径字符串');
    if (!Number.isInteger(debounceMs) || debounceMs < 0 || debounceMs > 60_000) {
      throw new RangeError('选购记录 debounceMs 必须是 0–60000 的整数');
    }
    if (typeof now !== 'function') throw new TypeError('选购记录 now 必须是时钟函数');
    if (onError !== null && typeof onError !== 'function') throw new TypeError('选购记录 onError 必须是函数或 null');
    this.file = path.resolve(file);
    this.debounceMs = debounceMs;
    this.now = now;
    this.onError = onError;
    this.pending = null;
    this.timer = null;
    this.chain = Promise.resolve();
    this.savedAt = null;
    this.lastError = null;
    this.lastReported = null;
  }

  report(error) {
    this.lastError = error;
    // 持续失败时同一原因只报告一次，避免每次保存都刷屏。
    if (error.message === this.lastReported) return;
    this.lastReported = error.message;
    this.onError?.(error);
  }

  currentTime() {
    const value = new Date(this.now());
    if (!Number.isFinite(value.getTime())) throw new RangeError('选购记录时钟必须返回有效时间');
    return value.toISOString();
  }

  /** 读取上次保存的状态；文件不存在返回 null，损坏记录移到旁边后返回 null。 */
  async load() {
    let encoded;
    try {
      encoded = await readFile(this.file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error(`读取选购记录失败：${this.file}`, { cause: error });
    }
    try {
      const record = SessionRecord.parse(JSON.parse(encoded));
      this.savedAt = record.savedAt;
      this.lastError = null;
      this.lastReported = null;
      return { state: record.state, savedAt: record.savedAt };
    } catch (error) {
      const target = await this.quarantine();
      const wrapped = new Error(`选购记录损坏或版本不受支持，已移到 ${path.basename(target)}，本轮从空状态开始。`, { cause: error });
      this.report(wrapped);
      return null;
    }
  }

  async quarantine() {
    const stamp = this.currentTime().replace(/[:.]/g, '-');
    const target = `${this.file}.corrupt-${stamp}`;
    await mkdir(path.dirname(this.file), { recursive: true });
    await rename(this.file, target);
    return target;
  }

  /** 延迟合并写入；同一批状态只保留最后一次。 */
  schedule(state) {
    this.pending = state;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush().catch(error => this.report(error));
    }, this.debounceMs);
    this.timer.unref?.();
  }

  /** 立即写入尚未落盘的最新状态。 */
  async flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const state = this.pending;
    this.pending = null;
    const write = this.chain.then(async () => {
      if (state === null) return undefined;
      return this.write(state);
    });
    // 单次失败不能阻断后续保存；本次调用仍把具体错误交给调用方。
    this.chain = write.catch(() => {});
    return write;
  }

  async write(state) {
    let snapshot;
    try {
      // 去掉 undefined 等 JSON 无法表达的值，再按持久化结构校验。
      snapshot = PersistedSession.parse(JSON.parse(JSON.stringify(state)));
    } catch (error) {
      throw new Error('选购记录状态不是可持久化的 JSON 数据', { cause: error });
    }
    const record = { version: 1, savedAt: this.currentTime(), state: snapshot };
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeFileAtomic(this.file, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
    this.savedAt = record.savedAt;
    this.lastError = null;
    this.lastReported = null;
    return record.savedAt;
  }

  /** 用户开始新选购或历史损坏时清掉本机记录。 */
  async clear() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending = null;
    const remove = this.chain.then(async () => {
      try { await unlink(this.file); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      this.savedAt = null;
      this.lastError = null;
      this.lastReported = null;
    });
    this.chain = remove.catch(() => {});
    return remove;
  }
}
