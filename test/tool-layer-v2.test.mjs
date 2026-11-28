import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ShoppingAgentTools } from '../src/agent-tools.mjs';
import { SnapshotCache } from '../src/snapshot-cache.mjs';
import { enrichDetail, SearchInputSchema, ToolResultSchema } from '../src/contracts.mjs';
import { normalizeDetail } from '../src/product-detail.mjs';
import { randomUUID } from 'node:crypto';
import { SearchProductSchema } from '../src/contracts.mjs';

const productUrl = 'https://product.suning.com/0000000000/123.html';
const iso = '2026-11-28T00:00:00.000Z';
const detailHtml = '<h1 id="itemDisplayName"><span class="line">本地测试鼠标</span></h1>'
  + '<div id="mainPrice"><span class="mainprice">¥45.00</span></div>'
  + '<a class="header-shop-name">测试店铺</a>'
  + '<table id="itemParameter"><tr><td class="name">鼠标接口</td><td class="val">USB</td></tr></table>';

function searchHtml(url, ids = ['123', '124', '125'], { duplicate = false, otherShop = false } = {}) {
  const pathname = new URL(url).pathname;
  const fields = new URLSearchParams(pathname.split('/&')[1] || '');
  const page = Number(fields.get('cp') || 0) + 1;
  const st = fields.get('st') || '0';
  const sortClass = st === '9' ? 'asc' : st === '10' ? 'desc' : '';
  const range = fields.get('hf')?.replace(/^price:/, '');
  const card = (id, seller = '0000000000') => '<li class="item-wrap">'
    + '<div class="title-selling-point"><a href="https://product.suning.com/' + seller + '/' + id + '.html">测试商品' + id + '</a></div>'
    + '<span class="def-price">¥45.00</span><div class="store-stock">测试店铺</div></li>';
  return '<div id="search-path"><h1 class="goods-name">无线鼠标</h1>'
    + (range ? '<a fieldname="price" value="' + range + '">价格条件</a>' : '') + '</div>'
    + '<div class="second-page"><span class="fl">' + page + '/3</span></div>'
    + '<div class="sort"><span class="cur ' + sortClass + '" st="' + st + '">排序</span></div>'
    + '<ul id="product-list">' + ids.map((id) => card(id)).join('')
    + (duplicate ? card(ids[0]) : '') + (otherShop ? card(ids[0], '1234567890') : '') + '</ul>';
}

async function harness(t, body, { cache = null, ...options } = {}) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  let launches = 0;
  const requests = [];
  const tools = new ShoppingAgentTools({ saveResults: false, cache, ...options, launchBrowser: async () => {
    launches += 1;
    const context = await browser.newContext();
    await context.route('**/*', async (route) => {
      requests.push(route.request().url());
      const response = await body(route.request().url());
      await route.fulfill(typeof response === 'string' ? { contentType: 'text/html; charset=utf-8', body: response } : response);
    });
    return context;
  } });
  t.after(async () => { await tools.close(); await browser.close(); });
  return { tools, requests, get launches() { return launches; } };
}
async function temporaryCache(t, options = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'shopping-tools-v2-'));
  t.after(async () => {
    const resolved = path.resolve(directory);
    assert.equal(path.dirname(resolved), path.resolve(tmpdir()));
    assert.ok(path.basename(resolved).startsWith('shopping-tools-v2-'));
    await rm(resolved, { recursive: true, force: true });
  });
  return new SnapshotCache({ directory, ...options });
}

test('同实例连续搜索和详情复用浏览器，返回实际分页与筛选条件', async (t) => {
  const h = await harness(t, (url) => new URL(url).hostname === 'search.suning.com' ? searchHtml(url) : detailHtml);
  const search = await h.tools.searchProducts({ query: '无线鼠标', page: 2, limit: 2, sort: 'price_asc', minPrice: 40, maxPrice: 100, cacheMode: 'refresh' });
  assert.equal(search.data.pagination.page, 2);
  assert.equal(search.data.pagination.nextPage, 3);
  assert.equal(search.data.pagination.omittedOnPage, 1);
  assert.deepEqual(search.data.filters, { sort: 'price_asc', minPrice: 40, maxPrice: 100 });
  assert.equal(search.runtime.browserReused, false);
  const detail = await h.tools.getProductDetail({ url: productUrl, cacheMode: 'refresh' });
  assert.equal(detail.data.price.amount, 45);
  assert.equal(detail.runtime.browserReused, true);
  assert.equal(h.launches, 1);
  assert.equal(h.requests.length, 2);
});

