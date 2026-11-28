export const cardSelector = '#J_goodsList li.gl-item';
export const platform = 'jd';
export const homeUrl = 'https://www.jd.com/';
export const priceSelector = '.p-price';

export function searchUrl(query) {
  const url = new URL('https://search.jd.com/Search');
  url.searchParams.set('keyword', query);
  url.searchParams.set('enc', 'utf-8');
  return url.href;
}

// 此函数在浏览器页面中运行，不能引用模块内的其他变量。
export function readCards(cards) {
  return cards.map((card) => {
    const text = (selector) => card.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() || null;
    const link = card.querySelector('.p-name a');
    const img = card.querySelector('.p-img img');
    return {
      sku: card.getAttribute('data-sku'),
      title: text('.p-name em'),
      priceText: text('.p-price'),
      priceValueText: text('.p-price i'),
      shopName: text('.p-shop a'),
      commentText: text('.p-commit'),
      productUrl: link?.href || null,
      imageUrl: img?.getAttribute('src') || img?.getAttribute('data-lazy-img') || null,
    };
  });
}
