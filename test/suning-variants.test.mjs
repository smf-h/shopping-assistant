import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { availabilityFromText, collect, readVariantState } from '../src/suning-variants.mjs';

const base = 'https://product.suning.com/0000000000/123.html';
const shop = '0000000000';
function html(id, { targetShop = shop, delayed = false, region = '浙江杭州上城区全区', extra = false } = {}) {
  return `<h1 id="itemDisplayName"><span class="line">测试规格商品${id}</span></h1>
    <div id="mainPrice"><span class="mainprice">¥${id === '123' ? '45.00' : '79.00'}</span></div>
    <em class="address-placement">${region}</em><li id="haveProduct">${delayed ? '' : '有货'}</li>
    <span id="nowProduct" style="display:none">无货</span><input id="buyNum" value="1" max="199">
    <dl class="proattr-radio"><dt>颜色</dt><dd><ul>
      <li sku="000123" title="黑色" class="${id === '123' ? 'selected' : ''}"><a href="https://product.suning.com/${shop}/123.html">黑色</a></li>
      <li sku="000124" title="白色" class="${id === '124' ? 'selected' : ''}"><a href="https://product.suning.com/${targetShop}/124.html?ch=cu">白色</a></li>
      <li sku="000125" title="红色" class="disabled c-disabled not-able"><a href="javascript:void(0)" title="【本地区暂不销售】- 红色">红色</a></li>
      <li sku="000126" title="绿色" class="disabled"><a href="javascript:void(0)" title="绿色">绿色</a></li>
      ${extra ? '<li sku="000127" title="蓝色"><a href="https://product.suning.com/0000000000/127.html">蓝色</a></li>' : ''}
    </ul></dd></dl>
    <dl class="proattr-radio" style="display:none"><dt>隐藏选项</dt><li sku="00999" title="隐藏SKU"><a>隐藏SKU</a></li></dl>
    ${delayed ? '<script>setTimeout(()=>document.querySelector("#haveProduct").textContent="有货",100)</script>' : ''}`;
}
async function harness(t, response) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const requests = [];
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    requests.push(url);
    const id = new URL(url).pathname.match(/\/(\d+)\.html$/)?.[1];
    await route.fulfill({ contentType: 'text/html; charset=utf-8', body: response(id, url) });
  });
  await page.goto(base);
  return { page, requests };
}

test('库存采用明确原文，类名或限购数字不能替代库存', async (t) => {
  const h = await harness(t, (id) => html(id));
  const state = await h.page.evaluate(readVariantState);
  assert.equal(state.stockText, '有货');
  assert.equal(state.groups.length, 1);
  assert.equal(state.groups[0].values.length, 4);
  assert.deepEqual(availabilityFromText(state.stockText), { status: 'in_stock', displayText: '有货', quantity: null });
  assert.equal(availabilityFromText('【本地区暂不销售】- 红色').status, 'not_sold_in_region');
  assert.equal(availabilityFromText('暂时无货').status, 'out_of_stock');
  assert.equal(availabilityFromText('预售商品').status, 'unknown');
  assert.equal(availabilityFromText('绿色').status, 'unknown');
  assert.equal(availabilityFromText('此商品已下架，无货').status, 'discontinued');
});

test('真实点击SKU后读取对应价格库存，并返回初始页；禁用项没有伪造URL与价格', async (t) => {
  const h = await harness(t, (id) => html(id, { delayed: true, extra: id === '124' }));
  const progress = {};
  const data = await collect(h.page, { url: base, limit: 10 }, { progress });
  assert.equal(data.variants.length, 4);
  assert.equal(data.variants[0].price.amount, 45);
  assert.equal(data.variants[1].productUrl, 'https://product.suning.com/0000000000/124.html');
  assert.equal(data.variants[1].price.amount, 79);
  assert.deepEqual(data.variants[1].selectedOptions, [{ name: '颜色', value: '白色' }]);
  assert.equal(data.variants[1].availability.status, 'in_stock');
  assert.equal(data.variants[2].availability.status, 'not_sold_in_region');
  assert.equal(data.variants[2].productUrl, null);
  assert.equal(data.variants[2].price.kind, 'unknown');
  assert.equal(data.variants[3].availability.status, 'unknown');
  assert.equal(data.variants[3].productUrl, null);
  assert.ok(data.variants.every((item) => item.availability.quantity === null));
  assert.deepEqual(data.coverage, { discovered: 4, returned: 4, visited: 2, truncated: false, scope: 'initial_page_options' });
  assert.deepEqual(data.missingFields, ['inventoryQuantity', 'availability']);
  assert.equal(h.page.url(), base);
  assert.ok(!h.requests.some((url) => /\/(125|126|127|999)\.html/.test(url)));
});

