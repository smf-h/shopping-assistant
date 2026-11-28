export function normalizeCards(cards, { sourceUrl, collectedAt, limit, platform }) {
  const hosts = { jd: 'item.jd.com', suning: 'product.suning.com' };
  if (!hosts[platform]) throw new Error(`不支持的平台：${platform}`);
  const seen = new Set();
  return cards.flatMap((card) => {
    if (!card.sku || !card.title || !card.productUrl) return [];
    const url = new URL(card.productUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.hostname !== hosts[platform]) return [];
    // 同一个商品在不同店铺有不同报价，应保留各自的真实商品链接。
    const key = `${url.origin}${url.pathname}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const rawPrice = card.priceValueText?.trim();
    // 只使用价格节点中独立、明确的数值。区间价/登录可见/优惠说明保留原文。
    const price = rawPrice && /^\d+(?:\.\d{1,2})?$/.test(rawPrice) ? Number(rawPrice) : null;
    const image = card.imageUrl ? new URL(card.imageUrl, sourceUrl) : null;
    return [{
      platform,
      sku: card.sku,
      title: card.title,
      price: price > 0 ? price : null,
      currency: 'CNY',
      priceText: card.priceText,
      priceStatus: price > 0 ? 'displayed' : 'not_available',
      shopName: card.shopName,
      commentText: card.commentText,
      productUrl: url.href,
      imageUrl: image && ['http:', 'https:'].includes(image.protocol) && !image.username && !image.password ? image.href : null,
      sourceUrl,
      collectedAt,
    }];
  }).slice(0, limit);
}

export function pageState({ url, title, text, cardCount }) {
  if (/pc-frequent-pro\.pf\.jd\.com/.test(url) || /频控页|^(?:403|405|429)(?:\s|$)|^Access Denied|^Forbidden/i.test(title)
    || /访问频繁|请求频繁|内容太火爆|当前页面异常|访问受限|异常访问|访问被拒绝|访问异常提示|系统检测到当前访问存在异常/.test(text)) return 'blocked';
  if (/passport\.(?:jd|suning|dangdang)\.com|login\.(?:taobao|dangdang)\.com|graph\.qq\.com\/oauth|\/risk_handler\/|\/verify\//i.test(url)
    || /^(?:京东验证|安全验证|人机验证|京东-欢迎登录)/.test(title)) return 'manual';
  if (cardCount > 0) return 'products';
  if (/扫码登录|京东APP扫码|短信登录|安全验证|滑动.*验证/.test(text)) return 'manual';
  if (/没有找到|暂无.*商品|抱歉.*商品/.test(text)) return 'empty';
  return 'loading';
}

// 供 Playwright 在浏览器内执行；货币符号本身只是加载占位，不能视为价格就绪。
export function priceLoaded({ selector, priceSelector, index }) {
  const text = document.querySelectorAll(selector)[index]?.querySelector(priceSelector)?.innerText?.trim() || '';
  return /\d|暂无报价|无报价|无货|售罄|暂不销售|登录.*(?:价|查看)/.test(text);
}
