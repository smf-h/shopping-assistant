import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SessionStore } from '../src/session-store.mjs';

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'shopping-session-store-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return path.join(directory, 'web-session.json');
}

function state(overrides = {}) {
  return {
    revision: 2, mode: 'demo', status: 'done',
    messages: [{ role: 'user', content: '100 元以内，想买个电热水壶。' }],
    view: { title: '电热水壶', products: [], dimensions: [], recommendation: '测试建议', note: null },
    notice: '已取得 1 件商品资料。', stats: { cards: 1, details: 0 },
    clarifyOptions: [], demoCategory: 'kettle',
    lastPlan: { action: 'search', query: '电热水壶' },
    lastProducts: [], lastCards: [], lastCursor: { '电热水壶|relevance': 'done' },
    lastCachedSearch: false, lastSearches: [], lastSeen: [], lastDirect: false, lastStats: null,
    ...overrides,
  };
}

test('会话记录原子写入后可由新实例读取', async (t) => {
  const file = await fixture(t);
  const first = new SessionStore({ file, debounceMs: 0 });
  assert.equal(await first.flush(), undefined);
  first.schedule(state());
  const writtenAt = await first.flush();
  assert.match(writtenAt, /^\d{4}-\d{2}-\d{2}T/);

  const second = new SessionStore({ file });
  const record = await second.load();
  assert.equal(record.savedAt, writtenAt);
  assert.deepEqual(record.state, state());
  assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 1);
});

test('连续状态只保留最后一次，立即落盘可读到最新值', async (t) => {
  const file = await fixture(t);
  const store = new SessionStore({ file, debounceMs: 60_000 });
  store.schedule(state({ revision: 1, notice: '第一条' }));
  store.schedule(state({ revision: 2, notice: '第二条' }));
  await store.flush();
  const loaded = await new SessionStore({ file }).load();
  assert.equal(loaded.state.revision, 2);
  assert.equal(loaded.state.notice, '第二条');
});

test('损坏记录移到旁边并保留具体原因，不阻断下次保存', async (t) => {
  const file = await fixture(t);
  await writeFile(file, '{"version":1,"broken":', 'utf8');
  const errors = [];
  const store = new SessionStore({ file, onError: error => errors.push(error) });
  assert.equal(await store.load(), null);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /损坏|版本/);
  const names = await readdir(path.dirname(file));
  assert.ok(names.some(name => name.startsWith('web-session.json.corrupt-')), names.join(','));

  store.schedule(state({ notice: '重建后的记录' }));
  await store.flush();
  const loaded = await new SessionStore({ file }).load();
  assert.equal(loaded.state.notice, '重建后的记录');
});

test('不可持久化的状态明确失败，随后仍能保存合法状态', async (t) => {
  const file = await fixture(t);
  const store = new SessionStore({ file });
  store.schedule(state({ status: 'unknown-status' }));
  await assert.rejects(store.flush(), /选购记录状态不是可持久化的 JSON 数据/);
  store.schedule(state({ notice: '恢复后写入' }));
  await store.flush();
  assert.equal((await new SessionStore({ file }).load()).state.notice, '恢复后写入');
});

test('清空记录后新实例读取为空', async (t) => {
  const file = await fixture(t);
  const store = new SessionStore({ file });
  store.schedule(state());
  await store.flush();
  await store.clear();
  assert.equal(await new SessionStore({ file }).load(), null);
  assert.deepEqual(await readdir(path.dirname(file)), []);
});
