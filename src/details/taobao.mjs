export const platform = 'taobao';
// 固定标题副本在滚动前可能隐藏，因此等待商品购买面板正文中的可见标题。
export const readySelector = '#tbpcDetail_SkuPanelBody [class^="mainTitle--"]';

export async function prepare(page) {
  const blocked = page.getByText('访问异常提示', { exact: true });
  if (await blocked.count()) throw new Error('淘宝/天猫商品详情提示访问异常，停止读取，不把残留商品卡片视为成功。');
  await page.locator(readySelector).waitFor({ state: 'visible', timeout: 20_000 });
  const detailTab = page.locator('[class^="tabTitleItem--"]').filter({ hasText: /^图文详情$/ }).first();
  if (await detailTab.count()) {
    // 只切换只读详情标签，不选择SKU、不加购、不下单。
    await detailTab.click();
    await page.locator('#imageTextInfo-content').waitFor({ state: 'attached', timeout: 15_000 });
  }
}

// 此函数由 page.evaluate 执行，不引用模块中的变量或读取登录凭据。
export function readDetail() {
  const clean = (value) => value?.replace(/\s+/g, ' ').trim() || null;
  const text = (selector, root = document) => clean(root.querySelector(selector)?.textContent);
  const blocked = [...document.querySelectorAll('[class^="title--"]')]
    .some((e) => e.textContent.trim() === '访问异常提示');
  if (blocked) throw new Error('淘宝/天猫详情访问异常，当前商品信息不可作为成功详情输出。');
  const panel = document.querySelector('#tbpcDetail_SkuPanelBody');
  if (!panel) throw new Error('未找到已验证的淘宝详情购买面板，页面需要重新适配。');
  const title = text('[class^="mainTitle--"]', panel);
  if (!title) throw new Error('淘宝商品标题为空，停止输出。');
  const priceText = text('[class^="highlightPrice--"]', panel);
  const options = [...document.querySelectorAll('#skuOptionsArea [class^="skuItem--"]')].map((group) => ({
    name: text('[class^="labelWrapTitle--"]', group),
    values: [...group.querySelectorAll('[class^="valueItem--"]')].map((option) => {
      const label = option.querySelector('[class^="valueItemText--"]');
      const explicitSelected = option.getAttribute('aria-selected') ?? option.getAttribute('aria-checked') ?? option.getAttribute('data-selected');
      return {
        text: clean(label?.getAttribute('title') || label?.textContent),
        // 未发现明确选中标记时保留未知，不能把“起价”解释成某个已选SKU的价格。
        selected: explicitSelected === 'true' ? true : explicitSelected === 'false' ? false : null,
      };
    }).filter((value) => value.text),
  })).filter((group) => group.name && group.values.length);
  const absoluteImage = (img) => {
    const raw = img.getAttribute('data-src') || img.currentSrc || img.getAttribute('src');
    if (!raw) return null;
    const url = new URL(raw, location.href);
    return /^https?:$/.test(url.protocol) && !/\/s\.gif(?:\?|$)/.test(url.pathname) ? url.href : null;
  };
  const imageUrls = (selector) => [...new Set([...document.querySelectorAll(selector)].map(absoluteImage).filter(Boolean))];
  const descriptionText = text('#imageTextInfo-content');
  const descriptionImages = imageUrls('#imageTextInfo-content img');
  const reviewRoot = document.querySelector('[class^="Comments--"]');
  const reviews = reviewRoot ? [...reviewRoot.querySelectorAll('[class^="Comment--"]')].map((review) => ({
    text: text('[class^="contentWrapper--"] [class^="content--"]', review),
    // 实测 meta 节点只有日期，不能当成评论所购规格；不读取用户名/头像。
    variantText: null,
  })).filter((review) => review.text) : [];
  const warnings = [
    '当前适配器未读取结构化参数表；本次已验证商品未提供可读取的参数表，不根据标题推测参数。',
    '仅返回页面实际列出的规格选项，未逐个选择SKU验证对应价格或库存。',
  ];
  if (priceText?.includes('起')) warnings.push('价格为页面起价，不能视为任意规格的确定价格。');
  if (descriptionImages.length && !descriptionText) warnings.push('商品详情主要为图片，当前只提取图片链接；图片内文字和参数尚未经过视觉识别。');
  if (reviews.length) warnings.push(`仅提取当前页面已显示的 ${reviews.length} 条评论，不代表全部评价，也不代表随机样本。`);
  return {
    productId: new URL(location.href).searchParams.get('id'),
    title,
    priceText,
    shopName: text('[class^="shopName--"]'),
    specifications: [],
    options,
    images: imageUrls('img[class^="mainPic--"], img[class^="thumbnailPic--"]'),
    descriptionText,
    descriptionImages,
    reviewSummary: {
      countText: reviewRoot ? text('[class^="tabDetailItemTitle--"]', reviewRoot) : null,
      tags: [],
    },
    reviews,
    fieldSources: {
      title: '#tbpcDetail_SkuPanelBody [class^="mainTitle--"]',
      priceText: '#tbpcDetail_SkuPanelBody [class^="highlightPrice--"]',
      shopName: '[class^="shopName--"]',
      specifications: '本次验证页面未发现结构化参数表，未提取',
      options: '#skuOptionsArea [class^="skuItem--"] / [class^="valueItemText--"]',
      images: 'img[class^="mainPic--"], img[class^="thumbnailPic--"]',
      descriptionText: '#imageTextInfo-content',
      descriptionImages: '#imageTextInfo-content img[data-src]（优先原图属性，过滤占位s.gif）',
      reviewSummary: '[class^="Comments--"] [class^="tabDetailItemTitle--"]',
      reviews: '[class^="Comments--"] [class^="Comment--"] [class^="contentWrapper--"] [class^="content--"]',
    },
    warnings,
  };
}
