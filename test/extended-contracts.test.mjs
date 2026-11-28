import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createExtendedSchemas } from '../src/extended-contracts.mjs';

// 独立注入价格结构，使本测试不依赖主契约如何导入扩展模块。
const PriceSchema = z.object({
  displayText: z.string().nullable(), amount: z.number().positive().nullable(), currency: z.literal('CNY'),
  kind: z.enum(['exact', 'starting_at', 'range', 'unknown']),
  min: z.number().positive().nullable(), max: z.number().positive().nullable(),
}).strict();
const { VariantsInputSchema, VariantsDataSchema, ReviewsInputSchema, ReviewsDataSchema } = createExtendedSchemas({ PriceSchema });
const at = '2026-11-29T00:00:00.000Z';
const link = (id, shop = '0000000000') => `https://product.suning.com/${shop}/${id}.html`;

function example() {
  return {
    schemaVersion: 1, kind: 'product_variants', platform: 'suning',
    productId: '123', productUrl: link('123'), collectedAt: at, title: '本地测试商品', region: '江苏南京玄武区',
    variants: [{
      productId: '123', productUrl: link('123'), label: '黑色', selectedOptions: [{ name: '颜色', value: '黑色' }],
      price: { displayText: '¥45.00', amount: 45, currency: 'CNY', kind: 'exact', min: null, max: null },
      availability: { status: 'in_stock', displayText: '有货', quantity: null },
      region: '江苏南京玄武区', collectedAt: at, source: 'selected_page',
    }, {
      productId: '124', productUrl: null, label: '白色', selectedOptions: [],
      price: { displayText: null, amount: null, currency: 'CNY', kind: 'unknown', min: null, max: null },
      availability: { status: 'unknown', displayText: '该选项不可选择', quantity: null },
      region: '江苏南京玄武区', collectedAt: at, source: 'option_restriction',
    }],
    coverage: { discovered: 2, returned: 2, visited: 1, truncated: false, scope: 'initial_page_options' },
    missingFields: ['inventoryQuantity', 'availability'], warnings: ['禁用选项未访问，不能推断库存数量'],
    fieldSources: { availability: '页面可售提示原文', region: '当前配送地区文字' },
  };
}

function rejectChange(change) {
  const value = example();
  change(value);
  assert.equal(VariantsDataSchema.safeParse(value).success, false);
}

test('逐规格输入仅接受苏宁链接、实时参数和规定的数量与超时范围', () => {
  assert.deepEqual(VariantsInputSchema.parse({ url: link('123') }), { url: link('123'), limit: 10 });
  for (const value of [
    { url: 'https://item.taobao.com/item.htm?id=123' }, { url: 'http://product.suning.com/0000000000/123.html' },
    { url: 'https://user:secret@product.suning.com/0000000000/123.html' },
    { url: link('123'), cacheMode: 'only_cache' }, { url: link('123'), limit: 31 },
    { url: link('123'), timeoutMs: 999 }, { url: link('123'), unknown: true },
  ]) assert.equal(VariantsInputSchema.safeParse(value).success, false);
});

test('评论输入默认读取当前商品实时第一页，显式支持关联范围及历史缓存', () => {
  assert.deepEqual(ReviewsInputSchema.parse({ url: link('123') }), {
    url: link('123'), page: 1, limit: 20, scope: 'current_product', cacheMode: 'refresh',
  });
  assert.equal(ReviewsInputSchema.parse({ url: link('123'), scope: 'cluster_all', cacheMode: 'only_cache' }).scope, 'cluster_all');
  for (const value of [
    { url: link('123'), page: 0 }, { url: link('123'), page: 101 }, { url: link('123'), limit: 21 },
    { url: link('123'), scope: 'all' }, { url: 'https://example.com/item/123' },
    { url: link('123'), timeoutMs: 120_001 }, { url: link('123'), include: 'reviews' },
  ]) assert.equal(ReviewsInputSchema.safeParse(value).success, false);
});

test('逐规格结果保留真实已访问页面与未访问受限选项的差别', () => {
  const parsed = VariantsDataSchema.parse(example());
  assert.equal(parsed.variants[0].productUrl, link('123'));
  assert.equal(parsed.variants[1].productUrl, null);
  assert.equal(parsed.coverage.visited, 1);
  assert.equal(parsed.variants[0].availability.quantity, null);
});

