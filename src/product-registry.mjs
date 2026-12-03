import { resolveProductUrl } from './sources.mjs';

export class InvalidReference extends Error {
  constructor(message, { code = 'unknown_reference', ref = null, candidates = [] } = {}) {
    super(message);
    this.name = 'InvalidReference';
    this.code = code;
    this.ref = ref;
    this.candidates = candidates;
  }
}

function cardPrice(card) {
  if (card.price == null) return { kind: 'unknown', amount: null, min: null, max: null, currency: 'CNY', displayText: card.priceText ?? null };
  return { kind: 'exact', amount: card.price, min: null, max: null, currency: 'CNY',
    displayText: card.priceText || `¥${card.price}` };
}

function priceOf(price) {
  return {
    kind: price?.kind ?? 'unknown',
    amount: price?.amount ?? null,
    min: price?.min ?? null,
    max: price?.max ?? null,
    currency: price?.currency ?? 'CNY',
    displayText: price?.displayText ?? null,
  };
}

/**
 * 工具会话内的商品引用表：卡片与详情都按规范化链接登记。
 * 同一商品编号的不同店铺报价分别保留，按编号引用无法唯一确定时要求完整链接。
 */
export class ProductRegistry {
  constructor({ limit = 500 } = {}) {
    if (!Number.isInteger(limit) || limit < 1) throw new TypeError('商品引用表上限必须为正整数。');
    this.limit = limit;
    this.records = new Map();
    this.bySku = new Map();
  }

  get size() { return this.records.size; }

  remember(record) {
    const existing = this.records.get(record.productId);
    if (existing?.evidence === 'detail' && record.evidence !== 'detail') return existing;
    if (existing) this.records.delete(record.productId);
    this.records.set(record.productId, record);
    const urls = this.bySku.get(record.sku) ?? [];
    if (!urls.includes(record.productId)) urls.push(record.productId);
    this.bySku.set(record.sku, urls);
    while (this.records.size > this.limit) {
      const [oldestUrl] = this.records.keys();
      const oldest = this.records.get(oldestUrl);
      this.records.delete(oldestUrl);
      const remaining = this.bySku.get(oldest.sku).filter(url => url !== oldestUrl);
      if (remaining.length) this.bySku.set(oldest.sku, remaining);
      else this.bySku.delete(oldest.sku);
    }
    return record;
  }

  addCard(card) {
    const target = resolveProductUrl(card.productUrl);
    if (target.platform !== 'suning') return null;
    return this.remember({
      productId: target.url, sku: target.productId, platform: 'suning', title: card.title,
      price: cardPrice(card), priceText: card.priceText ?? null,
      imageUrl: card.imageUrl ?? null, productUrl: target.url,
      shopName: card.shopName ?? null, commentText: card.commentText ?? null,
      collectedAt: card.collectedAt ?? null, evidence: 'card', specifications: [],
    });
  }

  addDetail(detail) {
    const target = resolveProductUrl(detail.productUrl);
    return this.remember({
      productId: target.url, sku: target.productId, platform: detail.platform ?? 'suning', title: detail.title,
      price: priceOf(detail.price), priceText: detail.price?.displayText ?? null,
      imageUrl: detail.images?.[0] ?? null, productUrl: target.url,
      shopName: detail.shopName ?? null, commentText: detail.reviews?.countText ?? null,
      collectedAt: detail.collectedAt ?? null, evidence: 'detail', specifications: detail.specifications ?? [],
    });
  }

  /** 接受完整商品链接，或唯一的商品编号；编号对应多店报价时明确拒绝。 */
  resolve(ref) {
    const value = typeof ref === 'string' ? ref.trim() : '';
    if (!value) throw new InvalidReference('商品引用不能为空。', { ref });
    let target = null;
    try { target = resolveProductUrl(value); } catch { target = null; }
    if (target) {
      const record = this.records.get(target.url);
      if (!record) throw new InvalidReference(`本次工具会话没有取得商品 ${value} 的数据。`, { ref: value });
      return record;
    }
    if (/^\d+$/.test(value)) {
      const urls = [...(this.bySku.get(value) ?? [])];
      if (urls.length === 1) return this.records.get(urls[0]);
      if (urls.length > 1) {
        throw new InvalidReference(`商品编号 ${value} 对应 ${urls.length} 家店铺报价，请改用完整商品链接区分。`,
          { code: 'ambiguous_reference', ref: value, candidates: urls });
      }
    }
    throw new InvalidReference(`本次工具会话没有取得商品 ${value} 的数据。`, { ref: value });
  }
}
