import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createSearchRequest, parseSearchRequest, searchUrl, readSearchMetadata, matchesSearchRequest, prepareSearch } from '../src/suning.mjs';

test('苏宁搜索请求可按真实cp/st/hf协议构造并完整往返', () => {
  const requests = [
    { query: '无线鼠标' },
    { query: '无线鼠标', page: 3 },
    { query: '无线鼠标', page: 2, sort: 'price_asc', minPrice: 40, maxPrice: 100 },
    { query: '无线鼠标', sort: 'price_desc', minPrice: 40 },
    { query: '无线鼠标', sort: 'price_asc', maxPrice: 100 },
    { query: 'USB / 蓝牙 & 鼠标', minPrice: 0, maxPrice: 99.5 },
  ];
  for (const options of requests) {
    const request = createSearchRequest(options);
    assert.deepEqual(parseSearchRequest(request.url), request);
  }
  assert.equal(searchUrl('无线鼠标'), 'https://search.suning.com/%E6%97%A0%E7%BA%BF%E9%BC%A0%E6%A0%87/');
  assert.match(createSearchRequest({ query: '无线鼠标', page: 3 }).url, /cp=2$/);
  assert.match(createSearchRequest({ query: '无线鼠标', minPrice: 40 }).url, /hf=price:40--1/);
  assert.match(createSearchRequest({ query: '无线鼠标', maxPrice: 100 }).url, /hf=price:-1-100/);
});

test('兼容真实cf价格条件和跟踪字段，不忽略真实筛选或互相冲突的参数', () => {
  const base = 'https://search.suning.com/%E6%97%A0%E7%BA%BF%E9%BC%A0%E6%A0%87/';
  const expected = createSearchRequest({ query: '无线鼠标', page: 2, sort: 'price_asc', minPrice: 40, maxPrice: 100 });
  assert.deepEqual(parseSearchRequest(`${base}&iy=0&isNoResult=0&cf=price:40-100&st=9&cp=1?utm_source=test#search-path`), expected);
  for (const tail of ['&st=8', '&cp=-1', '&cp=1&cp=2', '&hf=brand:123', '&hf=price:40-100&cf=price:50-100', '&ci=123', '&isNoResult=1']) {
    assert.equal(parseSearchRequest(base + tail), null);
  }
  assert.equal(parseSearchRequest('https://search.suning.com.evil.test/test/'), null);
  assert.equal(parseSearchRequest('https://search.suning.com/emall/searchV1Product.do?keyword=test'), null);
});

test('无效页码、排序与价格范围快速失败', () => {
  for (const options of [{query:''},{query:'鼠标',page:0},{query:'鼠标',page:101},{query:'鼠标',sort:'sales'},
    {query:'鼠标',minPrice:-1},{query:'鼠标',minPrice:100,maxPrice:40},{query:'鼠标',maxPrice:Infinity}]) {
    assert.throws(() => createSearchRequest(options));
  }
});

test('读取已应用的DOM条件，不把陈旧URL或未提交输入框当成当前筛选', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    // 本地响应页面，无电商网络请求。模拟真实页面AJAX更新后URL仍停在第3页。
    await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
      <div id="search-path"><h1 class="goods-name">无线鼠标</h1><a fieldname="price" value="40-100">价格40-100</a></div>
      <input id="searchKeywords" value="尚未提交的新关键词"><input id="startM" value="999">
      <div class="sort"><span class="p cur asc" st="asc">价格</span></div>
      <div class="second-page"><span class="fl"><em>1</em>/2</span></div>
      <div id="bottom_pager"><a class="cur" pagenum="1">1</a><a pagenum="2">2</a></div>
    ` }));
    await page.goto(createSearchRequest({query:'无线鼠标',page:3}).url);
    const metadata = await page.evaluate(readSearchMetadata);
    assert.deepEqual(metadata, {page:1,totalPages:2,totalResults:null,hasNextPage:true,
      applied:{query:'无线鼠标',page:1,sort:'price_asc',minPrice:40,maxPrice:100}});
    const expected = {query:'无线鼠标',sort:'price_asc',minPrice:40,maxPrice:100};
    assert.equal(await matchesSearchRequest(page, expected), true);
    assert.equal(await matchesSearchRequest(page, {...expected,page:2}), false);
    assert.equal(await matchesSearchRequest(page, {...expected,sort:'price_desc'}), false);
    assert.deepEqual(await prepareSearch(page,expected),metadata);
    await page.locator('.sort span').evaluate((e)=>{e.className='p cur';e.removeAttribute('st');});
    assert.equal((await page.evaluate(readSearchMetadata)).applied.sort,null);
    await assert.rejects(prepareSearch(page,expected,{timeoutMs:1}),/未实际应用/);
  } finally { await browser.close(); }
});
