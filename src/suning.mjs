export const platform = 'suning';
export const homeUrl = 'https://www.suning.com/';
export const cardSelector = '#product-list li.item-wrap';
export const priceSelector = '.def-price';

const sortCodes = { relevance: '0', price_asc: '9', price_desc: '10' };
const comparisonFields = ['query', 'page', 'sort', 'minPrice', 'maxPrice'];

function normalizeQuery(query) {
  if (typeof query !== 'string' || !query.trim()) throw new TypeError('苏宁搜索关键词不能为空');
  return query.trim().replace(/\s+/g, ' ');
}

function normalizePrice(value, name) {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100_000_000
    || Math.abs(value * 100 - Math.round(value * 100)) > 0.000001) throw new TypeError(`${name} 必须为0至一亿元、最多两位小数的金额或空值`);
  return value;
}

/** 参数来自实际分页链接、价格控件和排序后的网页请求，并经真实导航验证。 */
export function createSearchRequest({ query, page = 1, sort = 'relevance', minPrice = null, maxPrice = null }) {
  query = normalizeQuery(query);
  if (!Number.isInteger(page) || page < 1 || page > 100) throw new RangeError('page 必须为 1 到 100 的整数');
  if (!Object.hasOwn(sortCodes, sort)) throw new RangeError('不支持的苏宁排序方式');
  minPrice = normalizePrice(minPrice, 'minPrice');
  maxPrice = normalizePrice(maxPrice, 'maxPrice');
  if (minPrice != null && maxPrice != null && minPrice > maxPrice) throw new RangeError('最低价格不能超过最高价格');
  const base = `https://search.suning.com/${encodeURIComponent(query)}/`;
  let url = base;
  if (page !== 1 || sort !== 'relevance' || minPrice != null || maxPrice != null) {
    const fields = ['iy=0', `st=${sortCodes[sort]}`];
    if (minPrice != null || maxPrice != null) fields.push('sc=0', `hf=price:${minPrice ?? -1}-${maxPrice ?? -1}`);
    fields.push('isNoResult=0', `cp=${page - 1}`);
    url += `&${fields.join('&')}`;
  }
  return { url, query, page, sort, minPrice, maxPrice };
}

/** 读取完整导航链接的条件；AJAX（异步更新）后的真实状态还必须检查 DOM。 */
export function parseSearchRequest(input) {
  let url;
  try { url = new URL(input); } catch { return null; }
  if (url.protocol !== 'https:' || url.hostname !== 'search.suning.com' || url.username || url.password || (url.port && url.port !== '443')) return null;
  const match = url.pathname.match(/^\/([^/]+)\/(.*)$/);
  if (!match || (match[2] && !match[2].startsWith('&'))) return null;
  let query;
  try { query = decodeURIComponent(match[1]); } catch { return null; }
  const params = new URLSearchParams([match[2].replace(/^&/, ''), url.search.slice(1)].filter(Boolean).join('&'));
  const supported = new Set(['iy', 'isNoResult', 'sc', 'cp', 'st', 'hf', 'cf']);
  for (const key of params.keys()) {
    if (!supported.has(key) && !/^(?:utm_[a-z0-9_]+|safp|spm|source|sourceid|from)$/i.test(key)) return null;
    if (supported.has(key) && new Set(params.getAll(key)).size > 1) return null;
  }
  if (params.has('iy') && params.get('iy') !== '0') return null;
  if (params.has('isNoResult') && params.get('isNoResult') !== '0') return null;
  if (params.has('sc') && !['0', '2'].includes(params.get('sc'))) return null;
  const sort = Object.keys(sortCodes).find((key) => sortCodes[key] === (params.get('st') || '0'));
  const cp = params.get('cp') || '0';
  if (!sort || !/^\d+$/.test(cp)) return null;
  const filters = ['hf', 'cf'].filter((key) => params.has(key)).map((key) => params.get(key));
  if (new Set(filters).size > 1) return null;
  let minPrice = null;
  let maxPrice = null;
  if (filters.length) {
    const range = filters[0].match(/^price:(-1|\d+(?:\.\d+)?)-(-1|\d+(?:\.\d+)?)$/);
    if (!range) return null;
    minPrice = range[1] === '-1' ? null : Number(range[1]);
    maxPrice = range[2] === '-1' ? null : Number(range[2]);
  }
  try { return createSearchRequest({ query, page: Number(cp) + 1, sort, minPrice, maxPrice }); }
  catch (error) { if (error instanceof TypeError || error instanceof RangeError) return null; throw error; }
}

