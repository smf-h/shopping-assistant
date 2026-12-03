import { z } from 'zod';
import { InvalidReference } from './product-registry.mjs';

const text = z.string().trim();
const nullableText = z.string().nullable();
const httpsUrl = z.string().url().refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password;
}, '需要不含账号凭据的 HTTPS 链接');
const price = z.object({
  kind: z.enum(['exact', 'starting_at', 'range', 'unknown']),
  amount: z.number().positive().nullable(),
  min: z.number().positive().nullable(),
  max: z.number().positive().nullable(),
  displayText: nullableText,
  currency: z.literal('CNY'),
}).strict();

export const PresentedProductSchema = z.object({
  productId: z.string().min(1), sku: z.string().regex(/^\d+$/), platform: z.string().min(1),
  title: z.string().min(1), price, priceText: nullableText, imageUrl: nullableText,
  productUrl: httpsUrl, shopName: nullableText, commentText: nullableText,
  evidence: z.enum(['card', 'detail']), reason: z.string(),
}).strict();

export const PresentProductsInputSchema = z.object({
  title: text.min(1).max(80).optional(),
  layout: z.enum(['cards', 'list']).default('cards'),
  picks: z.array(z.object({
    productId: text.min(1).max(160),
    reason: text.max(200).default(''),
  }).strict()).min(1).max(12),
}).strict();

export const PresentProductsOutputSchema = z.object({
  status: z.enum(['ok', 'rejected']),
  title: nullableText,
  layout: z.enum(['cards', 'list']),
  products: z.array(PresentedProductSchema),
  rejectedRefs: z.array(z.string()),
  message: nullableText,
}).strict();

export const PresentComparisonInputSchema = z.object({
  title: text.min(1).max(80).optional(),
  entries: z.array(z.object({
    productId: text.min(1).max(160),
    pros: z.array(text.min(1).max(160)).max(4).default([]),
    cons: z.array(text.min(1).max(160)).max(4).default([]),
    bestFor: text.max(160).default(''),
  }).strict()).min(2).max(4),
  dimensions: z.array(text.min(1).max(28)).min(1).max(6),
}).strict();

export const PresentComparisonOutputSchema = z.object({
  status: z.enum(['ok', 'rejected']),
  title: nullableText,
  dimensions: z.array(z.object({ label: z.string().min(1), values: z.array(nullableText) }).strict()),
  entries: z.array(PresentedProductSchema.extend({
    pros: z.array(z.string()), cons: z.array(z.string()), bestFor: z.string(),
  }).strict()),
  rejectedRefs: z.array(z.string()),
  message: nullableText,
}).strict();

function shape(record, reason = '') {
  return {
    productId: record.productId, sku: record.sku, platform: record.platform, title: record.title,
    price: record.price, priceText: record.priceText ?? record.price?.displayText ?? null,
    imageUrl: record.imageUrl ?? null, productUrl: record.productUrl,
    shopName: record.shopName ?? null, commentText: record.commentText ?? null,
    evidence: record.evidence, reason,
  };
}

function resolveEntries(registry, entries) {
  const resolved = [];
  const rejected = [];
  const seen = new Set();
  for (const entry of entries) {
    try {
      const record = registry.resolve(entry.productId);
      if (seen.has(record.productId)) {
        if (!rejected.includes(entry.productId)) rejected.push(entry.productId);
        continue;
      }
      seen.add(record.productId);
      resolved.push({ entry, record });
    } catch (error) {
      if (!(error instanceof InvalidReference)) throw error;
      if (!rejected.includes(entry.productId)) rejected.push(entry.productId);
    }
  }
  return { resolved, rejected };
}

function rejectedMessage(refs) {
  return `拒绝展示：以下商品引用不在本次工具会话已取得的商品中，或重复引用：${refs.join('、')}。请先调用 search_products/get_product_detail 并逐字使用返回的商品链接或唯一商品编号。`;
}

function dimensionValue(record, label) {
  const specifications = record.specifications ?? [];
  const exact = specifications.find(fact => fact.name === label);
  if (exact) return exact.value;
  const partial = specifications.find(fact => fact.name.includes(label) || label.includes(fact.name));
  return partial ? partial.value : null;
}

/** 卡片由服务端按引用回填，模型只给商品引用和一句理由。 */
export function presentProducts(registry, input) {
  const options = PresentProductsInputSchema.parse(input);
  const { resolved, rejected } = resolveEntries(registry, options.picks);
  if (rejected.length) {
    return PresentProductsOutputSchema.parse({ status: 'rejected', title: options.title ?? null,
      layout: options.layout, products: [], rejectedRefs: rejected, message: rejectedMessage(rejected) });
  }
  return PresentProductsOutputSchema.parse({
    status: 'ok', title: options.title ?? null, layout: options.layout,
    products: resolved.map(({ entry, record }) => shape(record, entry.reason)),
    rejectedRefs: [], message: null,
  });
}

/** 2–4 个入围款的对比视图；维度值按实际商品字段回填，缺资料保留 null。 */
export function presentComparison(registry, input) {
  const options = PresentComparisonInputSchema.parse(input);
  const { resolved, rejected } = resolveEntries(registry, options.entries);
  if (rejected.length) {
    return PresentComparisonOutputSchema.parse({ status: 'rejected', title: options.title ?? null,
      dimensions: [], entries: [], rejectedRefs: rejected, message: rejectedMessage(rejected) });
  }
  return PresentComparisonOutputSchema.parse({
    status: 'ok', title: options.title ?? null,
    dimensions: options.dimensions.map(label => ({
      label, values: resolved.map(({ record }) => dimensionValue(record, label)),
    })),
    entries: resolved.map(({ entry, record }) => ({
      ...shape(record), pros: entry.pros, cons: entry.cons, bestFor: entry.bestFor,
    })),
    rejectedRefs: [], message: null,
  });
}
