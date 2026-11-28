export const platform = 'apple';
export const readySelector = 'main .section-techspecs .section-capacity .techspecs-rowheader';

export async function prepare(page) {
  // 当前只实测了 Vision Pro 技术规格模板；页面为公开只读资料，无需登录或购买操作。
  await page.locator(readySelector).waitFor({ state: 'visible', timeout: 15_000 });
}

// 在 page.evaluate 中执行。范围仅为技术规格正文和该产品的官方脚注。
export function readDetail() {
  if (location.hostname !== 'www.apple.com.cn' || location.pathname !== '/apple-vision-pro/specs/') {
    throw new Error('Apple 适配器当前仅支持已验证的 /apple-vision-pro/specs/ 技术规格页。');
  }
  const clean = (value) => value?.replace(/\s+/g, ' ').trim() || null;
  const root = document.querySelector('main .section-techspecs');
  const title = clean(root?.querySelector('h1')?.textContent);
  if (!root || !title) throw new Error('未找到已验证的 Apple 官方技术规格正文，停止输出。');
  const withoutFootnoteMarkers = (element) => {
    if (!element) return null;
    const clone = element.cloneNode(true);
    clone.querySelectorAll('sup.footnote, script, style, noscript').forEach((node) => node.remove());
    // 克隆节点的 textContent 不含渲染换行；显式保留段落/列表/强调标题边界。
    clone.querySelectorAll('p, li, div, br, strong').forEach((node) => node.after(document.createTextNode(' ')));
    return clean(clone.textContent);
  };
  const specifications = [...root.querySelectorAll('.techspecs-row')].map((row) => ({
    name: withoutFootnoteMarkers(row.querySelector(':scope > .techspecs-rowheader')),
    value: withoutFootnoteMarkers(row.querySelector(':scope > .techspecs-column')),
  })).filter((row) => row.name && row.value);
  if (specifications.length === 0) throw new Error('Apple 技术规格分组为空，页面需要重新适配。');
  const imageUrls = (selector) => [...new Set([...document.querySelectorAll(selector)].map((img) => {
    const raw = img.getAttribute('src') || img.currentSrc;
    if (!raw || raw.startsWith('data:')) return null;
    const url = new URL(raw, location.href);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  }).filter(Boolean))];
  const footnotes = clean(document.querySelector('.ac-gf-sosumi')?.innerText);
  return {
    productId: location.pathname.split('/').filter(Boolean)[0] || null,
    title,
    priceText: null,
    shopName: null,
    specifications,
    options: [],
    images: imageUrls('main .section-techspecs #specs-hero-1 img'),
    descriptionText: [clean(root.innerText), footnotes ? `官方脚注与测试条件：${footnotes}` : null].filter(Boolean).join('\n\n'),
    descriptionImages: imageUrls('main .section-techspecs picture:not(#specs-hero-1) img'),
    reviewSummary: { countText: null, tags: [] },
    reviews: [],
    fieldSources: {
      productId: '实际 URL 的产品家族路径 apple-vision-pro，非商家具体 SKU 或芯片版本编号',
      title: 'main .section-techspecs h1（官方技术规格页标题）',
      priceText: '该技术规格页不提供商家报价，保持 null',
      shopName: '该页面是制造商技术资料，不是商家店铺，保持 null',
      specifications: 'main .section-techspecs .techspecs-row > .techspecs-rowheader / > .techspecs-column（移除上标引用，保留官网原文）',
      options: '官网列出的容量属于机型规格资料，不转换成可购买 SKU 或库存选项',
      images: 'main .section-techspecs #specs-hero-1 img[src]',
      descriptionText: 'main .section-techspecs 正文 + .ac-gf-sosumi 官方脚注与测试条件',
      descriptionImages: 'main .section-techspecs picture:not(#specs-hero-1) img[src]（过滤 data 占位图片）',
      reviewSummary: '技术规格页没有用户评价汇总',
      reviews: '技术规格页没有用户评论正文',
    },
    warnings: [
      '来源是 Apple 中国官网的制造商技术规格资料，不是跨平台或商家报价；本页未提供价格、库存或用户评价。',
      '当前仅验证 Apple Vision Pro 技术规格页，不代表其他 Apple 产品页面模板均已适配。',
      'productId 是产品家族标识；官网参数可能对应与商家报价不同的芯片代际或版本，合并报价前必须核对确切型号、版本和配置。',
      '容量等项目表示官网公布的机型规格，未验证任何商家所售 SKU 的具体配置。',
      '电池续航、容量、重量等条件必须结合 descriptionText 中的官方脚注阅读，不能忽略测试条件或适用范围。',
      '只读取规格原文并保存页面图片链接，未对图片内容进行视觉识别。',
    ],
  };
}
