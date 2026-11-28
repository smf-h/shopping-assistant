import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { ShoppingAgentTools } from '../src/agent-tools.mjs';

const base = 'https://product.suning.com/0000000000/123.html';
function variantHtml(id, { stock = true } = {}) {
  return `<h1 id="itemDisplayName"><span class="line">本地集成商品${id}</span></h1>
    <div id="mainPrice"><span class="mainprice">¥${id === '123' ? '45.00' : '79.00'}</span></div>
    <em class="address-placement">浙江杭州上城区全区</em><li id="haveProduct">${stock ? '有货' : ''}</li>
    <dl class="proattr-radio"><dt>颜色</dt><dd><ul>
      <li sku="000123" title="黑色" class="${id === '123' ? 'selected' : ''}"><a href="${base}">黑色</a></li>
      <li sku="000124" title="白色" class="${id === '124' ? 'selected' : ''}"><a href="https://product.suning.com/0000000000/124.html">白色</a></li>
      <li sku="000125" title="红色" class="disabled"><a href="javascript:void(0)" title="【本地区暂不销售】- 红色">红色</a></li>
    </ul></dd></dl>`;
}
function metadata() {
  const now = Date.now();
  return { hit: false, stale: false, storedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 300_000).toISOString(), ageMs: 0 };
}
function cacheSpy() {
  return { gets: [], sets: [],
    async get(key) { this.gets.push(key); return null; },
    async set(key, value) { this.sets.push({ key, value }); return metadata(); },
  };
}
async function harness(t, response, options = {}) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const pages = [];
  const requests = [];
  let launches = 0;
  let nextPage;
  const firstPage = new Promise((resolve) => { nextPage = resolve; });
  const tools = new ShoppingAgentTools({ saveResults: false, cache: null, ...options,
    launchBrowser: async () => {
      launches += 1;
      const context = await browser.newContext();
      context.on('page', (page) => { pages.push(page); nextPage(page); });
      await context.route('**/*', async (route) => {
        const url = route.request().url();
        requests.push(url);
        const result = await response(url);
        await route.fulfill(typeof result === 'string'
          ? { contentType: 'text/html; charset=utf-8', body: result } : result);
      });
      return context;
    } });
  t.after(async () => { await tools.close(); await browser.close(); });
  return { tools, pages, requests, firstPage, get launches() { return launches; } };
}

test('逐规格与旧详情串行复用浏览器；库存操作完全绕过缓存', async (t) => {
  const cache = cacheSpy();
  const h = await harness(t, (url) => variantHtml(new URL(url).pathname.match(/\/(\d+)\.html$/)?.[1]), { cache });
  const detail = await h.tools.getProductDetail({ url: base, cacheMode: 'refresh' });
  assert.equal(detail.runtime.browserReused, false);
  cache.gets.length = 0;
  cache.sets.length = 0;
  const result = await h.tools.getProductVariants({ url: base, limit: 3 });
  assert.equal(result.status, 'partial');
  assert.equal(result.operation, 'variants');
  assert.equal(result.data.variants.length, 3);
  assert.equal(result.runtime.browserReused, true);
  assert.equal(result.cache.enabled, false);
  assert.equal(result.cache.hit, false);
  assert.equal(result.cache.mode, 'refresh');
  assert.deepEqual(cache.gets, []);
  assert.deepEqual(cache.sets, []);
  assert.equal(h.launches, 1);
});

