import { z } from 'zod';
import { resolveProductUrl } from './sources.mjs';
import { createExtendedSchemas } from './extended-contracts.mjs';
import { parseSearchRequest } from './suning.mjs';

export const apiVersion = 2;
export const CacheModeSchema = z.enum(['prefer_cache', 'refresh', 'only_cache']);
export const SortSchema = z.enum(['relevance', 'price_asc', 'price_desc']);
const iso = z.string().datetime({ offset: true });
const nullableText = z.string().nullable();
const httpsUrl = z.string().url().refine((text) => {
  const url = new URL(text);
  return url.protocol === 'https:' && !url.username && !url.password;
}, '需要不含账号凭据的 HTTPS 链接');
const imageUrl = z.string().url().refine((text) => {
  const url = new URL(text);
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
}, '图片需要不含账号凭据的 HTTP(S) 网址');
const productUrl = httpsUrl.refine((url) => {
  try { resolveProductUrl(url); return true; } catch { return false; }
}, '商品链接不在已支持来源范围内，请先调用 list_sources');
const callOptions = {
  cacheMode: CacheModeSchema.default('prefer_cache'),
  timeoutMs: z.number().int().min(1000).max(120_000).optional(),
};
const minimumPrice = z.number().finite().min(0).max(100_000_000).multipleOf(0.01);
const maximumPrice = z.number().finite().positive().max(100_000_000).multipleOf(0.01);

export const SearchInputSchema = z.object({
  query: z.string().trim().min(1).max(100),
  platform: z.literal('suning').default('suning'),
  page: z.number().int().min(1).max(100).default(1),
  limit: z.number().int().min(1).max(30).default(6),
  sort: SortSchema.default('relevance'),
  minPrice: minimumPrice.optional(),
  maxPrice: maximumPrice.optional(),
  excludeProductUrls: z.array(httpsUrl.refine((url) => {
    try { return resolveProductUrl(url).platform === 'suning'; } catch { return false; }
  }, '排除列表需要苏宁原始商品链接')).max(300).default([]),
  ...callOptions,
}).strict().refine((input) => input.minPrice == null || input.maxPrice == null || input.minPrice <= input.maxPrice,
  { message: '最低价不能大于最高价', path: ['maxPrice'] });
export const DetailInputSchema = z.object({ url: productUrl, ...callOptions }).strict();
export const SessionInputSchema = z.object({ sessionId: z.string().trim().uuid() }).strict();

export const PriceSchema = z.object({
  displayText: nullableText, amount: z.number().positive().nullable(), currency: z.literal('CNY'),
  kind: z.enum(['exact', 'starting_at', 'range', 'unknown']),
  min: z.number().positive().nullable(), max: z.number().positive().nullable(),
}).strict().superRefine((price, ctx) => {
  const valid = price.kind === 'exact' ? price.amount !== null && price.min === null && price.max === null
    : price.kind === 'starting_at' ? price.amount === null && price.min !== null && price.max === null
      : price.kind === 'range' ? price.amount === null && price.min !== null && price.max !== null && price.min <= price.max
        : price.amount === null && price.min === null && price.max === null;
  if (!valid) ctx.addIssue({ code: 'custom', message: '价格类型与金额字段不一致' });
});

export const { VariantsInputSchema, VariantsDataSchema, ReviewsInputSchema, ReviewsDataSchema } = createExtendedSchemas({ PriceSchema });