test('逐规格身份校验拒绝错商品、跨店铺、重复编号和未确认链接', () => {
  rejectChange((data) => { data.productId = '999'; });
  rejectChange((data) => { data.productUrl += '?tracking=1'; });
  rejectChange((data) => { data.variants[0].productUrl = link('999'); });
  rejectChange((data) => { data.variants[0].productUrl = link('123', '0070000000'); });
  rejectChange((data) => { data.variants[1].productId = '123'; });
  rejectChange((data) => { data.variants[1].productUrl = link('124'); });
  rejectChange((data) => { data.variants[0].productUrl = null; });
});

test('未知库存必须明确标记，数量和可售证据不能被推造', () => {
  rejectChange((data) => { data.missingFields = ['availability']; });
  rejectChange((data) => { data.missingFields = ['inventoryQuantity']; });
  rejectChange((data) => { data.region = null; });
  rejectChange((data) => { data.variants[1].region = null; });
  rejectChange((data) => { data.variants[0].availability.quantity = 99; });
  rejectChange((data) => { data.variants[0].availability.displayText = null; });
  const data = example();
  data.region = null;
  for (const variant of data.variants) variant.region = null;
  data.missingFields.push('region');
  assert.equal(VariantsDataSchema.safeParse(data).success, true);
});

test('逐规格结果必须从原选中页面开始，并保持同一地区及准确缺失项', () => {
  rejectChange((data) => { data.variants = []; Object.assign(data.coverage, { discovered: 0, returned: 0, visited: 0 }); });
  rejectChange((data) => { data.variants[0].source = 'visited_option'; });
  rejectChange((data) => { data.variants[0].productId = '999'; data.variants[0].productUrl = link('999'); });
  rejectChange((data) => { data.variants[1].region = '上海浦东新区'; });
  rejectChange((data) => { data.missingFields.push('inventedField'); });
});

test('未访问选项只能保留选项限制，不能伪造价格或已读取的库存状态', () => {
  rejectChange((data) => {
    data.variants[1].price = { displayText: '¥79.00', amount: 79, currency: 'CNY', kind: 'exact', min: null, max: null };
  });
  for (const status of ['in_stock', 'out_of_stock']) rejectChange((data) => {
    Object.assign(data.variants[1].availability, { status, displayText: status === 'in_stock' ? '有货' : '无货' });
    data.missingFields = ['inventoryQuantity'];
  });
  const data = example();
  Object.assign(data.variants[1].availability, { status: 'not_sold_in_region', displayText: '所选地区暂不销售' });
  data.missingFields = ['inventoryQuantity'];
  assert.equal(VariantsDataSchema.safeParse(data).success, true);
});

test('已访问的下架规格独立于无货状态，价格与隐藏地区明确保留未知', () => {
  const data = example();
  const discontinued = data.variants[1];
  Object.assign(discontinued, { productUrl: link('124'), region: null, source: 'visited_option' });
  Object.assign(discontinued.availability, { status: 'discontinued', displayText: '此商品已下架查看同类' });
  data.coverage.visited = 2;
  data.missingFields = ['inventoryQuantity', 'region'];
  assert.equal(VariantsDataSchema.safeParse(data).success, true);
  assert.equal(data.variants[0].region, data.region);

  const missingRegion = structuredClone(data);
  missingRegion.missingFields = ['inventoryQuantity'];
  assert.equal(VariantsDataSchema.safeParse(missingRegion).success, false);
  const noEvidence = structuredClone(data);
  noEvidence.variants[1].availability.displayText = null;
  assert.equal(VariantsDataSchema.safeParse(noEvidence).success, false);
  const inventedPrice = structuredClone(data);
  inventedPrice.variants[1].price = { displayText: '¥79.00', amount: 79, currency: 'CNY', kind: 'exact', min: null, max: null };
  assert.equal(VariantsDataSchema.safeParse(inventedPrice).success, false);
  const unvisited = structuredClone(data);
  Object.assign(unvisited.variants[1], { productUrl: null, source: 'option_restriction' });
  unvisited.coverage.visited = 1;
  assert.equal(VariantsDataSchema.safeParse(unvisited).success, false);
});