test('逐规格切换遇登录可恢复；错误SKU保留待操作，正确SKU恢复不重复条目', async (t) => {
  let loggedIn = false;
  const cache = cacheSpy();
  const h = await harness(t, (url) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'passport.suning.com') return '<title>苏宁登录</title><p>扫码登录</p>';
    const id = parsed.pathname.match(/\/(\d+)\.html$/)?.[1];
    if (id === '124' && !loggedIn) return { status: 302, headers: { location: 'https://passport.suning.com/ids/login' }, body: '' };
    return variantHtml(id);
  }, { cache });
  const pending = await h.tools.getProductVariants({ url: base, limit: 3 });
  assert.equal(pending.status, 'needs_login_or_verification');
  assert.ok(pending.sessionId);
  const sessionId = pending.sessionId;
  const page = h.pages[0];
  await page.goto('https://product.suning.com/0000000000/999.html');
  const wrong = await h.tools.resumeProductDetail({ sessionId });
  assert.equal(wrong.status, 'wrong_page');
  assert.equal(wrong.sessionId, sessionId);
  loggedIn = true;
  await page.goto('https://product.suning.com/0000000000/124.html');
  const result = await h.tools.resumeProductDetail({ sessionId });
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.data.variants.map((item) => item.productId), ['123', '124', '125']);
  assert.equal(result.data.variants[1].price.amount, 79);
  assert.equal(result.data.coverage.visited, 2);
  assert.equal(page.url(), base);
  assert.equal(h.launches, 1);
  assert.equal(h.requests.filter((url) => url.endsWith('/124.html')).length, 2);
  assert.equal(h.tools.sessions.size, 0);
  assert.equal(h.tools.busyPlatforms.size, 0);
  assert.deepEqual(cache.gets, []);
  assert.deepEqual(cache.sets, []);
});

test('逐规格操作超时后关闭浏览器并释放平台，不保存或缓存未完成结果', async (t) => {
  let stock = false;
  const cache = cacheSpy();
  const h = await harness(t, (url) => variantHtml(new URL(url).pathname.match(/\/(\d+)\.html$/)?.[1], { stock }),
    { cache });
  // 先建立真实浏览器，超时针对库存等待，避免把并行测试时的Chrome启动延迟当作目标。
  await h.tools.getProductDetail({ url: base, cacheMode: 'refresh' });
  cache.gets.length = 0;
  cache.sets.length = 0;
  let saves = 0;
  h.tools.save = async () => { saves += 1; return null; };
  const result = await h.tools.getProductVariants({ url: base, limit: 1, timeoutMs: 1000 });
  assert.equal(result.status, 'timeout');
  assert.equal(result.data, undefined);
  assert.equal(h.pages[0].isClosed(), true);
  assert.equal(h.tools.sessions.size, 0);
  assert.equal(h.tools.busyPlatforms.size, 0);
  assert.equal(saves, 0);
  assert.deepEqual(cache.gets, []);
  assert.deepEqual(cache.sets, []);
  stock = true;
  const next = await h.tools.getProductVariants({ url: base, limit: 1, timeoutMs: 5000 });
  assert.equal(next.status, 'partial');
  assert.equal(h.launches, 2);
  assert.equal(saves, 1);
});

test('逐规格操作取消后关闭浏览器并释放平台，不保存或缓存未完成结果', async (t) => {
  const cache = cacheSpy();
  const h = await harness(t, (url) => variantHtml(new URL(url).pathname.match(/\/(\d+)\.html$/)?.[1], { stock: false }), { cache });
  let saves = 0;
  h.tools.save = async () => { saves += 1; return null; };
  const controller = new AbortController();
  const request = h.tools.getProductVariants({ url: base }, { signal: controller.signal });
  const page = await h.firstPage;
  await page.locator('#itemDisplayName').waitFor({ state: 'visible' });
  controller.abort();
  const result = await request;
  assert.equal(result.status, 'cancelled');
  assert.equal(result.data, undefined);
  assert.equal(page.isClosed(), true);
  assert.equal(h.tools.sessions.size, 0);
  assert.equal(h.tools.busyPlatforms.size, 0);
  assert.equal(saves, 0);
  assert.deepEqual(cache.gets, []);
  assert.deepEqual(cache.sets, []);
});