export function searchUrl(query) {
  return createSearchRequest({ query }).url;
}

// 在 page.evaluate 中执行。只读取页面已应用的控件，不根据卡片数量推算总页数。
export function readSearchMetadata() {
  const clean = (value) => value?.replace(/\s+/g, ' ').trim() || null;
  const pageText = document.querySelector('.second-page .fl')?.innerText?.replace(/\s+/g, '') || '';
  const pair = pageText.match(/^(\d+)\/(\d+)$/);
  const current = document.querySelector('#bottom_pager a.cur[pagenum]')?.getAttribute('pagenum') || null;
  const currentPage = current && /^\d+$/.test(current) ? Number(current) : null;
  const shownPage = pair ? Number(pair[1]) : null;
  const page = currentPage != null && shownPage != null && currentPage !== shownPage ? null : currentPage ?? shownPage;
  const totalPages = pair && Number(pair[2]) > 0 ? Number(pair[2]) : null;
  const selected = document.querySelector('.sort span.cur');
  let sort = null;
  if (selected?.classList.contains('asc')) sort = 'price_asc';
  else if (selected?.classList.contains('desc')) sort = 'price_desc';
  else if (selected?.getAttribute('st') === '0') sort = 'relevance';
  const query = clean(document.querySelector('#search-path h1.goods-name')?.textContent);
  const price = document.querySelector('#search-path [fieldname="price"]');
  const range = price?.getAttribute('value')?.match(/^(-1|\d+(?:\.\d+)?)-(-1|\d+(?:\.\d+)?)$/);
  const minPrice = range && range[1] !== '-1' ? Number(range[1]) : null;
  const maxPrice = range && range[2] !== '-1' ? Number(range[2]) : null;
  // 存在无法解释的已应用价格条件时，不把它误报成“未设置筛选”。
  const applied = price && !range ? null : { query, page, sort, minPrice, maxPrice };
  return {
    page,
    totalPages,
    totalResults: null,
    hasNextPage: page != null && totalPages != null ? page < totalPages : null,
    applied,
  };
}

export async function matchesSearchRequest(page, request) {
  const expected = createSearchRequest(request);
  const location = parseSearchRequest(page.url());
  if (!location || location.query !== expected.query) return false;
  const metadata = await page.evaluate(readSearchMetadata);
  return Boolean(metadata.applied && comparisonFields.every((key) => metadata.applied[key] === expected[key]));
}

/** 当前支持参数可直接导航重放；此步骤等待并验证页面确实应用了全部条件。 */
export async function prepareSearch(page, request, { timeoutMs = 15_000 } = {}) {
  const expected = createSearchRequest(request);
  const deadline = Date.now() + timeoutMs;
  let metadata;
  do {
    const location = parseSearchRequest(page.url());
    if (!location || location.query !== expected.query) throw new Error('当前页面不是请求的苏宁关键词搜索页。');
    metadata = await page.evaluate(readSearchMetadata);
    if (metadata.applied && comparisonFields.every((key) => metadata.applied[key] === expected[key])) return metadata;
    await new Promise((resolve) => setTimeout(resolve, 150));
  } while (Date.now() < deadline);
  throw new Error(`苏宁页面未实际应用请求的页码、排序或价格条件：${JSON.stringify({ expected, observed: metadata?.applied })}`);
}

// 以下选择器来自实际打开的搜索页 DOM（页面结构），并通过浏览器采集验证。
export function readCards(cards) {
  return cards.map((card) => {
    const text = (selector) => card.querySelector(selector)?.innerText?.replace(/\s+/g, ' ').trim() || null;
    const link = card.querySelector('.title-selling-point a');
    const image = card.querySelector('.img-block img');
    const productUrl = link?.href || null;
    const priceText = text('.def-price');
    return {
      sku: productUrl?.match(/\/(\d+)\.html/)?.[1] || null,
      title: link?.innerText?.replace(/\s+/g, ' ').trim() || null,
      priceText,
      priceValueText: priceText?.replace(/^[¥￥]\s*/, '') || null,
      shopName: text('.store-stock'),
      commentText: text('.info-evaluate'),
      productUrl,
      imageUrl: image?.getAttribute('src') || image?.getAttribute('src2') || null,
    };
  });
}