test('逐规格覆盖标记和访问计数与实际返回条目一致', () => {
  rejectChange((data) => { data.coverage.returned = 1; });
  rejectChange((data) => { data.coverage.visited = 2; });
  rejectChange((data) => { data.coverage.discovered = 1; });
  rejectChange((data) => { data.coverage.truncated = true; });
  const data = example();
  data.coverage.discovered = 3;
  data.coverage.truncated = true;
  assert.equal(VariantsDataSchema.safeParse(data).success, true);
});

function reviewExample() {
  return {
    schemaVersion: 1, kind: 'product_reviews', platform: 'suning', productId: '123', productUrl: link('123'),
    collectedAt: at, scope: 'current_product', summary: { countText: '全部(192)', totalCount: 192 },
    pagination: { page: 1, hasNextPage: true, nextPage: 2, loadedCount: 10, returnedCount: 1, requestedLimit: 1, omittedOnPage: 9 },
    items: [{ reviewId: '987654', productId: '123', text: '本地测试评价，保留完整正文。', textComplete: true,
      variantText: '黑色', publishedAtText: '2026-11-28', rating: null, images: [],
      followUps: [{ text: '[当天追加]本地测试追评', publishedAtText: null }], merchantReplies: [] }],
    fieldSources: { text: '评价正文节点', scope: '只看当前商品控件的实际状态' },
    missingFields: ['rating', 'merchantReplies'], warnings: ['未取得可靠数字评分与商家回复'],
  };
}

function rejectReviewChange(change) {
  const value = reviewExample();
  change(value);
  assert.equal(ReviewsDataSchema.safeParse(value).success, false);
}

test('评论结果保留分页上限、实际加载数量、正文完整性和追评原文', () => {
  const parsed = ReviewsDataSchema.parse(reviewExample());
  assert.equal(parsed.pagination.loadedCount, 10);
  assert.equal(parsed.pagination.returnedCount, 1);
  assert.equal(parsed.pagination.omittedOnPage, 9);
  assert.equal(parsed.items[0].followUps[0].publishedAtText, null);
  assert.equal(parsed.items[0].rating, null);
});

test('评论身份和范围校验拒绝混入其他SKU，关联范围保留真实编号', () => {
  rejectReviewChange((data) => { data.productId = '999'; });
  rejectReviewChange((data) => { data.productUrl = 'https://item.taobao.com/item.htm?id=123'; });
  rejectReviewChange((data) => { data.items[0].productId = '124'; });
  rejectReviewChange((data) => { data.items[0].productId = '000123'; });
  const data = reviewExample();
  data.scope = 'cluster_all';
  data.items[0].productId = '124';
  assert.equal(ReviewsDataSchema.safeParse(data).success, true);
});

test('评论页码、去重、加载数和截断数量必须一致', () => {
  rejectReviewChange((data) => { data.pagination.nextPage = 3; });
  rejectReviewChange((data) => { data.pagination.hasNextPage = false; });
  rejectReviewChange((data) => { data.pagination.loadedCount = 0; });
  rejectReviewChange((data) => { data.pagination.omittedOnPage = 0; });
  rejectReviewChange((data) => { data.pagination.returnedCount = 2; });
  rejectReviewChange((data) => {
    data.items.push(structuredClone(data.items[0]));
    Object.assign(data.pagination, { returnedCount: 2, requestedLimit: 2, omittedOnPage: 8 });
  });
  const data = reviewExample();
  Object.assign(data.pagination, { page: 100, nextPage: null });
  assert.equal(ReviewsDataSchema.safeParse(data).success, true);
});

test('评论无法确认全文时必须标注缺失，拒绝空正文和带凭据图片', () => {
  rejectReviewChange((data) => { data.items[0].textComplete = null; });
  rejectReviewChange((data) => { data.items[0].textComplete = false; });
  rejectReviewChange((data) => { data.items[0].text = ' '; });
  rejectReviewChange((data) => { data.items[0].images = ['https://name:secret@example.com/image.jpg']; });
  rejectReviewChange((data) => { data.items[0].images = ['file:///C:/private.jpg']; });
  rejectReviewChange((data) => { data.items[0].images = ['not-a-url']; });
  const data = reviewExample();
  data.items[0].textComplete = null;
  data.missingFields.push('fullText');
  assert.equal(ReviewsDataSchema.safeParse(data).success, true);
});
