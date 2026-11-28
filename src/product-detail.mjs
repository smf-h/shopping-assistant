function text(value, field) {
  if (value == null) return null;
  if (typeof value !== 'string') throw new TypeError(`${field} 必须是字符串或空值`);
  return value.trim() || null;
}

function array(value, field) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new TypeError(`${field} 必须是数组`);
  return value;
}

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${field} 必须是对象`);
  return value;
}

function strings(value, field) {
  return [...new Set(array(value, field).map((item) => text(item, field)).filter(Boolean))];
}

function imageUrls(value, productUrl, field) {
  const urls = strings(value, field).flatMap((item) => {
    let url;
    try {
      url = new URL(item, productUrl);
    } catch (error) {
      if (error instanceof TypeError) return [];
      throw error;
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return [];
    return [url.href];
  });
  return [...new Set(urls)];
}

function normalizePrice(priceText) {
  const displayText = text(priceText, 'priceText') ? priceText : null;
  const result = { displayText, amount: null, currency: 'CNY', kind: 'unknown', min: null, max: null };
  if (!displayText) return result;
  // 价格是完整表达式才解析。原价/券后价/分期等混杂文本保留原文，避免挑错数字。
  const number = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d{1,2})?';
  const money = `[¥￥]?\\s*(${number})\\s*(?:元)?`;
  const value = (token) => Number(token.replaceAll(',', ''));
  const valid = (amount) => Number.isFinite(amount) && amount > 0;
  const source = displayText.trim();
  let match = source.match(new RegExp(`^${money}\\s*起$`));
  if (match && valid(value(match[1]))) return { ...result, kind: 'starting_at', min: value(match[1]) };
  match = source.match(new RegExp(`^${money}\\s*[-~～至–—]\\s*${money}$`));
  if (match) {
    const min = value(match[1]);
    const max = value(match[2]);
    if (valid(min) && valid(max) && min <= max) return { ...result, kind: 'range', min, max };
    return result;
  }
  match = source.match(new RegExp(`^${money}$`));
  if (match && valid(value(match[1]))) return { ...result, kind: 'exact', amount: value(match[1]) };
  return result;
}

/** 将平台适配器读取的公开商品字段统一为详情记录；不从标题推测参数。 */
export function normalizeDetail(raw, { platform, productUrl, collectedAt }) {
  object(raw, 'raw');
  const title = text(raw.title, 'title');
  if (!title) throw new Error('商品详情缺少标题，不能生成有效商品记录');
  const sourceUrl = new URL(productUrl);
  if (!['http:', 'https:'].includes(sourceUrl.protocol) || sourceUrl.username || sourceUrl.password) {
    throw new Error('productUrl 必须是无账户凭据的 HTTP(S) 商品链接');
  }
  const specifications = array(raw.specifications, 'specifications').flatMap((item) => {
    object(item, 'specifications 条目');
    const name = text(item.name, 'specifications.name');
    const value = text(item.value, 'specifications.value');
    return name && value ? [{ name, value }] : [];
  });
  const options = array(raw.options, 'options').flatMap((item) => {
    object(item, 'options 条目');
    const name = text(item.name, 'options.name');
    const values = array(item.values, 'options.values').flatMap((option) => {
      object(option, 'options.values 条目');
      const label = text(option.text, 'options.values.text');
      if (option.selected != null && typeof option.selected !== 'boolean') {
        throw new TypeError('options.values.selected 必须是布尔值或空值');
      }
      return label ? [{ text: label, selected: option.selected ?? null }] : [];
    });
    return name && values.length ? [{ name, values }] : [];
  });
  const summary = raw.reviewSummary == null ? {} : object(raw.reviewSummary, 'reviewSummary');
  const reviews = {
    countText: text(summary.countText, 'reviewSummary.countText'),
    tags: strings(summary.tags, 'reviewSummary.tags'),
    items: array(raw.reviews, 'reviews').flatMap((item) => {
      object(item, 'reviews 条目');
      const reviewText = text(item.text, 'reviews.text');
      return reviewText ? [{ text: reviewText, variantText: text(item.variantText, 'reviews.variantText') }] : [];
    }),
  };
  const fieldSources = {};
  for (const [field, source] of Object.entries(raw.fieldSources == null ? {} : object(raw.fieldSources, 'fieldSources'))) {
    const sourceText = text(source, `fieldSources.${field}`);
    if (sourceText) Object.defineProperty(fieldSources, field, { value: sourceText, enumerable: true });
  }
  const detail = {
    schemaVersion: 2,
    kind: 'product_detail',
    platform: text(platform, 'platform'),
    productId: text(raw.productId, 'productId'),
    title,
    productUrl: sourceUrl.href,
    collectedAt: text(collectedAt, 'collectedAt'),
    price: normalizePrice(raw.priceText),
    shopName: text(raw.shopName, 'shopName'),
    specifications,
    options,
    images: imageUrls(raw.images, sourceUrl, 'images'),
    description: {
      text: text(raw.descriptionText, 'descriptionText'),
      images: imageUrls(raw.descriptionImages, sourceUrl, 'descriptionImages'),
    },
    reviews,
    fieldSources,
    missingFields: [],
    warnings: strings(raw.warnings, 'warnings'),
  };
  const missing = {
    productId: !detail.productId,
    price: detail.price.kind === 'unknown',
    shopName: !detail.shopName,
    specifications: !detail.specifications.length,
    options: !detail.options.length,
    images: !detail.images.length,
    description: !detail.description.text && !detail.description.images.length,
    reviewSummary: !detail.reviews.countText && !detail.reviews.tags.length,
    reviews: !detail.reviews.items.length,
  };
  detail.missingFields = Object.keys(missing).filter((field) => missing[field]);
  return detail;
}
