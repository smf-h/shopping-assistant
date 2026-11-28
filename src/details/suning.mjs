export const platform = 'suning';
export const readySelector = '#itemDisplayName';

export async function prepare(page) {
  await page.locator(readySelector).waitFor({ state: 'visible', timeout: 15_000 });
  if (await page.locator('#productParTitle').count()) {
    await page.locator('#productParTitle').click({ timeout: 10_000 });
    await page.locator('#itemParameter td.val').first().waitFor({ state: 'visible', timeout: 10_000 });
  }
  // 标价独立异步加载；只等主商品价格，不取推荐商品/会员弹窗的价格。
  await page.locator('#mainPrice .mainprice').first().waitFor({ state: 'visible', timeout: 20_000 })
    .catch((error) => { if (error.name !== 'TimeoutError') throw error; });
}

export function readDetail() {
  const clean = (value) => value?.replace(/\s+/g, ' ').trim() || null;
  const text = (selector, root = document) => clean(root.querySelector(selector)?.textContent);
  const images = (selector) => [...new Set([...document.querySelectorAll(selector)].map((img) => {
    const raw = img.getAttribute('src-large') || img.getAttribute('src2') || img.currentSrc || img.getAttribute('src');
    if (!raw || /blank|loading|spacer/.test(raw)) return null;
    return new URL(raw, location.href).href;
  }).filter(Boolean))];
  const specifications = [...document.querySelectorAll('#itemParameter tr')].map((row) => ({
    name: text('td.name', row), value: text('td.val', row),
  })).filter((row) => row.name && row.value);
  const options = [...document.querySelectorAll('dl.proattr-radio')].map((group) => ({
    name: text('dt', group),
    values: [...group.querySelectorAll('li')].map((item) => ({
      text: clean(item.getAttribute('title') || item.textContent),
      selected: item.classList.contains('selected'),
    })).filter((item) => item.text),
  })).filter((group) => group.name && group.values.length);
  const descriptionText = text('#productDetail');
  const descriptionImages = images('#productDetail img');
  return {
    productId: location.pathname.match(/\/(\d+)\.html$/)?.[1] || null,
    title: text('#itemDisplayName .line') || text('#itemDisplayName'),
    priceText: text('#mainPrice .mainprice'),
    shopName: text('.header-shop-name'),
    specifications,
    options,
    images: images('#imageThumb img, #imgZoom img'),
    descriptionText,
    descriptionImages,
    reviewSummary: { countText: text('#productCommTitle'), tags: [] },
    reviews: [],
    fieldSources: {
      title: '#itemDisplayName .line', priceText: '#mainPrice .mainprice',
      shopName: '.header-shop-name', specifications: '#itemParameter tr td.name / td.val（包装及参数标签）',
      options: 'dl.proattr-radio dt / li[title] / li.selected',
      images: '#imageThumb img[src-large], #imgZoom img',
      descriptionText: '#productDetail', descriptionImages: '#productDetail img[src2]',
      reviewSummary: '#productCommTitle',
      reviews: '当前适配器未接入评论正文，只读评价数量，不补造评论',
    },
    warnings: [
      '仅读取页面列出的规格，未逐项选择验证价格、库存及地区销售条件。',
      '本次未取得评论正文，评价数量不能代替用户评价内容。',
      ...(descriptionImages.length && !descriptionText ? ['详情主要为图片；只保存图片链接，未进行图片文字识别。'] : []),
    ],
  };
}