test('搜索去重保留不同店铺，排除已见链接时不丢失同SKU的其他报价', async (t) => {
  const h = await harness(t, (url) => searchHtml(url, ['123', '124'], { duplicate: true, otherShop: true }));
  const result = await h.tools.searchProducts({ query: '无线鼠标', limit: 2, excludeProductUrls: [productUrl], cacheMode: 'refresh' });
  assert.equal(result.data.count, 2);
  assert.equal(result.data.deduplication.duplicateCards, 1);
  assert.equal(result.data.deduplication.excludedPreviouslySeen, 1);
  assert.ok(result.data.products.some((product) => product.productUrl === 'https://product.suning.com/1234567890/123.html'));
  assert.ok(result.data.products.every((product) => product.productUrl !== productUrl));
});

test('缓存命中不再访问网站，refresh确实重新采集，原采集时间不被替换', async (t) => {
  const cache = await temporaryCache(t);
  const h = await harness(t, () => detailHtml, { cache });
  const first = await h.tools.getProductDetail({ url: productUrl });
  const second = await h.tools.getProductDetail({ url: productUrl });
  assert.equal(first.cache.hit, false);
  assert.equal(second.cache.hit, true);
  assert.equal(second.runtime.browserUsed, false);
  assert.equal(second.data.collectedAt, first.data.collectedAt);
  assert.equal(h.requests.length, 1);
  const refreshed = await h.tools.getProductDetail({ url: productUrl, cacheMode: 'refresh' });
  assert.equal(refreshed.cache.hit, false);
  assert.equal(refreshed.runtime.browserReused, true);
  assert.equal(h.requests.length, 2);
});

test('only_cache允许显式读取过期数据；实时刷新受限时不偷换为旧缓存', async (t) => {
  let clock = Date.now();
  const cache = await temporaryCache(t, { ttlMs: 100, now: () => clock });
  let blocked = false;
  const h = await harness(t, () => blocked
    ? { status: 405, contentType: 'text/html; charset=utf-8', body: '<title>405</title>' } : detailHtml, { cache });
  const first = await h.tools.getProductDetail({ url: productUrl });
  clock += 101;
  const stale = await h.tools.getProductDetail({ url: productUrl, cacheMode: 'only_cache' });
  assert.equal(stale.cache.stale, true);
  assert.equal(stale.data.collectedAt, first.data.collectedAt);
  blocked = true;
  const result = await h.tools.getProductDetail({ url: productUrl, cacheMode: 'refresh' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.data, undefined);
  assert.equal(h.requests.length, 2);
});

test('不同页码和筛选条件不共用搜索缓存', async (t) => {
  const cache = await temporaryCache(t);
  const h = await harness(t, (url) => searchHtml(url), { cache });
  const first = await h.tools.searchProducts({ query: '无线鼠标', page: 1, limit: 2 });
  const second = await h.tools.searchProducts({ query: '无线鼠标', page: 2, limit: 2 });
  const filtered = await h.tools.searchProducts({ query: '无线鼠标', page: 2, limit: 2, maxPrice: 100 });
  const repeated = await h.tools.searchProducts({ query: '无线鼠标', page: 2, limit: 2 });
  assert.equal(first.cache.hit, false);
  assert.equal(second.cache.hit, false);
  assert.equal(filtered.cache.hit, false);
  assert.equal(repeated.cache.hit, true);
  assert.equal(h.requests.length, 3);
});

test('缺失缓存明确cache_miss，不启动浏览器', async (t) => {
  const cache = await temporaryCache(t);
  let launches = 0;
  const tools = new ShoppingAgentTools({ cache, saveResults: false, launchBrowser: async () => { launches += 1; throw new Error('不能启动'); } });
  t.after(() => tools.close());
  const result = await tools.getProductDetail({ url: productUrl, cacheMode: 'only_cache' });
  assert.equal(result.status, 'cache_miss');
  assert.equal(launches, 0);
});

test('取消或超时后关闭任务，不留下成功结果或平台占用', async (t) => {
  let started;
  const reached = new Promise((resolve) => { started = resolve; });
  const h = await harness(t, () => { started(); return '<title>正在加载</title>'; }, { callTimeoutMs: 2000 });
  const controller = new AbortController();
  const pending = h.tools.getProductDetail({ url: productUrl, cacheMode: 'refresh' }, { signal: controller.signal });
  await reached;
  controller.abort();
  const cancelled = await pending;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.data, undefined);
  assert.equal(h.tools.busyPlatforms.size, 0);
  const timed = await h.tools.getProductDetail({ url: productUrl, cacheMode: 'refresh', timeoutMs: 1000 });
  assert.equal(timed.status, 'timeout');
  assert.equal(h.tools.sessions.size, 0);
});