test('返回上限包含初始SKU，达到limit明确截断且不额外访问', async (t) => {
  const h = await harness(t, (id) => html(id));
  const data = await collect(h.page, { url: base, limit: 1 });
  assert.equal(data.variants.length, 1);
  assert.equal(data.coverage.truncated, true);
  assert.equal(data.coverage.visited, 1);
  assert.equal(h.requests.length, 1);
});

test('haveProduct隐藏而nowProduct可见无货且价格为空时正常返回未知价格', async (t) => {
  const h = await harness(t, (id) => html(id)
    .replace('<li id="haveProduct">有货</li>', '<li id="haveProduct" style="display:none">有货</li>')
    .replace('<span id="nowProduct" style="display:none">无货</span>', '<span id="nowProduct">无货</span>')
    .replace('¥45.00', ''));
  const data = await collect(h.page, { url: base, limit: 1 });
  assert.deepEqual(data.variants[0].availability, { status: 'out_of_stock', displayText: '无货', quantity: null });
  assert.equal(data.variants[0].price.kind, 'unknown');
  assert.equal(data.variants[0].price.amount, null);
});

test('实际SKU已下架时保留明确原因、未知价格和缺失地区，继续覆盖其余初始选项', async (t) => {
  const h = await harness(t, (id) => id === '124' ? html(id)
    .replace('<div id="mainPrice">', '<div id="xjdiv">此商品已下架<a>查看同类</a></div><div id="mainPrice" style="display:none">')
    .replace('<li id="haveProduct">有货</li>', '<li id="haveProduct" style="display:none"></li>')
    .replace('<em class="address-placement">', '<em class="address-placement" style="display:none">')
    : html(id));
  const data = await collect(h.page, { url: base, limit: 3 });
  assert.equal(data.variants.length, 3);
  assert.equal(data.variants[1].productId, '124');
  assert.equal(data.variants[1].productUrl, 'https://product.suning.com/0000000000/124.html');
  assert.deepEqual(data.variants[1].availability, {
    status: 'discontinued', displayText: '此商品已下架查看同类', quantity: null,
  });
  assert.equal(data.variants[1].price.kind, 'unknown');
  assert.equal(data.variants[1].price.amount, null);
  assert.equal(data.variants[1].region, null);
  assert.equal(data.variants[1].source, 'visited_option');
  assert.equal(data.variants[2].availability.status, 'not_sold_in_region');
  assert.deepEqual(data.missingFields, ['inventoryQuantity', 'region']);
  assert.ok(data.warnings.some((warning) => warning.includes('124') && warning.includes('已下架')));
  assert.equal(h.page.url(), base);
});

test('同SKU被跳转到其他店铺时快速失败', async (t) => {
  const h = await harness(t, (id) => html(id, { targetShop: '1234567890' }));
  await assert.rejects(collect(h.page, { url: base, limit: 2 }), /同一店铺/);
});

test('地区在规格间变化时失败，不混合不同配送地区的库存', async (t) => {
  const h = await harness(t, (id) => html(id, { region: id === '123' ? '浙江杭州上城区全区' : '江苏南京玄武区全区' }));
  await assert.rejects(collect(h.page, { url: base, limit: 2 }), /配送地区.*改变/);
});

test('人工中断后保留已采条目，恢复时核实当前目标并避免重复', async (t) => {
  const h = await harness(t, (id) => html(id));
  const progress = {};
  let interrupt = true;
  const checkpoint = async () => {
    if (interrupt && h.page.url().includes('/124.html')) { interrupt = false; throw new Error('模拟人工恢复'); }
  };
  await assert.rejects(collect(h.page, { url: base, limit: 3 }, { progress, checkpoint }), /模拟人工恢复/);
  assert.equal(progress.variantCollection.variants.length, 1);
  assert.equal(progress.expectedProductId, '124');
  const data = await collect(h.page, { url: base, limit: 3 }, { progress, checkpoint });
  assert.equal(data.variants.length, 3);
  assert.equal(new Set(data.variants.map((item) => item.productId)).size, 3);
  assert.equal(h.page.url(), base);
});

test('已取消信号在采集前暴露，不继续执行浏览器操作', async (t) => {
  const h = await harness(t, (id) => html(id));
  const controller = new AbortController();
  controller.abort(new Error('测试取消'));
  await assert.rejects(collect(h.page, { url: base }, { signal: controller.signal }), /测试取消/);
  assert.equal(h.requests.length, 1);
});
