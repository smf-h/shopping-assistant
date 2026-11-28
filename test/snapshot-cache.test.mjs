import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import path from 'node:path';
import lockfile from 'proper-lockfile';
import { SnapshotCache } from '../src/snapshot-cache.mjs';

const epoch = Date.parse('2026-11-28T00:00:00.000Z');
const recordName = (key) => `${createHash('sha256').update(key).digest('hex')}.json`;

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'shopping-snapshot-cache-'));
  assert.equal(path.dirname(path.resolve(directory)), path.resolve(tmpdir()));
  assert.ok(path.basename(directory).startsWith('shopping-snapshot-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('新实例从磁盘读取缓存，保留商品采集时间并显示缓存年龄', async (t) => {
  const directory = await fixture(t);
  let now = epoch;
  const value = { title: '仅供测试的商品', collectedAt: '2026-11-27T23:00:00.000Z', price: 45 };
  const first = new SnapshotCache({ directory, ttlMs: 10_000, now: () => now });
  const written = await first.set('detail:example', value);
  assert.deepEqual(written, { hit: false, storedAt: new Date(epoch).toISOString(), expiresAt: new Date(epoch + 10_000).toISOString(), ageMs: 0, stale: false });
  now += 1234;
  const second = new SnapshotCache({ directory, now: () => now });
  const result = await second.get('detail:example');
  assert.deepEqual(result.value, value);
  assert.equal(result.metadata.ageMs, 1234);
  assert.equal(result.metadata.hit, true);
  assert.equal(result.value.collectedAt, value.collectedAt);
});

test('到期后默认miss，显式允许才返回带stale标记的历史快照', async (t) => {
  const directory = await fixture(t);
  let now = epoch;
  const cache = new SnapshotCache({ directory, ttlMs: 100, now: () => now });
  await cache.set('query', { price: 45 });
  now += 100;
  assert.equal(await cache.get('query'), null);
  assert.equal((await readdir(directory)).length, 1, '过期并不删除历史记录');
  const result = await cache.get('query', { allowStale: true });
  assert.equal(result.metadata.stale, true);
  assert.equal(result.metadata.ageMs, 100);
  assert.deepEqual(result.value, { price: 45 });
});

test('key只参与哈希，不得产生目录穿越或用户输入文件名', async (t) => {
  const directory = await fixture(t);
  const cache = new SnapshotCache({ directory, now: () => epoch });
  const key = '../../private/无线鼠标?price=100';
  await cache.set(key, { count: 1 });
  assert.deepEqual(await readdir(directory), [recordName(key)]);
  assert.equal((await cache.get(key)).value.count, 1);
});

test('调用方修改返回对象不影响后续缓存，其他实例的刷新不会被旧内存遮盖', async (t) => {
  const directory = await fixture(t);
  const first = new SnapshotCache({ directory, now: () => epoch });
  const second = new SnapshotCache({ directory, now: () => epoch });
  await first.set('detail', { price: { amount: 45 } });
  const result = await first.get('detail');
  result.value.price.amount = 1;
  assert.equal((await first.get('detail')).value.price.amount, 45);
  await second.set('detail', { price: { amount: 69 } });
  assert.equal((await first.get('detail')).value.price.amount, 69);
});

test('缺少缓存目录视为miss；损坏JSON、错误版本和错误key直接抛错', async (t) => {
  const directory = await fixture(t);
  const cache = new SnapshotCache({ directory: path.join(directory, 'new'), now: () => epoch });
  assert.equal(await cache.get('missing'), null);
  const active = new SnapshotCache({ directory, now: () => epoch });
  const file = path.join(directory, recordName('broken'));
  await writeFile(file, '{broken', 'utf8');
  await assert.rejects(active.get('broken'), /损坏或格式不受支持/);
  await active.set('broken', { ok: true });
  const record = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...record, version: 2 }), 'utf8');
  await assert.rejects(active.get('broken'), /损坏或格式不受支持/);
  await writeFile(file, JSON.stringify({ ...record, keyHash: '0'.repeat(64) }), 'utf8');
  await assert.rejects(active.get('broken'), /key 不匹配/);
});

test('同key并发写入始终是完整JSON，最终内容对应某一完整写入', async (t) => {
  const directory = await fixture(t);
  const first = new SnapshotCache({ directory, now: () => epoch });
  const second = new SnapshotCache({ directory, now: () => epoch });
  await first.set('same', { sequence: -1, payload: 'initial' });
  const values = Array.from({ length: 20 }, (_, sequence) => ({ sequence, payload: String(sequence).repeat(1000) }));
  let finished = false;
  let observed = 0;
  const writing = Promise.all(values.map((value, index) => (index % 2 ? first : second).set('same', value)))
    .finally(() => { finished = true; });
  const reading = (async () => {
    while (!finished) {
      const result = await first.get('same');
      assert.ok(result.value.sequence === -1 || values.some((value) => value.sequence === result.value.sequence && value.payload === result.value.payload));
      observed += 1;
    }
  })();
  const outcomes = await Promise.allSettled([writing, reading]);
  for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
  assert.ok(observed > 0, '写入进行中实际检查过磁盘JSON');
  const result = await first.get('same');
  assert.ok(values.some((value) => value.sequence === result.value.sequence && value.payload === result.value.payload));
  const disk = JSON.parse(await readFile(path.join(directory, recordName('same')), 'utf8'));
  assert.deepEqual(result.value, disk.value);
});