function cachedReviews({ url, page, limit, scope }, collectedAt) {
  return { schemaVersion: 1, kind: 'product_reviews', platform: 'suning', productId: '123', productUrl: url,
    collectedAt, scope, summary: { countText: '全部评价(2)', totalCount: 2 },
    pagination: { page, hasNextPage: page === 1, nextPage: page === 1 ? 2 : null,
      loadedCount: 1, returnedCount: 1, requestedLimit: limit, omittedOnPage: 0 },
    items: [{ reviewId: String(page * 100 + (scope === 'current_product' ? 1 : 2)),
      productId: scope === 'current_product' ? '123' : '999', text: '缓存中的完整测试评价。', textComplete: true,
      variantText: '颜色：黑色', publishedAtText: '2026-11-28', rating: null,
      images: [], followUps: [], merchantReplies: [] }],
    fieldSources: { text: '本地缓存样例' }, missingFields: [], warnings: [] };
}

test('评论缓存按页码、范围和条数隔离，命中保留原采集时间且不使用浏览器', async (t) => {
  const keys = [];
  const collectedAt = '2026-11-28T16:00:00.000Z';
  const cache = {
    async get(key) {
      keys.push(key);
      const conditions = JSON.parse(key.slice(key.indexOf('{')));
      return { value: cachedReviews(conditions, collectedAt), metadata: { ...metadata(), hit: true } };
    },
    async set() { throw new Error('命中缓存不得重新写入'); },
  };
  let launches = 0;
  const tools = new ShoppingAgentTools({ cache, saveResults: false,
    launchBrowser: async () => { launches += 1; throw new Error('缓存命中不得启动浏览器'); } });
  t.after(() => tools.close());
  const inputs = [
    { page: 1, limit: 2, scope: 'current_product' },
    { page: 2, limit: 2, scope: 'current_product' },
    { page: 1, limit: 2, scope: 'cluster_all' },
    { page: 1, limit: 1, scope: 'current_product' },
    { page: 1, limit: 2, scope: 'current_product' },
  ];
  for (const input of inputs) {
    const result = await tools.getProductReviews({ url: base, ...input, cacheMode: 'prefer_cache' });
    assert.equal(result.status, 'ok');
    assert.equal(result.cache.hit, true);
    assert.equal(result.runtime.browserUsed, false);
    assert.equal(result.data.collectedAt, collectedAt);
    assert.equal(result.data.scope, input.scope);
    assert.equal(result.data.pagination.page, input.page);
    assert.equal(result.data.pagination.requestedLimit, input.limit);
    assert.equal(result.savedPath, null);
  }
  assert.equal(keys.length, 5);
  assert.equal(new Set(keys).size, 4);
  assert.equal(keys[0], keys[4]);
  assert.equal(launches, 0);
});

test('评论正文中的“访问频繁”属于外部文本，不会被误判为平台频控', async (t) => {
  const reviewHtml = `<h1 id="itemDisplayName">测试评论商品</h1>
    <div class="rv-wrap">
      <ul class="rv-place-item"><li data-type="total" data-num="1" class="now"><a>全部评价(1)</a></li></ul>
      <div class="rv-curCmmdty-item"><a><span class="check"></span>只看当前商品</a></div>
      <div class="rv-main-target"><div class="rv-target-item"><div class="rv-target-list" data-rid="70001" data-pid="000123">
        <div class="topic-body"><p class="body-content">页面曾提示访问频繁，但商品使用起来不错。这是用户评价原文。</p>
          <div class="body-info"><div class="date"><span>2026-11-28</span></div></div>
        </div>
      </div></div></div>
      <div class="ui-page"><a class="change current" data-num="1">1</a><a class="next next-disable">下一页</a></div>
    </div>`;
  const cache = cacheSpy();
  const h = await harness(t, () => reviewHtml, { cache });
  const result = await h.tools.getProductReviews({ url: base, limit: 1, cacheMode: 'refresh' });
  assert.equal(result.status, 'ok');
  assert.equal(result.operation, 'reviews');
  assert.equal(result.data.items.length, 1);
  assert.match(result.data.items[0].text, /访问频繁/);
  assert.equal(result.data.items[0].textComplete, true);
  assert.equal(result.data.items[0].productId, '123');
  assert.equal(result.runtime.browserUsed, true);
  assert.equal(cache.sets.length, 1);
  assert.equal(h.tools.sessions.size, 0);
  assert.equal(h.tools.busyPlatforms.size, 0);
});
