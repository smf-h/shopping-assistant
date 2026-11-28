import { z } from 'zod';
import { resolveProductUrl } from './sources.mjs';

const iso = z.string().datetime({ offset: true });
const nonemptyText = z.string().refine((value) => value.trim().length > 0, '文本不能为空');
const nullableText = nonemptyText.nullable();
const timeoutMs = z.number().int().min(1000).max(120_000).optional();
const sku = z.string().regex(/^\d+$/);

function identifySuning(url) {
  try {
    const identity = resolveProductUrl(url);
    return identity.platform === 'suning' ? identity : null;
  } catch { return null; }
}

const suningUrl = z.string().url().refine((url) => Boolean(identifySuning(url)), '需要苏宁原始商品链接');
const imageUrl = z.string().url().refine((value) => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}, '评论图片需要不含账号凭据的 HTTP(S) 链接');
const selectedOptions = z.array(z.object({ name: nonemptyText, value: nonemptyText }).strict());

function validateIdentity(ctx, { productId, productUrl }, path = []) {
  const identity = identifySuning(productUrl);
  if (!identity || identity.url !== productUrl || identity.productId !== productId) {
    ctx.addIssue({ code: 'custom', path: [...path, 'productUrl'], message: '苏宁商品编号与规范化链接不一致' });
    return null;
  }
  return identity;
}