test('无效配置、key、非JSON值和无效时钟快速失败', async (t) => {
  const directory = await fixture(t);
  for (const ttlMs of [0, -1, NaN, Infinity, 1.5]) assert.throws(() => new SnapshotCache({ directory, ttlMs }), /ttlMs/);
  for (const maxEntries of [0, -1, 1.5]) assert.throws(() => new SnapshotCache({ directory, maxEntries }), /maxEntries/);
  assert.throws(() => new SnapshotCache({ directory: '' }), /directory/);
  assert.throws(() => new SnapshotCache({ directory, now: 1 }), /时钟函数/);
  const cache = new SnapshotCache({ directory, now: () => epoch });
  for (const key of ['', '  ', null, 1]) await assert.rejects(cache.get(key), /key/);
  await assert.rejects(cache.set('key', { price: Infinity }));
  await assert.rejects(cache.set('key', undefined));
  await assert.rejects(cache.get('key', { allowStale: 'yes' }), /布尔值/);
  await assert.rejects(new SnapshotCache({ directory, now: () => NaN }).set('key', {}), /时钟/);
});

test('目录被文件占据等文件系统错误不会被当作miss吞掉', async (t) => {
  const directory = await fixture(t);
  const file = path.join(directory, 'not-directory');
  await writeFile(file, 'occupied', 'utf8');
  const cache = new SnapshotCache({ directory: file, now: () => epoch });
  await assert.rejects(cache.get('key'));
  await assert.rejects(cache.set('key', { ok: true }));
  const recordDirectory = path.join(directory, recordName('directory'));
  await mkdir(recordDirectory);
  await assert.rejects(new SnapshotCache({ directory }).get('directory'), /不是普通文件/);
});

test('删除支持重复调用，删除后内存也不能继续命中', async (t) => {
  const directory = await fixture(t);
  const cache = new SnapshotCache({ directory, now: () => epoch });
  await cache.set('delete', { ok: true });
  await cache.get('delete');
  assert.equal(await cache.delete('delete'), true);
  assert.equal(await cache.get('delete'), null);
  assert.equal(await cache.delete('delete'), false);
});

test('独立子进程写入与当前进程读取共用文件锁，不产生半份记录', { timeout: 15_000 }, async (t) => {
  const directory = await fixture(t);
  const cache = new SnapshotCache({ directory, now: () => epoch });
  await cache.set('cross-process', { sequence: -1, payload: 'initial' });
  const source = new URL('../src/snapshot-cache.mjs', import.meta.url).href;
  const script = `
    const {SnapshotCache}=await import(process.argv[1]);
    const writer=new SnapshotCache({directory:process.argv[2],now:()=>Number(process.argv[3])});
    for(let i=0;i<10;i++)await writer.set('cross-process',{sequence:i,payload:String(i).repeat(1000)});
  `;
  let finished = false;
  const writing = new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, source, directory, String(epoch)], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    child.stderr.on('data', (chunk) => { errors += chunk.toString(); });
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error(`子进程缓存写入失败（${code}）：${errors}`)));
  }).finally(() => { finished = true; });
  const reading = (async () => {
    while (!finished) {
      const result = await cache.get('cross-process');
      assert.ok(result.value.sequence === -1 || result.value.payload === String(result.value.sequence).repeat(1000));
    }
  })();
  for (const result of await Promise.allSettled([writing, reading])) if (result.status === 'rejected') throw result.reason;
  const result = await cache.get('cross-process');
  assert.equal(result.value.sequence, 9);
  assert.equal(result.value.payload, '9'.repeat(1000));
});

test('短暂外部锁超过旧等待预算时仍可完成，保留跨进程互斥', { timeout: 10_000 }, async (t) => {
  const directory = await fixture(t);
  const cache = new SnapshotCache({ directory, now: () => epoch });
  await cache.set('temporarily-held', { price: 45 });
  const file = path.join(directory, recordName('temporarily-held'));
  const release = await lockfile.lock(file, { realpath: false });
  const unlock = new Promise((resolve, reject) => {
    setTimeout(() => { release().then(resolve, reject); }, 1500);
  });
  const outcomes = await Promise.allSettled([cache.get('temporarily-held'), unlock]);
  for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
  assert.equal(outcomes[0].value.value.price, 45);
});
