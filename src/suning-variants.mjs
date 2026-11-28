import { resolveProductUrl } from './sources.mjs';
import { normalizeDetail } from './product-detail.mjs';

export const readySelector = '#itemDisplayName';

// 只读当前页面真实节点；不读取账号、内部库存接口或隐藏的数值库存字段。
export function readVariantState() {
  const clean = (value) => value?.replace(/\s+/g, ' ').trim() || null;
  const visible = (element) => Boolean(element?.getClientRects().length)
    && getComputedStyle(element).visibility !== 'hidden';
  const text = (selector) => {
    const element = document.querySelector(selector);
    return visible(element) ? clean(element.innerText) : null;
  };
  const groups = [...document.querySelectorAll('dl.proattr-radio')].filter(visible).flatMap((group) => {
    const name = clean(group.querySelector('dt')?.innerText);
    const values = [...group.querySelectorAll('li[sku]')].flatMap((item) => {
      const rawSku = item.getAttribute('sku');
      const label = clean(item.getAttribute('title') || item.innerText);
      if (!/^\d+$/.test(rawSku || '') || !label) return [];
      return [{ rawSku, productId: rawSku.replace(/^0+(?=\d)/, ''), label,
        selected: item.classList.contains('selected'),
        disabled: /(?:^|\s)(?:disabled|c-disabled|not-able)(?:\s|$)/.test(item.className)
          || item.getAttribute('aria-disabled') === 'true',
        restrictionText: clean(item.querySelector('a')?.getAttribute('title')) }];
    });
    return name && values.length ? [{ name, values }] : [];
  });
  const discontinuedText = /已下架/.test(text('#xjdiv') || '') ? text('#xjdiv') : null;
  return { url: location.href, title: text('#itemDisplayName .line') || text('#itemDisplayName'),
    priceText: discontinuedText ? null : text('#mainPrice .mainprice'),
    region: discontinuedText ? null : text('.address-placement'), discontinuedText,
    stockText: discontinuedText || [...new Set([text('#haveProduct'), text('#nowProduct')].filter(Boolean))].join('；') || null,
    groups,
    selectedOptions: groups.flatMap((group) => group.values.filter((item) => item.selected)
      .map((item) => ({ name: group.name, value: item.label }))),
  };
}

export function availabilityFromText(displayText) {
  const status = /已下架/.test(displayText || '') ? 'discontinued'
    : /本地区暂不销售|该地区暂不销售|不支持配送/.test(displayText || '') ? 'not_sold_in_region'
    : /无货|售罄|无库存|无现货|没有货/.test(displayText || '') ? 'out_of_stock'
      : /(?:^|[；;，,\s])(?:有货|现货)(?=$|[；;，,\s])/.test(displayText || '')
        && !/预约|预售/.test(displayText || '') ? 'in_stock' : 'unknown';
  return { status, displayText, quantity: null };
}

function identity(url) {
  const result = resolveProductUrl(url);
  if (result.platform !== 'suning') throw new Error('规格库存只支持苏宁商品详情');
  return { ...result, shopId: new URL(result.url).pathname.split('/')[1] };
}

function assertPage(state, productId, shopId) {
  const actual = identity(state.url);
  if (actual.productId !== productId || actual.shopId !== shopId) {
    throw new Error('切换规格后的商品编号或店铺与真实选项不符，停止读取');
  }
  if (!state.title) throw new Error('规格页面缺少商品标题，停止读取');
  return actual;
}