/** 注入基础价格契约，避免与主 contracts 模块产生循环依赖。 */
export function createExtendedSchemas({ PriceSchema }) {
  if (!PriceSchema || typeof PriceSchema.parse !== 'function') throw new TypeError('PriceSchema 必须是 Zod 价格契约');

  const VariantsInputSchema = z.object({
    url: suningUrl,
    limit: z.number().int().min(1).max(30).default(10),
    timeoutMs,
  }).strict();

  const ReviewsInputSchema = z.object({
    url: suningUrl,
    page: z.number().int().min(1).max(100).default(1),
    limit: z.number().int().min(1).max(20).default(20),
    scope: z.enum(['current_product', 'cluster_all']).default('current_product'),
    cacheMode: z.enum(['prefer_cache', 'refresh', 'only_cache']).default('refresh'),
    timeoutMs,
  }).strict();

  const VariantSchema = z.object({
    productId: sku,
    productUrl: suningUrl.nullable(),
    label: nonemptyText,
    selectedOptions,
    price: PriceSchema,
    availability: z.object({
      status: z.enum(['in_stock', 'out_of_stock', 'not_sold_in_region', 'discontinued', 'unknown']),
      displayText: nullableText,
      quantity: z.null(),
    }).strict(),
    region: nullableText,
    collectedAt: iso,
    source: z.enum(['selected_page', 'visited_option', 'option_restriction']),
  }).strict();

  const VariantsDataSchema = z.object({
    schemaVersion: z.literal(1),
    kind: z.literal('product_variants'),
    platform: z.literal('suning'),
    productId: sku,
    productUrl: suningUrl,
    collectedAt: iso,
    title: nonemptyText,
    region: nullableText,
    variants: z.array(VariantSchema).min(1).max(30),
    coverage: z.object({
      discovered: z.number().int().nonnegative(),
      returned: z.number().int().nonnegative(),
      visited: z.number().int().nonnegative(),
      truncated: z.boolean(),
      scope: z.literal('initial_page_options'),
    }).strict(),
    missingFields: z.array(nonemptyText),
    warnings: z.array(z.string()),
    fieldSources: z.record(z.string(), nonemptyText),
  }).strict().superRefine((data, ctx) => {
    const target = validateIdentity(ctx, data);
    const targetShop = target && new URL(target.url).pathname.split('/')[1];
    const first = data.variants[0];
    if (!first || first.source !== 'selected_page' || first.productId !== data.productId) {
      ctx.addIssue({ code: 'custom', path: ['variants', 0], message: '首条规格必须为原目标商品的实际选中页面' });
    }
    const ids = new Set();
    for (const [index, variant] of data.variants.entries()) {
      const path = ['variants', index];
      if (ids.has(variant.productId)) ctx.addIssue({ code: 'custom', path: [...path, 'productId'], message: '逐规格结果不能重复同一个商品编号' });
      ids.add(variant.productId);
      if (variant.region !== null && variant.region !== data.region) ctx.addIssue({ code: 'custom', path: [...path, 'region'], message: '逐规格结果已读取的配送地区必须保持一致' });
      if (variant.source === 'option_restriction') {
        if (variant.productUrl !== null) ctx.addIssue({ code: 'custom', path: [...path, 'productUrl'], message: '未访问的受限选项不能提供推测商品链接' });
        if (variant.price.kind !== 'unknown' || variant.price.amount !== null || variant.price.min !== null || variant.price.max !== null) {
          ctx.addIssue({ code: 'custom', path: [...path, 'price'], message: '未访问的受限选项不能提供未确认价格' });
        }
        if (!['not_sold_in_region', 'unknown'].includes(variant.availability.status)) {
          ctx.addIssue({ code: 'custom', path: [...path, 'availability'], message: '未访问选项不能冒充已读取的有货或无货状态' });
        }
      } else if (variant.productUrl === null) {
        ctx.addIssue({ code: 'custom', path: [...path, 'productUrl'], message: '已读取规格必须提供实际确认的商品链接' });
      } else {
        const identity = validateIdentity(ctx, variant, path);
        if (identity && targetShop !== new URL(identity.url).pathname.split('/')[1]) {
          ctx.addIssue({ code: 'custom', path: [...path, 'productUrl'], message: '逐规格结果必须属于原目标店铺' });
        }
      }
      if (variant.availability.status !== 'unknown' && variant.availability.displayText === null) {
        ctx.addIssue({ code: 'custom', path: [...path, 'availability', 'displayText'], message: '明确可售状态必须保留页面原文' });
      }
      if (variant.availability.status === 'discontinued'
        && (variant.price.kind !== 'unknown' || variant.price.amount !== null || variant.price.min !== null || variant.price.max !== null)) {
        ctx.addIssue({ code: 'custom', path: [...path, 'price'], message: '下架规格未提供有效现价，价格必须保留未知' });
      }
    }
    const visited = data.variants.filter((variant) => variant.source !== 'option_restriction').length;
    if (data.coverage.returned !== data.variants.length || data.coverage.visited !== visited
      || data.coverage.returned > data.coverage.discovered || data.coverage.visited > data.coverage.discovered) {
      ctx.addIssue({ code: 'custom', path: ['coverage'], message: '逐规格覆盖数量与实际结果不一致' });
    }
    if (data.coverage.truncated !== (data.coverage.discovered > data.coverage.returned)) {
      ctx.addIssue({ code: 'custom', path: ['coverage', 'truncated'], message: '截断标记必须反映仍有初始页选项未返回' });
    }
    const requiredMissing = ['inventoryQuantity'];
    if (data.variants.some((variant) => variant.availability.status === 'unknown')) requiredMissing.push('availability');
    if (data.region === null || data.variants.some((variant) => variant.region === null)) requiredMissing.push('region');
    if (data.missingFields.length !== requiredMissing.length || requiredMissing.some((field) => !data.missingFields.includes(field))
      || new Set(data.missingFields).size !== data.missingFields.length) {
      ctx.addIssue({ code: 'custom', path: ['missingFields'], message: '缺失项必须完整且不重复地标注未知库存、可售状态和地区' });
    }
  });

  const ReviewReplySchema = z.object({ text: nonemptyText, publishedAtText: nullableText }).strict();
  const ReviewSchema = z.object({
    reviewId: sku,
    productId: z.string().regex(/^(?:0|[1-9]\d*)$/),
    text: nonemptyText,
    textComplete: z.boolean().nullable(),
    variantText: nullableText,
    publishedAtText: nullableText,
    rating: z.number().finite().nullable(),
    images: z.array(imageUrl),
    followUps: z.array(ReviewReplySchema),
    merchantReplies: z.array(ReviewReplySchema),
  }).strict();

  const ReviewsDataSchema = z.object({
    schemaVersion: z.literal(1),
    kind: z.literal('product_reviews'),
    platform: z.literal('suning'),
    productId: sku,
    productUrl: suningUrl,
    collectedAt: iso,
    scope: z.enum(['current_product', 'cluster_all']),
    summary: z.object({ countText: nullableText, totalCount: z.number().int().nonnegative().nullable() }).strict(),
    pagination: z.object({
      page: z.number().int().min(1).max(100),
      hasNextPage: z.boolean().nullable(),
      nextPage: z.number().int().min(1).max(100).nullable(),
      loadedCount: z.number().int().nonnegative(),
      returnedCount: z.number().int().nonnegative(),
      requestedLimit: z.number().int().min(1).max(20),
      omittedOnPage: z.number().int().nonnegative(),
    }).strict(),
    items: z.array(ReviewSchema).max(20),
    fieldSources: z.record(z.string(), nonemptyText),
    missingFields: z.array(nonemptyText),
    warnings: z.array(z.string()),
  }).strict().superRefine((data, ctx) => {
    validateIdentity(ctx, data);
    const seen = new Set();
    for (const [index, item] of data.items.entries()) {
      if (seen.has(item.reviewId)) ctx.addIssue({ code: 'custom', path: ['items', index, 'reviewId'], message: '同页评论编号不能重复' });
      seen.add(item.reviewId);
      if (data.scope === 'current_product' && item.productId !== data.productId) {
        ctx.addIssue({ code: 'custom', path: ['items', index, 'productId'], message: '当前商品评论不能混入其他商品编号' });
      }
    }
    const page = data.pagination;
    if (page.returnedCount !== data.items.length || page.returnedCount > page.loadedCount
      || page.returnedCount > page.requestedLimit || page.omittedOnPage !== page.loadedCount - page.returnedCount) {
      ctx.addIssue({ code: 'custom', path: ['pagination'], message: '评论分页、截断和返回数量不一致' });
    }
    const nextPage = page.hasNextPage === true && page.page < 100 ? page.page + 1 : null;
    if (page.nextPage !== nextPage) ctx.addIssue({ code: 'custom', path: ['pagination', 'nextPage'], message: '评论下一页必须符合实际分页状态和工具页码上限' });
    if ((data.items.some((item) => item.textComplete !== true) && !data.missingFields.includes('fullText'))
      || new Set(data.missingFields).size !== data.missingFields.length) {
      ctx.addIssue({ code: 'custom', path: ['missingFields'], message: '未确认完整的正文必须标注 fullText 缺失，缺失项不能重复' });
    }
  });

  return { VariantsInputSchema, VariantsDataSchema, ReviewsInputSchema, ReviewsDataSchema };
}
