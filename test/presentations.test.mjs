import test from 'node:test';
import assert from 'node:assert/strict';
import { ProductRegistry, InvalidReference } from '../src/product-registry.mjs';
import { presentProducts, presentComparison } from '../src/presentations.mjs';

const shopA = 'https://product.suning.com/0000000001/10809171724.html';
const shopB = 'https://product.suning.com/0000000002/10809171724.html';

function card(url, { shopName = '苏宁自营', price = 89, title = '美的电热水壶 1.7L' } = {}) {
  return {
    platform: 'suning', sku: '10809171724', title, price, currency: 'CNY', priceText: `¥${price}.00`,
    priceStatus: 'displayed', shopName, commentText: '5000条评价', productUrl: url, imageUrl: 'https://img.suning.com/a.jpg',
    sourceUrl: 'https://search.suning.com/%E7%94%B5%E7%83%AD%E6%B0%B4%E5%A3%B6/', collectedAt: '2026-12-03T00:00:00Z',
  };
}

function detail(url, { shopName = '苏宁自营', price = 89 } = {}) {
  return {
    productUrl: url, productId: '10809171724', title: '美的电热水壶 1.7L', collectedAt: '2026-12-03T00:00:00Z',
    price: { kind: 'exact', amount: price, displayText: `¥${price}.00`, currency: 'CNY', min: null, max: null },
    shopName, images: ['https://img.suning.com/detail.jpg'],
    specifications: [{ name: '容量值', value: '1.7L' }, { name: '额定功率', value: '1800W' }],
    reviews: { countText: '5000条评价' }, qualityIssues: [], warnings: [],
  };
}

function registryWithTwoShops() {
  const registry = new ProductRegistry();
  registry.addCard(card(shopA, { price: 89 }));
  registry.addDetail(detail(shopA));
  registry.addCard(card(shopB, { shopName: '苏宁专营店', price: 95 }));
  registry.addDetail(detail(shopB, { shopName: '苏宁专营店', price: 95 }));
  return registry;
}

test('商品引用未知或重复时整体拒绝展示，服务端不编造字段', () => {
  const registry = registryWithTwoShops();
  const unknown = presentProducts(registry, { picks: [{ productId: '99999999999', reason: '不存在' }] });
  assert.equal(unknown.status, 'rejected');
  assert.deepEqual(unknown.rejectedRefs, ['99999999999']);
  assert.deepEqual(unknown.products, []);
  assert.match(unknown.message, /拒绝展示/);

  const duplicate = presentProducts(registry, { picks: [{ productId: shopA }, { productId: shopA }] });
  assert.equal(duplicate.status, 'rejected');
  assert.deepEqual(duplicate.products, []);
  assert.equal(unknown.status === 'rejected' && duplicate.status === 'rejected', true);
});

test('同编号多店报价必须用完整链接区分，卡片字段由服务端回填', () => {
  const registry = registryWithTwoShops();
  assert.throws(() => registry.resolve('10809171724'), error => {
    assert.ok(error instanceof InvalidReference);
    assert.equal(error.code, 'ambiguous_reference');
    assert.equal(error.candidates.length, 2);
    return true;
  });
  const result = presentProducts(registry, {
    title: '电热水壶', layout: 'list',
    picks: [{ productId: shopA, reason: '价格更低' }, { productId: shopB, reason: '店铺不同' }],
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.layout, 'list');
  assert.deepEqual(result.products.map(product => [product.title, product.priceText, product.productUrl, product.evidence, product.reason]), [
    ['美的电热水壶 1.7L', '¥89.00', shopA, 'detail', '价格更低'],
    ['美的电热水壶 1.7L', '¥95.00', shopB, 'detail', '店铺不同'],
  ]);
});

test('两件、三件、四件对比都能显示，缺失维度标为未知', () => {
  const registry = new ProductRegistry();
  const urls = [1, 2, 3, 4].map(index => `https://product.suning.com/000000000${index}/1080917172${index}.html`);
  for (const [index, url] of urls.entries()) {
    registry.addDetail({
      ...detail(url), productId: `1080917172${index}`,
      specifications: index === 0 ? [{ name: '容量值', value: '1.7L' }] : [{ name: '容量值', value: '1.5L' }],
    });
  }
  for (const count of [2, 3, 4]) {
    const result = presentComparison(registry, {
      entries: urls.slice(0, count).map((url, index) => ({ productId: url, pros: ['a'], cons: [], bestFor: `场景 ${index}` })),
      dimensions: ['容量值', '额定功率'],
    });
    assert.equal(result.status, 'ok');
    assert.equal(result.entries.length, count);
    assert.deepEqual(result.dimensions[0].values, urls.slice(0, count).map((_, index) => index === 0 ? '1.7L' : '1.5L'));
    assert.deepEqual(result.dimensions[1].values, Array.from({ length: count }, () => null));
  }
  assert.throws(() => presentComparison(registry, {
    entries: [...urls, urls[0]].map(url => ({ productId: url })), dimensions: ['容量值'],
  }), /entries/);
});

test('对比里出现未知引用时整体拒绝，不保留半张表', () => {
  const registry = registryWithTwoShops();
  const result = presentComparison(registry, {
    entries: [{ productId: shopA, pros: [], cons: [], bestFor: '' }, { productId: 'https://product.suning.com/0000000001/1.html' }],
    dimensions: ['容量值'],
  });
  assert.equal(result.status, 'rejected');
  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.dimensions, []);
  assert.equal(result.rejectedRefs.length, 1);
});

test('对比字段只回填同名证据，Apple 详情可按完整链接展示', () => {
  const registry = new ProductRegistry();
  const apple = 'https://www.apple.com.cn/apple-vision-pro/specs/';
  registry.addDetail({ ...detail(apple), platform: 'apple', specifications: [{ name: '净重', value: '600g' }] });
  registry.addDetail({ ...detail(shopA), specifications: [
    { name: '包装重量', value: '1300g' },
    { name: '内存容量 ×', value: '16GB' },
  ] });
  const result = presentComparison(registry, {
    entries: [{ productId: apple }, { productId: shopA }],
    dimensions: ['重量', '内存容量'],
  });
  assert.equal(result.entries[0].sku, 'apple-vision-pro');
  assert.deepEqual(result.dimensions.map(item => item.values), [[null, null], [null, '16GB']]);
});