async function ready(page, signal) {
  signal?.throwIfAborted();
  // 库存与价格分别异步加载；有价格不能证明已获得当前地区库存。
  await page.waitForFunction(() => {
    const discontinued = document.querySelector('#xjdiv');
    return Boolean(discontinued?.getClientRects().length && getComputedStyle(discontinued).visibility !== 'hidden'
      && /已下架/.test(discontinued.innerText || ''))
      || [...document.querySelectorAll('#haveProduct, #nowProduct')].some((stock) =>
      Boolean(stock.getClientRects().length) && getComputedStyle(stock).visibility !== 'hidden'
      && Boolean(stock.innerText?.trim()));
  }, null, { timeout: 15_000 });
  signal?.throwIfAborted();
  await page.waitForFunction(() => {
    const discontinued = document.querySelector('#xjdiv');
    if (discontinued?.getClientRects().length && getComputedStyle(discontinued).visibility !== 'hidden'
      && /已下架/.test(discontinued.innerText || '')) return true;
    const price = document.querySelector('#mainPrice .mainprice');
    const stockText = [...document.querySelectorAll('#haveProduct, #nowProduct')]
      .filter((stock) => stock.getClientRects().length && getComputedStyle(stock).visibility !== 'hidden')
      .map((stock) => stock.innerText || '').join('；');
    return Boolean(price?.getClientRects().length && /\d|暂无报价|无报价|登录/.test(price.innerText || ''))
      || /无货|售罄|暂不销售|不支持配送/.test(stockText);
  }, null, { timeout: 15_000 });
  signal?.throwIfAborted();
}

function price(state, url) {
  return normalizeDetail({ title: state.title, priceText: state.priceText }, {
    platform: 'suning', productUrl: url, collectedAt: new Date().toISOString(),
  }).price;
}

function checkedVariant(state, candidate, shopId, source) {
  const actual = assertPage(state, candidate.productId, shopId);
  if (state.groups.length && !state.groups.some((group) => group.values.some((item) => item.selected && item.productId === candidate.productId))) {
    throw new Error('规格页面的已选项与当前SKU不一致，停止读取');
  }
  return { productId: actual.productId, productUrl: actual.url, label: candidate.label,
    selectedOptions: state.selectedOptions, price: price(state, actual.url),
    availability: availabilityFromText(state.stockText), region: state.region,
    collectedAt: new Date().toISOString(), source };
}

function initialQueue(state, target) {
  const values = state.groups.flatMap((group) => group.values.map((item) => ({ ...item, name: group.name })));
  const original = values.find((item) => item.productId === target.productId);
  const queue = [{ ...(original || { label: state.title, name: null, rawSku: null }),
    productId: target.productId, disabled: false }];
  const seen = new Set([target.productId]);
  for (const item of values) {
    if (seen.has(item.productId)) continue;
    seen.add(item.productId);
    queue.push(item);
  }
  return queue;
}