export const DetailDataSchema = z.object({
  schemaVersion: z.literal(2), kind: z.literal('product_detail'), platform: z.string(),
  productId: z.string().min(1), title: z.string().refine((value) => value.trim().length > 0), productUrl: httpsUrl, collectedAt: iso,
  sourceRole: z.enum(['retailer_product', 'manufacturer_specs']),
  price: PriceSchema, shopName: nullableText,
  specifications: z.array(z.object({ name: z.string().min(1), value: z.string().min(1) }).strict()),
  options: z.array(z.object({ name: z.string(), values: z.array(z.object({ text: z.string(), selected: z.boolean().nullable() }).strict()) }).strict()),
  images: z.array(imageUrl),
  description: z.object({ text: nullableText, images: z.array(imageUrl) }).strict(),
  reviews: z.object({ countText: nullableText, tags: z.array(z.string()), items: z.array(z.object({ text: z.string(), variantText: nullableText }).strict()) }).strict(),
  fieldSources: z.record(z.string(), z.string()), missingFields: z.array(z.string()), warnings: z.array(z.string()),
  selection: z.object({
    priceScope: z.literal('current_product_page'),
    selectedOptions: z.array(z.object({ name: z.string(), value: z.string() }).strict()),
    stockStatus: z.literal('not_read'),
  }).strict(),
  qualityIssues: z.array(z.object({ code: z.string(), field: z.string(), message: z.string(), evidence: z.array(z.string()) }).strict()),
}).strict().superRefine((detail, ctx) => {
  let identity;
  try { identity = resolveProductUrl(detail.productUrl); } catch { /* 作为契约错误统一报告。 */ }
  if (!identity || identity.url !== detail.productUrl || identity.platform !== detail.platform
    || identity.productId !== detail.productId || (identity.sourceRole || 'retailer_product') !== detail.sourceRole) {
    ctx.addIssue({ code: 'custom', message: '详情商品身份、链接和来源角色不一致' });
  }
  const missing = {
    productId: !detail.productId, price: detail.price.kind === 'unknown', shopName: !detail.shopName,
    specifications: !detail.specifications.length, options: !detail.options.length, images: !detail.images.length,
    description: !detail.description.text && !detail.description.images.length,
    reviewSummary: !detail.reviews.countText && !detail.reviews.tags.length, reviews: !detail.reviews.items.length,
  };
  const expected = Object.keys(missing).filter((key) => missing[key]);
  if (detail.missingFields.length !== expected.length || expected.some((key) => !detail.missingFields.includes(key))) {
    ctx.addIssue({ code: 'custom', message: 'missingFields 与实际缺失字段不一致' });
  }
});

export const SearchProductSchema = z.object({
  platform: z.literal('suning'), sku: z.string().regex(/^\d+$/), title: z.string().refine((value) => value.trim().length > 0), price: z.number().positive().nullable(),
  currency: z.literal('CNY'), priceText: nullableText, priceStatus: z.enum(['displayed', 'not_available']),
  shopName: nullableText, commentText: nullableText, productUrl: httpsUrl,
  imageUrl: imageUrl.nullable(), sourceUrl: httpsUrl, collectedAt: iso,
}).strict().superRefine((product, ctx) => {
  let identity;
  try { identity = resolveProductUrl(product.productUrl); } catch { /* 输出契约错误。 */ }
  if (!identity || identity.platform !== 'suning' || identity.productId !== product.sku || identity.url !== product.productUrl) {
    ctx.addIssue({ code: 'custom', message: '搜索商品的链接与SKU不一致' });
  }
  if (!parseSearchRequest(product.sourceUrl)) ctx.addIssue({ code: 'custom', message: '搜索商品缺少有效苏宁搜索页来源' });
  if ((product.price !== null) !== (product.priceStatus === 'displayed') || (product.price !== null && !product.priceText)) {
    ctx.addIssue({ code: 'custom', message: '搜索价格与显示状态不一致' });
  }
});
export const SearchDataSchema = z.object({
  schemaVersion: z.literal(3), platform: z.literal('suning'), query: z.string(), collectedAt: iso,
  sourceUrl: httpsUrl, count: z.number().int().nonnegative(), products: z.array(SearchProductSchema),
  filters: z.object({ sort: SortSchema, minPrice: z.number().nullable(), maxPrice: z.number().nullable() }).strict(),
  pagination: z.object({
    page: z.number().int().positive(), totalPages: z.number().int().positive().nullable(),
    totalResults: z.number().int().nonnegative().nullable(), hasNextPage: z.boolean().nullable(),
    nextPage: z.number().int().positive().nullable(), cardsOnPage: z.number().int().nonnegative(),
    returnedCount: z.number().int().nonnegative(), omittedOnPage: z.number().int().nonnegative(),
    requestedLimit: z.number().int().positive(),
  }).strict(),
  deduplication: z.object({ duplicateCards: z.number().int().nonnegative(), excludedPreviouslySeen: z.number().int().nonnegative() }).strict(),
  priceNote: z.string(), warnings: z.array(z.string()),
}).strict().superRefine((data, ctx) => {
  if (data.count !== data.products.length || data.pagination.returnedCount !== data.products.length) {
    ctx.addIssue({ code: 'custom', message: '返回数量与商品数组不一致' });
  }
  if (new Set(data.products.map((product) => product.productUrl)).size !== data.products.length) ctx.addIssue({ code: 'custom', message: '同一搜索结果中商品链接重复' });
  const origin = parseSearchRequest(data.sourceUrl);
  if (!origin || origin.query !== data.query || data.products.some((product) => product.sourceUrl !== data.sourceUrl)) {
    ctx.addIssue({ code: 'custom', message: '商品来源与搜索任务不一致' });
  }
  if (data.count > data.pagination.requestedLimit || data.count > data.pagination.cardsOnPage
    || (data.pagination.totalPages !== null && data.pagination.page > data.pagination.totalPages)) {
    ctx.addIssue({ code: 'custom', message: '搜索分页与返回数量不一致' });
  }
});

