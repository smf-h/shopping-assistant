import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCards, pageState } from '../src/collector.mjs';

const meta = {
  platform: 'suning', sourceUrl: 'https://search.suning.com/test/',
  collectedAt: '2026-11-28T00:00:00Z', limit: 30,
};
const product = {
  sku: '123', title: '测试商品（仅供测试）', priceValueText: '45.00', priceText: '¥45.00',
  productUrl: 'https://product.suning.com/0000000000/123.html',
  imageUrl: '//imgservice.suning.cn/test.jpg', shopName: '测试店铺', commentText: '10+评价',
};

test('保留可追溯链接和价格原文，输出明确数值价格', () => {
  const [p] = normalizeCards([product], meta);
  assert.equal(p.price, 45);
  assert.equal(p.priceText, '¥45.00');
  assert.equal(p.sourceUrl, meta.sourceUrl);
  assert.equal(p.collectedAt, meta.collectedAt);
  assert.equal(p.imageUrl, 'https://imgservice.suning.cn/test.jpg');
});

test('区间价、登录提示和空价格不能被误当成成交价格', () => {
  for (const text of ['45-79', '登录查看', '', '券后45', '0.00']) {
    const [p] = normalizeCards([{ ...product, priceValueText: text, priceText: text }], meta);
    assert.equal(p.price, null);
    assert.equal(p.priceStatus, 'not_available');
    assert.equal(p.priceText, text);
  }
});

test('重复卡片去重，但同 SKU 不同店铺的报价仍保留', () => {
  const otherShop = { ...product, productUrl: 'https://product.suning.com/1234567890/123.html' };
  assert.equal(normalizeCards([product, product, otherShop], meta).length, 2);
});

test('不输出缺少标题或真实链接的空壳卡片，也不接受伪装的域名', () => {
  const bad = [
    { ...product, title: null }, { ...product, productUrl: null },
    { ...product, productUrl: 'https://product.suning.com.example.org/123.html' },
  ];
  assert.deepEqual(normalizeCards(bad, meta), []);
});

test('平台明确限制访问时返回 blocked，即使页面还残留商品卡片', () => {
  assert.equal(pageState({ url: meta.sourceUrl, title: '搜索', text: '抱歉由于访问频繁导致无法搜索', cardCount: 12 }), 'blocked');
});

test('区分人工登录、暂无商品和可读取的商品页面', () => {
  const snapshot = { url: meta.sourceUrl, title: '搜索', text: '', cardCount: 0 };
  assert.equal(pageState({ ...snapshot, url: 'https://passport.jd.com/new/login.aspx' }), 'manual');
  assert.equal(pageState({ ...snapshot, text: '没有找到符合条件的商品' }), 'empty');
  assert.equal(pageState({ ...snapshot, cardCount: 3 }), 'products');
});

test('登录验证页面即使残留旧商品卡片也不能继续采集', () => {
  assert.equal(pageState({ url: 'https://passport.jd.com/new/login.aspx', title: '登录', text: '', cardCount: 12 }), 'manual');
  assert.equal(pageState({ url: meta.sourceUrl, title: '京东验证', text: '', cardCount: 12 }), 'manual');
});
