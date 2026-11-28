import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { BrowserPool } from '../src/browser-pool.mjs';
import { createBrowserLauncher } from '../src/browser.mjs';

class FakePage {
  closed = false;
  isClosed() { return this.closed; }
}

class FakeContext extends EventEmitter {
  closeCount = 0;
  pageList = [new FakePage()];
  pages() { return this.pageList.filter((page) => !page.isClosed()); }
  async newPage() { const page = new FakePage(); this.pageList.push(page); return page; }
  async close() {
    if (this.closeCount) return;
    this.closeCount += 1;
    for (const page of this.pageList) page.closed = true;
    this.emit('close');
  }
}

async function deadline(promise, ms = 1000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('本地浏览器池测试超时')), ms); })]); }
  finally { clearTimeout(timer); }
}

test('成功归还后复用同一个浏览器和页面，旧lease关闭不会伤及新任务', async () => {
  let launches = 0;
  const context = new FakeContext();
  const pool = new BrowserPool({ launchBrowser: async () => { launches += 1; return context; } });
  try {
    const first = await pool.acquire('suning');
    assert.equal(first.reused, false);
    await first.release();
    const second = await pool.acquire('suning');
    assert.equal(second.reused, true);
    assert.equal(second.context, first.context);
    assert.equal(second.page, first.page);
    assert.equal(launches, 1);
    await first.close();
    assert.equal(context.closeCount, 0);
    await second.close();
    assert.equal(context.closeCount, 1);
    await second.close();
    assert.equal(context.closeCount, 1);
  } finally { await pool.closeAll(); }
});

test('同平台占用立即报错，其他平台可以独立取得浏览器', async () => {
  const pool = new BrowserPool({ launchBrowser: async () => new FakeContext() });
  try {
    const first = await pool.acquire('suning');
    await assert.rejects(pool.acquire('suning'), { code: 'BROWSER_BUSY' });
    const second = await pool.acquire('apple');
    assert.notEqual(second.context, first.context);
    await first.release();
    await second.release();
  } finally { await pool.closeAll(); }
});

test('启动失败释放占用，下一次可以重新启动', async () => {
  let launches = 0;
  const pool = new BrowserPool({ launchBrowser: async () => {
    launches += 1;
    if (launches === 1) throw new Error('本地启动失败');
    return new FakeContext();
  } });
  try {
    await assert.rejects(pool.acquire('suning'), /本地启动失败/);
    assert.equal(pool.entries.size, 0);
    const lease = await pool.acquire('suning');
    assert.equal(lease.reused, false);
    await lease.release();
  } finally { await pool.closeAll(); }
});

test('closeAll等待启动中的上下文关闭，并拒绝后续任务', async () => {
  let releaseLaunch;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const context = new FakeContext();
  const pool = new BrowserPool({ launchBrowser: () => { markStarted(); return new Promise((resolve) => { releaseLaunch = resolve; }); } });
  const acquiring = pool.acquire('suning');
  const rejected = assert.rejects(acquiring, { code: 'BROWSER_POOL_CLOSED' });
  await started;
  const closing = pool.closeAll();
  assert.equal(pool.closing, true);
  releaseLaunch(context);
  await closing;
  await rejected;
  assert.equal(context.closeCount, 1);
  assert.equal(pool.entries.size, 0);
  await pool.closeAll();
  await assert.rejects(pool.acquire('suning'), { code: 'BROWSER_POOL_CLOSED' });
});

test('归还后到达闲置期限自动关闭；未归还的人工操作任务不会闲置关闭', async () => {
  const contexts = [];
  const pool = new BrowserPool({ idleTimeoutMs: 20, launchBrowser: async () => {
    const context = new FakeContext(); contexts.push(context); return context;
  } });
  try {
    const lease = await pool.acquire('suning');
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(lease.context.closeCount, 0);
    const closed = once(lease.context, 'close');
    await lease.release();
    await deadline(closed);
    assert.equal(pool.entries.size, 0);
    const next = await pool.acquire('suning');
    assert.equal(next.reused, false);
    assert.equal(contexts.length, 2);
    await next.close();
  } finally { await pool.closeAll(); }
});

test('用户手动关闭浏览器后，下次可以新开且旧lease不影响新实例', async () => {
  const pool = new BrowserPool({ launchBrowser: async () => new FakeContext() });
  try {
    const first = await pool.acquire('suning');
    await first.context.close();
    const second = await pool.acquire('suning');
    assert.equal(second.reused, false);
    assert.notEqual(first.context, second.context);
    await first.release();
    await first.close();
    assert.equal(second.context.closeCount, 0);
    await second.release();
  } finally { await pool.closeAll(); }
});

test('用户只关闭页面时，下次在仍存活的上下文创建新页面', async () => {
  const pool = new BrowserPool({ launchBrowser: async () => new FakeContext() });
  try {
    const first = await pool.acquire('suning');
    await first.release();
    first.page.closed = true;
    const second = await pool.acquire('suning');
    assert.equal(second.reused, true);
    assert.notEqual(second.page, first.page);
    assert.equal(second.page.isClosed(), false);
    await second.release();
  } finally { await pool.closeAll(); }
});