export const CacheMetadataSchema = z.object({
  mode: CacheModeSchema, enabled: z.boolean(), hit: z.boolean(), stale: z.boolean(),
  storedAt: iso.nullable(), expiresAt: iso.nullable(), ageMs: z.number().nonnegative().nullable(),
}).strict();
const pendingStatuses = ['needs_login_or_verification', 'not_ready', 'wrong_page'];
const terminalStatuses = ['blocked', 'unavailable', 'empty', 'cache_miss', 'timeout', 'cancelled', 'expired'];
export const ToolResultSchema = z.object({
  apiVersion: z.literal(apiVersion),
  status: z.enum(['ok', 'partial', ...pendingStatuses, ...terminalStatuses, 'closed']),
  operation: z.enum(['search', 'detail', 'variants', 'reviews']).optional(), platform: z.string().optional(),
  requestId: z.string().uuid().optional(), data: z.union([SearchDataSchema, DetailDataSchema, VariantsDataSchema, ReviewsDataSchema]).optional(),
  cache: CacheMetadataSchema.optional(), savedPath: z.string().nullable().optional(),
  runtime: z.object({ browserUsed: z.boolean(), browserReused: z.boolean(), elapsedMs: z.number().nonnegative() }).strict().optional(),
  sessionId: z.string().uuid().optional(), targetUrl: httpsUrl.optional(), expiresAt: iso.optional(),
  message: z.string().optional(), nextTool: z.string().optional(), instruction: z.string().optional(),
  httpStatus: z.number().int().optional(), pageTitle: nullableText.optional(), pageLocation: z.string().optional(),
}).strict().superRefine((result, ctx) => {
  if (['ok', 'partial'].includes(result.status)) {
    if (!result.data || !result.cache || !result.runtime || !result.requestId || !result.operation) {
      ctx.addIssue({ code: 'custom', message: '成功结果缺少数据、缓存或运行依据' });
    }
    if (result.operation === 'search' && result.data?.schemaVersion !== 3) ctx.addIssue({ code: 'custom', message: '搜索必须返回搜索数据结构' });
    if (result.operation === 'detail' && result.data?.schemaVersion !== 2) ctx.addIssue({ code: 'custom', message: '详情必须返回详情数据结构' });
    if (result.operation === 'variants' && result.data?.kind !== 'product_variants') ctx.addIssue({ code: 'custom', message: '规格工具必须返回逐规格数据' });
    if (result.operation === 'reviews' && result.data?.kind !== 'product_reviews') ctx.addIssue({ code: 'custom', message: '评论工具必须返回评论分页数据' });
    if (result.data && result.data.platform !== result.platform) ctx.addIssue({ code: 'custom', message: '结果平台与数据平台不一致' });
    if (['detail', 'variants', 'reviews'].includes(result.operation) && result.data?.missingFields
      && (result.status === 'partial') !== Boolean(result.data.missingFields.length)) ctx.addIssue({ code: 'custom', message: '成功状态与缺失字段不一致' });
    if (result.operation === 'search' && result.status !== 'ok') ctx.addIssue({ code: 'custom', message: '搜索成功状态应为ok' });
    if (result.cache && result.runtime) {
      if (result.cache.hit === result.runtime.browserUsed || (!result.runtime.browserUsed && result.runtime.browserReused)) {
        ctx.addIssue({ code: 'custom', message: '缓存命中与浏览器使用状态不一致' });
      }
      if (result.cache.mode === 'only_cache' && (!result.cache.hit || result.runtime.browserUsed)) ctx.addIssue({ code: 'custom', message: 'only_cache不能访问网站或伪造缓存成功' });
      if (result.cache.mode === 'refresh' && result.cache.hit) ctx.addIssue({ code: 'custom', message: 'refresh不能返回缓存命中' });
      if (result.cache.stale && (result.cache.mode !== 'only_cache' || !result.cache.hit)) ctx.addIssue({ code: 'custom', message: '过期缓存必须由only_cache显式读取' });
      if (result.cache.hit && (!result.cache.enabled || result.cache.storedAt === null || result.cache.expiresAt === null || result.cache.ageMs === null)) {
        ctx.addIssue({ code: 'custom', message: '缓存命中缺少可靠时间依据' });
      }
    }
  }
  if (pendingStatuses.includes(result.status) && result.data) ctx.addIssue({ code: 'custom', message: '等待操作状态不能携带成功数据' });
  if (pendingStatuses.includes(result.status) && (!result.sessionId || !result.targetUrl || !result.expiresAt || !result.message)) {
    ctx.addIssue({ code: 'custom', message: '待人工处理结果缺少会话、目标或过期时间' });
  }
  if (terminalStatuses.includes(result.status) && (result.data || result.sessionId)) ctx.addIssue({ code: 'custom', message: '终结状态不能携带成功数据或可继续会话' });
  if (result.status === 'closed' && !result.sessionId) ctx.addIssue({ code: 'custom', message: '关闭结果需要会话编号' });
});

export const SourcesOutputSchema = z.object({
  apiVersion: z.literal(apiVersion),
  sources: z.array(z.object({ id: z.string(), name: z.string(), search: z.boolean(), detail: z.boolean() }).passthrough()),
  unsupportedSources: z.array(z.object({ id: z.string(), reason: z.string() }).strict()), note: z.string(),
}).strict();

export function enrichDetail(detail) {
  const qualityIssues = [];
  const ergonomic = detail.specifications.find((item) => item.name === '人体工学');
  if (ergonomic?.value === '否' && /人体工学/.test(detail.title) && !/(?:非|不是|不支持|不具备)人体工学/.test(detail.title)) {
    qualityIssues.push({ code: 'title_spec_conflict', field: '人体工学',
      message: '标题含人体工学描述，但参数表明确为否，请核对原始商品信息。',
      evidence: [detail.title, '人体工学：否'] });
  }
  return DetailDataSchema.parse({ ...detail,
    selection: { priceScope: 'current_product_page',
      selectedOptions: detail.options.flatMap((group) => group.values.filter((value) => value.selected === true).map((value) => ({ name: group.name, value: value.text }))),
      stockStatus: 'not_read' },
    qualityIssues,
  });
}
