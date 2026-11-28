import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { ShoppingAgentTools } from '../src/agent-tools.mjs';
import { EventEmitter } from 'node:events';
import { createSearchRequest } from '../src/suning.mjs';

const productUrl = 'https://product.suning.com/0000000000/123.html';

test('Agent遇登录返回会话，人工完成后从同一页面恢复，不重新请求网站', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  let requests = 0;
  let context;
  const tools = new ShoppingAgentTools({ saveResults: false, cache: null, launchBrowser: async () => {
    context = await browser.newContext();
    await context.route('**/*', async (route) => {
      requests += 1;
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<p>扫码登录</p>' });
    });
    return context;
  } });
  try {
    const pending = await tools.getProductDetail({ url: productUrl });
    assert.equal(pending.status, 'needs_login_or_verification');
    assert.ok(pending.sessionId);
    assert.equal(pending.data, undefined);
    assert.equal(context.pages().length, 1);
    await assert.rejects(tools.getProductDetail({ url: productUrl }), /已有浏览器任务/);
    const page = context.pages()[0];
    await page.setContent(`
      <h1 id="itemDisplayName"><span class="line">本地测试鼠标（测试数据）</span></h1>
      <div id="mainPrice"><span class="mainprice">¥45.00</span></div>
      <a class="header-shop-name">本地测试店铺</a>
      <table id="itemParameter"><tr><td class="name">鼠标接口</td><td class="val">USB</td></tr></table>
    `);
    const detail = await tools.resumeProductDetail({ sessionId: pending.sessionId });
    assert.equal(detail.status, 'partial');
    assert.equal(detail.data.specifications[0].value, 'USB');
    assert.equal(detail.data.price.amount, 45);
    assert.equal(requests, 1, '恢复读取不会重新访问登录或商品页');
    assert.equal(tools.sessions.size, 0);
    assert.equal(detail.savedPath, null);
  } finally { await tools.close(); await browser.close(); }
});

test('访问受限时不使用残留商品DOM，也不保留已失败浏览器', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const tools = new ShoppingAgentTools({ saveResults: false, cache: null, launchBrowser: async () => {
    const context = await browser.newContext();
    await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<h1 id="itemDisplayName">旧商品</h1><p>抱歉由于访问频繁导致无法搜索</p>' }));
    return context;
  } });
  try {
    const result = await tools.getProductDetail({ url: productUrl });
    assert.equal(result.status, 'blocked');
    assert.equal(result.data, undefined);
    assert.equal(tools.sessions.size, 0);
    assert.equal(tools.busyPlatforms.size, 0);
  } finally { await tools.close(); await browser.close(); }
});

test('人工恢复不能把同SKU其他店铺的数据写到原商品链接上', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  let context;
  let loggedIn = false;
  const tools = new ShoppingAgentTools({ saveResults: false, cache: null, launchBrowser: async () => {
    context = await browser.newContext();
    await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: loggedIn ? '<h1 id="itemDisplayName">其他店铺的商品</h1>' : '<p>扫码登录</p>' }));
    return context;
  } });
  try {
    const pending = await tools.getProductDetail({ url: productUrl });
    loggedIn = true;
    await context.pages()[0].goto('https://product.suning.com/1234567890/123.html');
    const result = await tools.resumeProductDetail({ sessionId: pending.sessionId });
    assert.equal(result.status, 'wrong_page');
    assert.equal(result.data, undefined);
    assert.equal(result.targetUrl, productUrl);
  } finally { await tools.close(); await browser.close(); }
});

test('人工恢复搜索时切换关键词必须返回错页，不能把键盘写成鼠标结果', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  let context;
  let loggedIn = false;
  const tools = new ShoppingAgentTools({ saveResults: false, cache: null, launchBrowser: async () => {
    context = await browser.newContext();
    await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: loggedIn ? '<ul id="product-list"><li class="item-wrap">键盘商品卡片</li></ul>' : '<p>扫码登录</p>' }));
    return context;
  } });
  try {
    const pending = await tools.searchProducts({ query: '无线鼠标' });
    loggedIn = true;
    await context.pages()[0].goto('https://search.suning.com/' + encodeURIComponent('键盘') + '/');
    const result = await tools.resumeProductDetail({ sessionId: pending.sessionId });
    assert.equal(result.status, 'wrong_page');
    assert.equal(result.data, undefined);
    assert.equal(result.targetUrl, createSearchRequest({ query: '无线鼠标' }).url);
  } finally { await tools.close(); await browser.close(); }
});

test('启动浏览器时关闭工具，延迟启动完成后也必须关闭窗口且不能注册会话', async () => {
  let releaseLaunch;
  let markStarted;
  let closed = 0;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const context = new EventEmitter();
  context.close = async () => { closed += 1; context.emit('close'); };
  const tools = new ShoppingAgentTools({ saveResults: false, cache: null, launchBrowser: () => {
    markStarted();
    return new Promise((resolve) => { releaseLaunch = resolve; });
  } });
  const pending = tools.getProductDetail({ url: productUrl });
  await started;
  const closing = tools.close();
  releaseLaunch(context);
  const result = await pending;
  await closing;
  assert.equal(result.status, 'cancelled');
  assert.equal(closed, 1);
  assert.equal(tools.sessions.size, 0);
  assert.equal(tools.busyPlatforms.size, 0);
  await assert.rejects(tools.getProductDetail({ url: productUrl }), /已关闭/);
});

test('商品页直接返回HTTP405时立即停止，不等待空页面也不保存数据', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const tools = new ShoppingAgentTools({ saveResults: false, cache: null, launchBrowser: async () => {
    const context = await browser.newContext();
    await context.route('**/*', (route) => route.fulfill({ status: 405, contentType: 'text/html; charset=utf-8', body: '<title>405</title>' }));
    return context;
  } });
  try {
    const result = await tools.getProductDetail({ url: productUrl });
    assert.equal(result.status, 'blocked');
    assert.equal(result.httpStatus, 405);
    assert.equal(result.data, undefined);
    assert.equal(tools.sessions.size, 0);
  } finally { await tools.close(); await browser.close(); }
});