/** 只遍历初始页列出的SKU选项；由工具层注入取消、人工恢复和页面状态检查。 */
export async function collect(page, options, { signal, progress = {}, checkpoint = async () => {} } = {}) {
  const target = identity(options.url);
  const limit = options.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw new Error('规格返回上限必须为1到30的整数');
  const check = async () => { signal?.throwIfAborted(); await checkpoint(); signal?.throwIfAborted(); };
  let collection = progress.variantCollection;
  if (!collection) {
    await check();
    await ready(page, signal);
    await check();
    const state = await page.evaluate(readVariantState);
    assertPage(state, target.productId, target.shopId);
    collection = { targetUrl: target.url, title: state.title, region: state.region,
      startedAt: new Date().toISOString(), queue: initialQueue(state, target),
      variants: [], index: 0, groupCount: state.groups.length };
    collection.variants.push(checkedVariant(state, collection.queue[0], target.shopId, 'selected_page'));
    collection.index = 1;
    progress.variantCollection = collection;
  }
  if (collection.targetUrl !== target.url) throw new Error('规格恢复进度与本次商品不符');

  async function restoreOriginal() {
    await check();
    progress.expectedProductId = target.productId;
    progress.expectedShopId = target.shopId;
    progress.expectedUrl = target.url;
    await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await check();
    await ready(page, signal);
    await check();
    const restored = await page.evaluate(readVariantState);
    assertPage(restored, target.productId, target.shopId);
    if (restored.region !== null && restored.region !== collection.region) throw new Error('配送地区在规格采集期间改变，请按当前地区重新发起任务');
  }

  while (collection.index < Math.min(collection.queue.length, limit)) {
    await check();
    const candidate = collection.queue[collection.index];
    if (candidate.disabled) {
      collection.variants.push({ productId: candidate.productId, productUrl: null, label: candidate.label,
        selectedOptions: [{ name: candidate.name, value: candidate.label }],
        price: { displayText: null, amount: null, currency: 'CNY', kind: 'unknown', min: null, max: null },
        availability: availabilityFromText(candidate.restrictionText), region: collection.region,
        collectedAt: new Date().toISOString(), source: 'option_restriction' });
      collection.index += 1;
      continue;
    }
    let current = identity(page.url());
    if (current.productId !== candidate.productId || current.shopId !== target.shopId) {
      // 优先使用仍可见的同一真实SKU节点；若该关联页不再列出它，则回初始页。
      let locator = page.locator(`dl.proattr-radio li[sku="${candidate.rawSku}"] a`).filter({ visible: true });
      if (!await locator.count()) {
        await restoreOriginal();
        locator = page.locator(`dl.proattr-radio li[sku="${candidate.rawSku}"] a`).filter({ visible: true });
      }
      if (!await locator.count()) throw new Error('初始页的规格节点已改变，停止采集以避免误选');
      await check();
      progress.expectedProductId = candidate.productId;
      progress.expectedShopId = target.shopId;
      await locator.first().click({ timeout: 10_000 });
      await page.waitForURL((url) => url.hostname !== 'product.suning.com'
        || url.pathname.endsWith(`/${candidate.productId}.html`), { timeout: 15_000 });
      await check();
      current = identity(page.url());
      if (current.productId !== candidate.productId || current.shopId !== target.shopId) {
        throw new Error('规格点击没有到达对应SKU及同一店铺');
      }
      progress.expectedUrl = current.url;
    }
    await ready(page, signal);
    await check();
    const state = await page.evaluate(readVariantState);
    if (state.region !== null && state.region !== collection.region) throw new Error('配送地区在规格采集期间改变，请按当前地区重新发起任务');
    collection.variants.push(checkedVariant(state, candidate, target.shopId, 'visited_option'));
    collection.index += 1;
  }
  if (identity(page.url()).url !== target.url) await restoreOriginal();
  await check();
  const variants = collection.variants;
  return { schemaVersion: 1, kind: 'product_variants', platform: 'suning', productId: target.productId,
    productUrl: target.url, collectedAt: collection.startedAt, title: collection.title, region: collection.region,
    variants,
    coverage: { discovered: collection.queue.length, returned: variants.length,
      visited: variants.filter((item) => item.source !== 'option_restriction').length,
      truncated: variants.length < collection.queue.length, scope: 'initial_page_options' },
    missingFields: ['inventoryQuantity', ...(variants.some((item) => item.availability.status === 'unknown') ? ['availability'] : []),
      ...(variants.some((item) => !item.region) ? ['region'] : [])],
    warnings: [
      '库存状态仅对应网页当前配送地区和各条采集时间；有货不代表具体剩余件数。',
      '只读取初始商品页已列出的SKU选项，不递归扩展关联商品，不穷尽多维规格组合。',
      '禁用规格仅保留页面明确的销售限制；未访问时价格未知、商品链接为null。',
      ...(variants.some((item) => item.availability.status === 'discontinued')
        ? ['以下SKU已下架，未显示可用价格、配送地区或地区库存：'
          + variants.filter((item) => item.availability.status === 'discontinued').map((item) => item.productId).join('、') + '。'] : []),
      ...(variants.length < collection.queue.length ? ['达到本次limit，仍有初始页规格未读取。'] : []),
      ...(collection.groupCount > 1 ? ['当前页含多个规格组，本结果按真实SKU节点去重，不代表所有笛卡尔组合。'] : []),
    ],
    fieldSources: { options: '可见dl.proattr-radio li[sku][title]及li.selected；禁用项a[title]',
      price: '#mainPrice .mainprice（实际切换后的SKU页面）', availability: '可见#haveProduct / #nowProduct / #xjdiv下架原文；禁用项a[title]明确限制',
      region: '.address-placement', quantity: '页面未提供可靠库存数量；buyNum[max]不作为库存' } };
}
