import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ShoppingWebSession } from '../src/web-session.mjs';
import { SessionStore } from '../src/session-store.mjs';

const tools = { close: async () => {} };

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'shopping-web-session-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return path.join(directory, 'web-session.json');
}

test('重启后恢复历史样例的对话与商品结果，追问沿用原会话', async (t) => {
  const file = await fixture(t);
  const first = new ShoppingWebSession({ tools, store: new SessionStore({ file }) });
  assert.equal(await first.restore(), false);
  first.demo('kettle');
  await first.flush();
  const before = first.snapshot();

  const second = new ShoppingWebSession({ tools, store: new SessionStore({ file }) });
  assert.equal(await second.restore(), true);
  const restored = second.snapshot();
  assert.equal(restored.mode, 'demo');
  assert.equal(restored.status, 'done');
  assert.deepEqual(restored.messages, before.messages);
  assert.deepEqual(restored.view.products, before.view.products);
  assert.equal(restored.persistence.restored, true);
  assert.match(restored.persistence.savedAt, /^\d{4}-\d{2}-\d{2}T/);

  second.message('预算改到 80 元');
  assert.match(second.snapshot().messages.at(-1).content, /80 元预算/);
  assert.equal(second.snapshot().status, 'done');
});

test('服务停止时正在取数，重启后标记为中断并保留已取得资料', async (t) => {
  const file = await fixture(t);
  const first = new ShoppingWebSession({ tools, store: new SessionStore({ file }) });
  await first.restore();
  first.demo('mouse');
  first.update({ status: 'working', notice: '正在苏宁搜索「无线鼠标」第 1 页…' });
  await first.flush();

  const second = new ShoppingWebSession({ tools, store: new SessionStore({ file }) });
  assert.equal(await second.restore(), true);
  const restored = second.snapshot();
  assert.equal(restored.status, 'interrupted');
  assert.match(restored.notice, /中断/);
  assert.match(restored.notice, /重新发起查询/);
  assert.equal(restored.pending, null);
  assert.equal(restored.view.products.length, 3, '已取得的商品资料不能因重启丢失');
});

test('开始新选购会删除本机记录，重启后回到首页', async (t) => {
  const file = await fixture(t);
  const first = new ShoppingWebSession({ tools, store: new SessionStore({ file }) });
  await first.restore();
  first.demo('mouse');
  await first.flush();
  await first.reset();
  assert.deepEqual(await readdir(path.dirname(file)), []);

  const second = new ShoppingWebSession({ tools, store: new SessionStore({ file }) });
  assert.equal(await second.restore(), false);
  assert.equal(second.snapshot().status, 'idle');
  assert.equal(second.snapshot().view, null);
});

test('正常关闭也会把尚未落盘的最新状态写入磁盘', async (t) => {
  const file = await fixture(t);
  const first = new ShoppingWebSession({ tools, store: new SessionStore({ file, debounceMs: 60_000 }) });
  await first.restore();
  first.demo('mouse');
  await first.close();

  const second = new ShoppingWebSession({ tools, store: new SessionStore({ file }) });
  assert.equal(await second.restore(), true);
  assert.equal(second.snapshot().mode, 'demo');
  assert.equal(second.snapshot().view.products.length, 3);
});
