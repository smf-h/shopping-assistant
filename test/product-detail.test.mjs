import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDetail } from '../src/product-detail.mjs';

const meta = {
  platform: 'suning',
  productUrl: 'https://product.suning.com/0000000000/123.html',
  collectedAt: '2026-11-28T12:00:00.000Z',
};
const normalize = (raw = {}) => normalizeDetail({ title: '仅供测试的商品', ...raw }, meta);

test('详情记录只包含明确字段，保留字段来源和公开评论，不携带用户名', () => {
  const detail = normalize({
    productId: '123', priceText: '¥45.00', shopName: '测试店铺',
    specifications: [{ name: '连接方式', value: '蓝牙' }],
    options: [{ name: '颜色', values: [{ text: '黑色', selected: true }] }],
    images: ['https://img.example.com/product.jpg'],
    descriptionText: '商品说明', descriptionImages: ['https://img.example.com/detail.jpg'],
    reviewSummary: { countText: '100+评价', tags: ['轻便'] },
    reviews: [{ text: '手感舒适', variantText: '黑色', username: '不应输出的用户', userId: 'secret' }],
    fieldSources: { specifications: '.parameters li', reviews: '.comment-content' },
    warnings: ['仅为当前显示价'], username: '不应输出的用户',
  });
  assert.equal(detail.schemaVersion, 2);
  assert.equal(detail.kind, 'product_detail');
  assert.equal(detail.platform, meta.platform);
  assert.equal(detail.productId, '123');
  assert.equal(detail.productUrl, meta.productUrl);
  assert.equal(detail.collectedAt, meta.collectedAt);
  assert.deepEqual(detail.fieldSources, { specifications: '.parameters li', reviews: '.comment-content' });
  assert.deepEqual(detail.reviews.items, [{ text: '手感舒适', variantText: '黑色' }]);
  assert.deepEqual(detail.warnings, ['仅为当前显示价']);
  assert.deepEqual(detail.missingFields, []);
  assert.equal(JSON.stringify(detail).includes('不应输出的用户'), false);
  assert.equal(JSON.stringify(detail).includes('secret'), false);
});

test('明确的单价可解析，原始价格文本仍完整保留', () => {
  for (const [source, amount] of [['45.00', 45], [' ￥ 45.00 元 ', 45], ['¥1,299.00', 1299]]) {
    assert.deepEqual(normalize({ priceText: source }).price, {
      displayText: source, amount, currency: 'CNY', kind: 'exact', min: null, max: null,
    });
  }
});

test('起价不能变成确定单价，也不能代表所有规格价格', () => {
  const detail = normalize({ priceText: '3.88起' });
  assert.deepEqual(detail.price, {
    displayText: '3.88起', amount: null, currency: 'CNY', kind: 'starting_at', min: 3.88, max: null,
  });
  assert.equal(detail.missingFields.includes('price'), false);
});

test('区间价保留上下界，不自行挑选最低价作为单价', () => {
  for (const source of ['12-20', '￥12.00 ～ ￥20.00', '12元至20元']) {
    assert.deepEqual(normalize({ priceText: source }).price, {
      displayText: source, amount: null, currency: 'CNY', kind: 'range', min: 12, max: 20,
    });
  }
});

test('多价格、促销混杂、零价、倒序区间和不明确文本保持未知', () => {
  for (const source of ['原价99 券后45', '¥45 ¥99', '45.00 99.00', '0', '0.00起', '0-20', '20-12', '登录查看', '¥', '-45']) {
    const detail = normalize({ priceText: source });
    assert.deepEqual(detail.price, {
      displayText: source, amount: null, currency: 'CNY', kind: 'unknown', min: null, max: null,
    });
    assert.equal(detail.missingFields.includes('price'), true);
  }
});

test('缺失字段维持空值，不能凭标题补造参数、规格、介绍或评论', () => {
  const detail = normalize({ title: '蓝牙静音办公鼠标 黑色' });
  assert.equal(detail.productId, null);
  assert.equal(detail.price.displayText, null);
  assert.equal(detail.shopName, null);
  assert.deepEqual(detail.specifications, []);
  assert.deepEqual(detail.options, []);
  assert.deepEqual(detail.description, { text: null, images: [] });
  assert.deepEqual(detail.reviews, { countText: null, tags: [], items: [] });
  for (const field of ['price', 'specifications', 'options', 'description', 'reviews']) {
    assert.equal(detail.missingFields.includes(field), true);
  }
});

test('图片链接解析相对路径并去重，过滤危险协议、无效地址和内嵌账号凭据', () => {
  const detail = normalize({
    images: [
      '//img.example.com/product.jpg', 'https://img.example.com/product.jpg',
      '/images/two.jpg', 'data:image/png;base64,abc', 'javascript:alert(1)',
      'file:///C:/secret.txt', 'blob:https://example.com/id', 'http://[invalid',
      'https://user:password@example.com/private.jpg',
    ],
    descriptionImages: ['https://img.example.com/detail.jpg', 'data:abc'],
  });
  assert.deepEqual(detail.images, ['https://img.example.com/product.jpg', 'https://product.suning.com/images/two.jpg']);
  assert.deepEqual(detail.description.images, ['https://img.example.com/detail.jpg']);
  assert.equal(detail.missingFields.includes('description'), false);
});

test('未读取选中状态时保留未知，不将其默认为未选中', () => {
  const detail = normalize({ options: [{ name: '颜色', values: [{ text: '黑色' }, { text: '白色', selected: false }] }] });
  assert.deepEqual(detail.options[0].values, [{ text: '黑色', selected: null }, { text: '白色', selected: false }]);
});

test('缺少标题和违反字段契约的适配器结果直接失败', () => {
  assert.throws(() => normalizeDetail({ title: '  ' }, meta), /缺少标题/);
  assert.throws(() => normalizeDetail({}, meta), /缺少标题/);
  assert.throws(() => normalize({ specifications: '错误结构' }), /specifications 必须是数组/);
  assert.throws(() => normalize({ options: [{ name: '颜色', values: [{ text: '黑色', selected: 'true' }] }] }), /selected 必须是布尔值/);
  assert.throws(() => normalizeDetail({ title: '商品' }, { ...meta, productUrl: 'file:///C:/private.txt' }), /HTTP/);
});