test('人工操作等待有过期时间，过期后返回expired且释放浏览器', async (t) => {
  const h = await harness(t, () => '<p>扫码登录</p>', { sessionTtlMs: 100 });
  const pending = await h.tools.getProductDetail({ url: productUrl, cacheMode: 'refresh' });
  assert.equal(pending.status, 'needs_login_or_verification');
  assert.ok(pending.expiresAt);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const result = await h.tools.resumeProductDetail({ sessionId: pending.sessionId });
  assert.equal(result.status, 'expired');
  assert.equal(result.sessionId, undefined);
  assert.equal(h.tools.sessions.size, 0);
});

test('数据契约拒绝缺失成功数据，价格类型不混淆，参数冲突保留证据', () => {
  assert.throws(() => SearchInputSchema.parse({ query: '鼠标', minPrice: 100, maxPrice: 10 }));
  assert.throws(() => SearchInputSchema.parse({ query: '鼠标', page: 0 }));
  assert.throws(() => SearchInputSchema.parse({ query: '鼠标', minPrice: 0.001 }));
  assert.throws(() => SearchInputSchema.parse({ query: '鼠标', maxPrice: 1e21 }));
  assert.throws(() => ToolResultSchema.parse({ apiVersion: 2, status: 'ok' }));
  const raw = normalizeDetail({ title: '人体工学设计鼠标', productId: '123', priceText: '¥45起', specifications: [{ name: '人体工学', value: '否' }] },
    { platform: 'suning', productUrl, collectedAt: iso });
  const detail = enrichDetail({ ...raw, sourceRole: 'retailer_product' });
  assert.equal(detail.price.amount, null);
  assert.equal(detail.price.min, 45);
  assert.equal(detail.selection.stockStatus, 'not_read');
  assert.equal(detail.qualityIssues[0].code, 'title_spec_conflict');
});

test('缓存中平台、商品编号或来源角色被混淆时，在使用浏览器前明确失败', async () => {
  const raw = normalizeDetail({ title: '测试商品', productId: '123', priceText: '¥45' },
    { platform: 'suning', productUrl, collectedAt: iso });
  const valid = enrichDetail({ ...raw, sourceRole: 'retailer_product' });
  for (const change of [{ platform: 'apple' }, { productId: '999' }, { sourceRole: 'manufacturer_specs' }]) {
    let launches = 0;
    const tools = new ShoppingAgentTools({ saveResults: false, cache: { get: async () => ({
      value: { ...valid, ...change }, metadata: { hit: true, stale: false, ageMs: 0, storedAt: iso, expiresAt: '2026-11-28T00:05:00.000Z' },
    }) }, launchBrowser: async () => { launches += 1; throw new Error('不应启动浏览器'); } });
    try {
      await assert.rejects(tools.getProductDetail({ url: productUrl, cacheMode: 'only_cache' }), /身份|链接|来源/);
      assert.equal(launches, 0);
    } finally { await tools.close(); }
  }
});

test('输出契约拒绝价格状态、来源与缺失字段互相矛盾的对象', () => {
  const product = { platform: 'suning', sku: '123', title: '测试商品', price: 45, currency: 'CNY', priceText: '¥45',
    priceStatus: 'displayed', shopName: null, commentText: null, productUrl, imageUrl: null,
    sourceUrl: 'https://search.suning.com/' + encodeURIComponent('无线鼠标') + '/', collectedAt: iso };
  assert.ok(SearchProductSchema.safeParse(product).success);
  for (const change of [{ title: '' }, { productUrl: 'https://example.org/product' }, { sku: '999' },
    { price: null }, { priceStatus: 'not_available' }, { sourceUrl: 'https://example.org/' }]) {
    assert.equal(SearchProductSchema.safeParse({ ...product, ...change }).success, false);
  }
  const detail = enrichDetail({ ...normalizeDetail({ title: '测试商品', productId: '123' },
    { platform: 'suning', productUrl, collectedAt: iso }), sourceRole: 'retailer_product' });
  const result = { apiVersion: 2, status: 'partial', operation: 'detail', platform: 'suning', requestId: randomUUID(), data: detail,
    cache: { mode: 'only_cache', enabled: true, hit: true, stale: false, storedAt: iso, expiresAt: '2026-11-28T00:05:00.000Z', ageMs: 0 },
    runtime: { browserUsed: false, browserReused: false, elapsedMs: 1 } };
  assert.ok(ToolResultSchema.safeParse(result).success);
  assert.equal(ToolResultSchema.safeParse({ ...result, status: 'ok' }).success, false);
  assert.equal(ToolResultSchema.safeParse({ ...result, data: { ...detail, missingFields: [] } }).success, false);
  assert.equal(ToolResultSchema.safeParse({ ...result, cache: { ...result.cache, hit: false }, runtime: { ...result.runtime, browserUsed: true } }).success, false);
});