test('一个浏览器关闭失败时仍关闭其他平台，并把错误暴露给调用方', async () => {
  const bad = new FakeContext();
  bad.close = async () => { throw new Error('本地关闭失败'); };
  const good = new FakeContext();
  const pool = new BrowserPool({ launchBrowser: async (platform) => platform === 'suning' ? bad : good });
  await pool.acquire('suning');
  await pool.acquire('apple');
  await assert.rejects(pool.closeAll(), (error) => error instanceof AggregateError && error.errors.some((cause) => cause.message === '本地关闭失败'));
  assert.equal(good.closeCount, 1);
});

test('close事件先到达时仍等待关闭promise，期间不能重开相同平台', async () => {
  let finishClose;
  const context = new FakeContext();
  context.close = async () => {
    context.emit('close');
    await new Promise((resolve) => { finishClose = resolve; });
  };
  const pool = new BrowserPool({ launchBrowser: async () => context });
  const lease = await pool.acquire('suning');
  let fromCloseEvent;
  context.on('close', () => { fromCloseEvent = assert.rejects(pool.acquire('suning'), { code: 'BROWSER_BUSY' }); });
  const closing = lease.close();
  await fromCloseEvent;
  await assert.rejects(pool.acquire('suning'), { code: 'BROWSER_BUSY' });
  finishClose();
  await closing;
  assert.equal(pool.entries.size, 0);
  await pool.closeAll();
});

test('专用资料目录跨进程互斥，手动关闭和启动失败均释放锁', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'shopping-browser-pool-'));
  const createLauncher = () => createBrowserLauncher({ profileRoot: directory, launchPersistentContext: async () => new FakeContext() });
  let context;
  try {
    context = await createLauncher()('suning');
    const browserModule = new URL('../src/browser.mjs', import.meta.url).href;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import {createBrowserLauncher} from ${JSON.stringify(browserModule)};
      const launch = createBrowserLauncher({profileRoot:process.argv[1],launchPersistentContext:async()=>{throw new Error('不应该启动浏览器');}});
      try {await launch('suning');process.exitCode=1;}catch(error){if(error.code==='BROWSER_PROFILE_BUSY')console.log(error.code);else throw error;}
    `, directory], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout.trim(), 'BROWSER_PROFILE_BUSY');
    // 模拟使用者关闭原生窗口：触发原始事件，不经过包装后的close方法。
    context.emit('close');
    const replacement = await createLauncher()('suning');
    await replacement.close();
    const failure = createBrowserLauncher({ profileRoot: directory, launchPersistentContext: async () => { throw new Error('本地Chrome启动失败'); } });
    await assert.rejects(failure('suning'), /本地Chrome启动失败/);
    const afterFailure = await createLauncher()('suning');
    await afterFailure.close();
  } finally {
    if (context) await context.close();
    // 删除前核对mkdtemp生成的绝对目录，绝不递归操作其他路径。
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith('shopping-browser-pool-'));
    await rm(directory, { recursive: true, force: true });
  }
});

test('资料目录锁持续到close promise完成，重复close不会提前释放锁', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'shopping-browser-pool-'));
  let finishClose;
  const context = new FakeContext();
  context.close = async () => {
    context.emit('close');
    await new Promise((resolve) => { finishClose = resolve; });
  };
  const launch = createBrowserLauncher({ profileRoot: directory, launchPersistentContext: async () => context });
  const nextLaunch = createBrowserLauncher({ profileRoot: directory, launchPersistentContext: async () => new FakeContext() });
  try {
    const current = await launch('suning');
    const closing = current.close();
    assert.equal(current.close(), closing);
    await assert.rejects(nextLaunch('suning'), { code: 'BROWSER_PROFILE_BUSY' });
    finishClose();
    await closing;
    const next = await nextLaunch('suning');
    await next.close();
  } finally {
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith('shopping-browser-pool-'));
    await rm(directory, { recursive: true, force: true });
  }
});

test('真实无头Chrome在本地页面复用上下文，退出释放资料目录', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'shopping-browser-pool-'));
  const launch = createBrowserLauncher({ profileRoot: directory, launchPersistentContext: (profile, options) =>
    chromium.launchPersistentContext(profile, { ...options, headless: true }) });
  const pool = new BrowserPool({ launchBrowser: launch });
  try {
    const first = await pool.acquire('suning');
    await first.page.setContent('<p>仅本地测试，不访问电商</p>');
    await first.release();
    const second = await pool.acquire('suning');
    assert.equal(second.reused, true);
    assert.equal(second.context, first.context);
    assert.equal(await second.page.locator('p').innerText(), '仅本地测试，不访问电商');
    await second.release();
    await pool.closeAll();
    const reopened = await launch('suning');
    await reopened.close();
  } finally {
    await pool.closeAll();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith('shopping-browser-pool-'));
    await rm(directory, { recursive: true, force: true });
  }
});
