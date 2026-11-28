export const platform = 'dangdang';
export const readySelector = '#product_info .name_info h1';

export async function prepare(page) {
  await page.locator(readySelector).waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForFunction(() => /\d/.test(document.querySelector('#dd-price')?.innerText || ''), null, { timeout: 15_000 });
  const detail = page.locator('#detail');
  if (await detail.count()) {
    // 图文详情由页面异步加载；只滚动读取，不选择规格或加入购物车。
    await detail.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('#detail')?.getAttribute('isloaded') === '1', null, { timeout: 15_000 })
      .catch((error) => { if (error.name !== 'TimeoutError') throw error; });
  }
}

// 在 page.evaluate 中执行；只读取商品信息，不读取配送地址、账户或登录资料。
export function readDetail() {
  const clean = (value) => value?.replace(/\s+/g, ' ').trim() || null;
  const text = (selector, root = document) => clean(root.querySelector(selector)?.innerText);
  const title = text('#product_info .name_info h1');
  if (!title) throw new Error('未找到已验证的当当商品标题，停止输出商品详情。');
  const specifications = [...document.querySelectorAll('#detail_describe .key > li')].map((item) => {
    const raw = clean(item.innerText);
    const colon = raw?.search(/[：:]/) ?? -1;
    return colon < 0 ? null : { name: clean(raw.slice(0, colon)), value: clean(raw.slice(colon + 1)) };
  }).filter((item) => item?.name && item?.value);
  const options = [...document.querySelectorAll('#product_info .choose_xilie')].map((group) => ({
    name: text('.left', group),
    values: [...group.querySelectorAll('.right a[title]')].map((option) => ({
      text: clean(option.getAttribute('title')),
      selected: option.classList.contains('chosen'),
    })).filter((option) => option.text),
  })).filter((group) => group.name && group.values.length);
  const imageUrls = (selector) => [...new Set([...document.querySelectorAll(selector)].map((img) => {
    const raw = img.currentSrc || img.getAttribute('src');
    if (!raw || /(?:blank|loading|spacer)\.(?:gif|png)/i.test(raw)) return null;
    const url = new URL(raw, location.href);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  }).filter(Boolean))];
  const detailLoaded = document.querySelector('#detail')?.getAttribute('isloaded') === '1';
  const descriptionText = detailLoaded ? text('#detail .descrip') : null;
  const descriptionImages = detailLoaded ? imageUrls('#detail .descrip img') : [];
  const warnings = [
    '参数按商家原文提取，尚未核验与标题、实物的一致性；Agent应检查冲突，不应仅凭可读取就认定可信。',
    '仅读取页面列出的规格，未逐项选择确认价格或库存。',
    '当前没有经过实测确认的评论正文选择器，不以评论数量或默认好评提示补造评论。',
  ];
  if (document.querySelector('#product_info .choose_xilie .disabled')) warnings.push('页面存在不可选规格，规格列表不表示全部选项当前有货。');
  if (!detailLoaded) warnings.push('图文详情未在等待时间内完成加载，未把初始占位内容当作商品描述。');
  if (descriptionImages.length) warnings.push('图文详情包含图片；当前只保存图片链接，未进行图片文字识别。');
  if (/鼠标/.test(title) && specifications.some((item) => item.name === '类别' && /抱枕/.test(item.value))) {
    warnings.push('页面信息存在明确冲突：标题为鼠标，但商家参数“类别”标为抱枕。相关参数不可直接用作鼠标性能依据。');
  }
  return {
    productId: location.pathname.match(/\/(\d+)\.html$/)?.[1] || null,
    title,
    priceText: text('#dd-price'),
    shopName: text('a[dd_name="店铺名称"]'),
    specifications,
    options,
    images: document.querySelector('#largePicDiv #detailPic')
      ? imageUrls('#largePicDiv #detailPic') : imageUrls('#largePicDiv img.largePic'),
    descriptionText,
    descriptionImages,
    reviewSummary: { countText: text('#comment_tab'), tags: [] },
    reviews: [],
    fieldSources: {
      title: '#product_info .name_info h1',
      priceText: '#dd-price（当当价，不读取推荐商品、手机专享或会员弹窗价格）',
      shopName: 'a[dd_name="店铺名称"]',
      specifications: '#detail_describe .key > li（首个中文或英文冒号拆分，保留商家原文）',
      options: '#product_info .choose_xilie .left / .right a[title] / a.chosen',
      images: '#largePicDiv #detailPic（优先主商品大图），否则 #largePicDiv img.largePic',
      descriptionText: '#detail[isloaded="1"] .descrip',
      descriptionImages: '#detail[isloaded="1"] .descrip img',
      reviewSummary: '#comment_tab',
      reviews: '本轮样本只显示默认好评提示；未取得可验证的评论正文',
    },
    warnings,
  };
}
