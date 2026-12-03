import { readFile } from 'node:fs/promises';
import { resolveProductUrl } from './sources.mjs';

const demoFiles = new URL('../docs/examples/', import.meta.url);
const readExample = async file => JSON.parse(await readFile(new URL(file, demoFiles), 'utf8'));
const [mouse, kettle, kettleVariants] = await Promise.all([
  readExample('suning-wireless-mouse-3-products.json'),
  readExample('suning-detail-v2-kettle.json'),
  readExample('suning-variants-v1-kettle.json'),
]);
const otherKettle = kettleVariants.variants.find(item => item.productId === '11682342043');

const ACCESSORY_TERMS = ['配件', '替换', '备用', '保护套', '保护壳', '收纳包', '收纳盒', '贴膜', '滤芯',
  '底座', '壶盖', '杯盖', '盖子', '手柄', '电源线', '充电线', '数据线', '转接', '支架', '散热器', '挂绳', '防尘塞', '赠品'];

function validImage(value) {
  if (typeof value !== 'string' || !value) return null;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
}

export function productFromDetail(detail, { name, cached = false, image, illustration = false } = {}) {
  const target = resolveProductUrl(detail.productUrl);
  if (target.platform !== 'suning' || target.productId !== detail.productId) throw new Error('商品身份与苏宁详情链接不一致。');
  return {
    id: target.url, url: target.url, sku: target.productId, title: detail.title, name: name ?? shortName(detail),
    collectedAt: detail.collectedAt, price: detail.price, priceLabel: detail.price.displayText || '价格未取得',
    specifications: detail.specifications, image: image ?? validImage(detail.images?.[0]), illustration, cached,
    shopName: detail.shopName ?? null, evidence: 'detail', question: null, answer: null,
    warnings: [...new Set([...(detail.qualityIssues ?? []).map(issue => issue.message), ...(detail.warnings ?? [])])],
  };
}

/** 列表卡片只有标题、展示价与店铺；不冒充已读参数。 */
export function productFromCard(card, { cached = false } = {}) {
  const target = resolveProductUrl(card.productUrl);
  if (target.platform !== 'suning') throw new Error('搜索卡片不是苏宁商品链接。');
  const title = String(card.title ?? '');
  const price = card.price != null
    ? { displayText: card.priceText || `¥${card.price}`, amount: card.price, currency: 'CNY', kind: 'exact', min: null, max: null }
    : { displayText: card.priceText ?? null, amount: null, currency: 'CNY', kind: 'unknown', min: null, max: null };
  return {
    id: target.url, url: target.url, sku: target.productId, title,
    name: title.length <= 32 ? title : `${title.slice(0, 31)}…`,
    collectedAt: card.collectedAt, price, priceLabel: price.displayText || '价格未取得',
    specifications: [], image: validImage(card.imageUrl), illustration: false, cached,
    shopName: card.shopName ?? null, commentText: card.commentText ?? null,
    evidence: 'card', question: null, answer: null,
    warnings: card.priceStatus === 'not_available' ? ['列表页没有显示价格，需要打开详情核对。'] : [],
  };
}

function shortName(detail) {
  const find = keys => detail.specifications.find(spec => keys.includes(spec.name))?.value;
  const brand = find(['品牌']);
  const model = find(['型号', '产品型号']);
  if (brand && model && `${brand} ${model}`.length <= 36) return `${brand.replace(/\([^()]+\)$/, '')} ${model}`;
  if (detail.title.length <= 32) return detail.title;
  return `${detail.title.slice(0, 31)}…`;
}

function priceConditions(budget) {
  if (typeof budget === 'number') return { minPrice: null, maxPrice: budget };
  return { minPrice: budget?.minPrice ?? null, maxPrice: budget?.maxPrice ?? null };
}

/** fits / over / under / unknown / unlimited：精确展示价同时满足两端才算确认。 */
export function budgetState(product, budget) {
  const { minPrice, maxPrice } = priceConditions(budget);
  if (minPrice === null && maxPrice === null) return 'unlimited';
  const { kind, amount, min, max } = product.price;
  if (kind === 'exact') {
    if (maxPrice !== null && amount > maxPrice) return 'over';
    if (minPrice !== null && amount < minPrice) return 'under';
    return 'fits';
  }
  if (kind === 'unknown') return 'unknown';
  if (maxPrice !== null && min !== null && min > maxPrice) return 'over';
  if (minPrice !== null && max !== null && max < minPrice) return 'under';
  return 'unknown';
}

export function budgetRangeText(plan) {
  const { minPrice, maxPrice } = priceConditions(plan);
  if (minPrice !== null && maxPrice !== null) return `在 ${minPrice}–${maxPrice} 元预算内`;
  if (maxPrice !== null) return `在 ${maxPrice} 元预算内`;
  if (minPrice !== null) return `不低于 ${minPrice} 元`;
  return '';
}

export function explicitBudget(message) {
  const match = message.match(/预算\s*(?:还?是|仍是|仍然|保持(?:在|为)?|改(?:成|为|到)?|降(?:到|为)?|提高到|上限(?:为)?|在|控制在|不超过|最多)?\s*[：:¥￥]?\s*(\d+(?:\.\d{1,2})?)(?![\d.]|[,，]\d|\s*[-–~～至到]\s*\d)|(?<![\d.,，])(\d+(?:\.\d{1,2})?)\s*(?:元|块钱)(?:以内|以下|之内)/);
  if (!match) return null;
  const amount = Number(match[1] ?? match[2]);
  return amount > 0 && amount <= 100_000_000 ? amount : null;
}

/** 识别「80 到 100 元」这类双边价格。 */
export function explicitPriceRange(message) {
  const match = message.match(/(\d+(?:\.\d{1,2})?)\s*(?:元)?\s*(?:到|至|[-–~～])\s*(\d+(?:\.\d{1,2})?)\s*(?:元)?/);
  if (!match) return null;
  const minPrice = Number(match[1]);
  const maxPrice = Number(match[2]);
  if (!(minPrice > 0 && maxPrice >= minPrice && maxPrice <= 100_000_000)) return null;
  return { minPrice, maxPrice };
}

function queryText(plan) {
  return plan.query || plan.directions?.[0]?.query || '';
}

function queryTokens(query) {
  return String(query ?? '').trim().toLowerCase().split(/[\s,，、/|]+/).filter(Boolean);
}

function categoryMatches(title, query) {
  const text = String(title ?? '').toLowerCase();
  const tokens = queryTokens(query);
  if (!tokens.length) return true;
  return tokens.some(token => {
    if (text.includes(token)) return true;
    if (token.length < 4) return false;
    // 长关键词按相邻两字匹配，容忍「双层电热水壶」写成「电热水壶」。
    for (let i = 0; i <= token.length - 2; i += 1) if (text.includes(token.slice(i, i + 2))) return true;
    return false;
  });
}

function isAccessory(title, query) {
  const text = String(title ?? '');
  const tokens = queryTokens(query);
  return ACCESSORY_TERMS.some(term => text.includes(term) && !tokens.some(token => token.includes(term)));
}

function reviewCount(text) {
  const match = String(text ?? '').match(/(\d+(?:\.\d+)?)\s*(万|w|W)?/);
  if (!match) return 0;
  const amount = Number(match[1]) * (match[2] ? 10_000 : 1);
  return Number.isFinite(amount) ? amount : 0;
}

function priceBand(price, plan) {
  if (price == null) return 'unknown';
  const ceiling = plan.maxPrice ?? plan.minPrice ?? null;
  if (ceiling !== null && ceiling > 0) return String(Math.min(2, Math.floor((price / ceiling) * 3)));
  return String(Math.min(4, Math.floor(price / 200)));
}

function brandOf(title) {
  return String(title ?? '').match(/^[A-Za-z\u4e00-\u9fa5]{2,6}/)?.[0] ?? String(title ?? '').slice(0, 2);
}

export function needsDetailComparison(plan) {
  return Boolean(plan.requirements?.length || plan.preferences?.length);
}

/** A 确定淘汰 / B 卡片即足够 / C 待详情确认。只做能由卡片证明的排除。 */
export function classifyCards(plan, cards) {
  const query = queryText(plan);
  const allowCard = !needsDetailComparison(plan);
  const buckets = new Map();
  const result = { a: [], b: [], c: [], buckets };
  for (const card of cards) {
    const reasons = [];
    const product = productFromCard(card);
    const budget = budgetState(product, plan);
    if (isAccessory(card.title, query)) reasons.push('疑似配件或相关商品');
    if (budget === 'over') reasons.push('精确展示价超过价格上限');
    if (budget === 'under') reasons.push('精确展示价低于价格下限');
    let bucket;
    if (reasons.length) bucket = 'A';
    else if (allowCard && budget === 'fits' && card.priceStatus === 'displayed'
      && String(card.title ?? '').toLowerCase().includes(query.toLowerCase())) bucket = 'B';
    else bucket = 'C';
    buckets.set(product.url, { bucket, reasons, product });
    result[bucket.toLowerCase()].push(card);
  }
  return result;
}

function scoreCard(card, plan, gaps) {
  let score = 0;
  if (categoryMatches(card.title, queryText(plan))) score += 6;
  if (budgetState(productFromCard(card), plan) === 'fits') score += 4;
  if (card.price != null) score += 1;
  if (/(自营|旗舰)/.test(card.shopName ?? '')) score += 2;
  score += Math.min(3, Math.log10(1 + reviewCount(card.commentText)));
  for (const gap of gaps) if (gap && String(card.title).includes(gap)) score += 2;
  return score;
}

/** 规则粗排：分数 + 品牌/店铺/价格带多样性，用于 8–12 件的详情窗口。 */
export function rankCandidates(cards, plan, { limit = 10, gaps = [] } = {}) {
  const scored = cards.map(card => ({
    card, score: scoreCard(card, plan, gaps),
    band: priceBand(card.price, plan), shop: card.shopName ?? '', brand: brandOf(card.title),
  })).sort((left, right) => right.score - left.score);
  const picked = [];
  const used = { band: new Set(), shop: new Set(), brand: new Set() };
  for (const item of scored) {
    if (picked.length >= limit) break;
    if (used.band.has(item.band) && used.shop.has(item.shop) && used.brand.has(item.brand)) continue;
    picked.push(item.card);
    used.band.add(item.band);
    used.shop.add(item.shop);
    used.brand.add(item.brand);
  }
  for (const item of scored) {
    if (picked.length >= limit) break;
    if (!picked.includes(item.card)) picked.push(item.card);
  }
  return picked;
}

/** 交给模型的候选摘要：只有卡片实际拥有的字段。 */
export function summarizeCandidates(cards) {
  return cards.map(card => ({
    ref: String(card.sku), title: card.title,
    priceText: card.priceText ?? (card.price == null ? null : `¥${card.price}`),
    shopName: card.shopName ?? null, commentText: card.commentText ?? null,
  }));
}

export function questionFor(card, plan, index = 0) {
  const requirements = plan.requirements ?? [];
  const requirement = requirements[index % Math.max(1, requirements.length)];
  if (requirement) return `是否${String(requirement).replace(/^(?:必须|需要|要求)/, '')}`;
  if (plan.maxPrice != null || plan.minPrice != null) return '页面展示价是否仍在本轮价格范围内';
  return '商品参数是否与标题和列表价一致';
}

/** 校验模型粗选：ref 必须来自本次窗口、不重复，问题不能为空。 */
export function validateTriagePicks(picks, window) {
  const byRef = new Map();
  for (const card of window) {
    const sku = String(card.sku);
    byRef.set(sku, [...(byRef.get(sku) ?? []), card]);
    byRef.set(card.url, [card]);
  }
  const seen = new Set();
  const valid = [];
  for (const pick of picks ?? []) {
    const matches = byRef.get(String(pick?.ref ?? '').trim());
    const card = matches?.[0];
    const question = String(pick?.question ?? '').trim();
    if (!card || seen.has(card.url) || !question) continue;
    seen.add(card.url);
    valid.push({ url: card.url, ref: String(pick.ref), question, why: String(pick.why ?? '').trim() });
  }
  return valid;
}

/** 模型不可用或引用非法时的规则退路：高分 + 多样性，问题来自硬条件。 */
export function fallbackPicks(window, plan, count = 3) {
  return window.slice(0, count).map((card, index) => ({
    url: card.url, ref: String(card.sku), question: questionFor(card, plan, index), why: '规则优先级与多样性',
  }));
}

export function evidenceRow(products, label, refs) {
  if (refs.length !== products.length) throw new Error('对比项的资料引用数量与商品数量不符。');
  const values = refs.map((ref, i) => {
    if (ref === null) return null;
    const fact = products[i].specifications[ref];
    if (!fact) throw new Error('对比项引用了不存在的商品参数。');
    return fact.value;
  });
  return { label, values };
}

export function viewFromProducts({ title, products, dimensions, recommendation, note, stats = null }) {
  return { title, products, dimensions, recommendation, note, cached: products.some(product => product.cached),
    ...(stats ? { stats } : {}) };
}

function referencedFact(product, name) {
  if (name === null) return null;
  const matches = product.specifications.filter(fact => fact.name === name);
  if (!matches.length || matches.some(fact => fact.value !== matches[0].value)) return null;
  return matches[0];
}

function comparisonLabel(name) {
  return name.replace(/\s+×$/, '');
}

function comparisonFact(product, ref, label) {
  if (ref !== null) return referencedFact(product, ref);
  const matches = product.specifications.filter(fact => comparisonLabel(fact.name) === comparisonLabel(label));
  return matches.length && matches.every(fact => fact.value === matches[0].value) ? matches[0] : null;
}

function normalizedAnswer(answer, product) {
  if (!answer || answer.result === 'unknown') return { result: 'unknown', ref: null };
  const fact = answer.ref === null ? null : referencedFact(product, answer.ref);
  return fact ? { result: answer.result, ref: answer.ref } : { result: 'unknown', ref: null };
}

/** 程序核对需求、价格与详情证据；模型只负责语义对齐。 */
export function matchChoices(plan, products, assessment) {
  if (assessment.checks.length !== products.length) throw new Error('模型核对的商品数量与本轮商品不同。');
  if (assessment.preferred !== null && !products[assessment.preferred]) throw new Error('模型建议了本轮不存在的商品。');
  const answers = Array.isArray(assessment.answers) && assessment.answers.length === products.length ? assessment.answers : null;
  const choices = assessment.checks.map(({ conditions, relevant }, index) => {
    const product = products[index];
    if (conditions.length !== plan.requirements.length) throw new Error('模型未逐项核对本轮明确条件。');
    const checks = conditions.map(({ result, ref }) => {
      if (result === 'unknown') return result;
      if (!referencedFact(product, ref)) return 'unknown';
      return result;
    });
    const budget = budgetState(product, plan);
    const match = !relevant || budget === 'over' || budget === 'under' || checks.includes('no') ? 'excluded'
      : budget === 'unknown' || checks.includes('unknown') ? 'unverified' : 'eligible';
    return { product, index, match, budget, checks, answer: answers ? normalizedAnswer(answers[index], product) : null };
  });
  return { choices };
}

export function compareProducts(plan, products, assessment, { cachedSearch = false, stats = null, cardProducts = [] } = {}) {
  if (cardProducts.length && needsDetailComparison(plan)) throw new Error('有属性或用途需要核对时，候选必须有详情。');
  const allProducts = [...products, ...cardProducts];
  const augmented = {
    ...assessment,
    rows: assessment.rows.map(row => {
      if (row.refs.length !== products.length) throw new Error('对比项的资料引用数量与商品数量不符。');
      return { label: row.label, refs: [...row.refs, ...cardProducts.map(() => null)] };
    }),
    checks: [...assessment.checks, ...cardProducts.map(() => ({ relevant: true, conditions: [] }))],
    answers: [...(Array.isArray(assessment.answers) && assessment.answers.length === products.length
      ? assessment.answers : products.map(() => null)), ...cardProducts.map(() => null)],
  };
  const { choices } = matchChoices(plan, allProducts, augmented);
  const labels = new Set();
  const dimensions = [];
  for (const { label, refs } of augmented.rows) {
    const facts = refs.map((ref, index) => comparisonFact(allProducts[index], ref, label));
    const names = [...new Set(facts.flatMap(fact => fact ? [comparisonLabel(fact.name)] : []))];
    for (const name of names.length ? names : [label]) {
      if (labels.has(name)) continue;
      labels.add(name);
      dimensions.push({ label: name, values: facts.map(fact => fact && comparisonLabel(fact.name) === name ? fact.value : null) });
    }
  }
  const eligible = choices.filter(choice => choice.match === 'eligible');
  const unverified = choices.filter(choice => choice.match === 'unverified');
  const winner = eligible.find(choice => choice.index === assessment.preferred)
    ?? (plan.preferences.length ? null : eligible[0] ?? null);
  const pool = eligible.length ? eligible : unverified;
  const displaced = winner ? [winner, ...pool.filter(choice => choice !== winner)] : pool;
  const displayed = displaced.slice(0, 3);
  const waiting = unverified.map(choice => choice.product.name);
  const over = choices.filter(choice => choice.budget === 'over').map(choice => choice.product.name);
  const under = choices.filter(choice => choice.budget === 'under').map(choice => choice.product.name);
  const budgetText = budgetRangeText(plan);
  const lines = [];
  if (winner) {
    lines.push(`这批候选可优先了解${winner.product.name}。${plan.maxPrice !== null || plan.minPrice !== null ? `页面展示价 ${winner.product.priceLabel}，${budgetText}。` : ''}`);
    const reasons = dimensions.filter(row => row.values[winner.index] !== null).slice(0, 2)
      .map(row => `${row.label}为 ${row.values[winner.index]}`);
    if (reasons.length) lines.push(`已读取的相关参数：${reasons.join('；')}。`);
  } else if (eligible.length) {
    const names = eligible.map(choice => choice.product.name).join('、');
    lines.push(`${names}${budgetText ? `的页面展示价${budgetText}` : '符合已核对的明确条件'}，偏好方面的资料还不足以确定首选。`);
  } else {
    lines.push('这批候选中暂没有能确认满足全部要求的商品。');
  }
  if (waiting.length) {
    const unknownRequirements = plan.requirements.filter((_requirement, index) =>
      unverified.some(choice => choice.checks[index] === 'unknown'));
    lines.push(unknownRequirements.length
      ? `仍待核实：${unknownRequirements.join('、')}。`
      : `${waiting.join('、')}的价格范围仍待核实。`);
  }
  if (over.length) lines.push(`${over.join('、')}超过 ${plan.maxPrice} 元预算。`);
  if (under.length) lines.push(`${under.join('、')}低于 ${plan.minPrice} 元价格下限。`);
  const cardOnly = displayed.filter(choice => choice.product.evidence === 'card');
  if (cardOnly.length) lines.push(`${cardOnly.map(choice => choice.product.name).join('、')} 只核对了列表卡片，参数与可售状态需打开详情确认。`);
  const note = `价格为页面展示信息，采集时间与原始参数见商品详情。${cardOnly.length ? '卡片价来自列表页，未核对各规格到手价。' : ''}`;
  const view = viewFromProducts({
    title: queryText(plan) || '选购结果',
    products: displayed.map(choice => choice.product),
    dimensions: dimensions.map(row => ({ label: row.label, values: displayed.map(choice => row.values[choice.index]) })),
    recommendation: lines.join('\n'), note, stats,
  });
  view.matches = choices.map(choice => ({
    id: choice.product.url, index: choice.index, match: choice.match, budget: choice.budget,
    evidence: choice.product.evidence ?? 'detail', checks: choice.checks, answer: choice.answer,
  }));
  return { ...view, cached: view.cached || cachedSearch };
}

export function statsText(stats) {
  if (!stats) return '';
  const parts = [`已浏览 ${stats.cards} 张商品卡`, `核对 ${stats.details} 件详情`, `详情确认 ${stats.eligible} 件符合硬条件与价格范围`];
  if (stats.cardOnly) parts.push(`${stats.cardOnly} 件仅核对列表`);
  if (stats.reviews) parts.push(`取样评论 ${stats.reviews} 件`);
  if (stats.selected != null) parts.push(`展示 ${stats.selected} 件`);
  return `${parts.join('，')}。`;
}

const demoProducts = {
  mouse: mouse.products.map(({ detail }, i) => productFromDetail(detail, {
    name: ['雷柏 1620', '罗技 M220', '联想小新 M3'][i], image: `/assets/${detail.productId}.webp`,
  })),
  kettle: [
    productFromDetail(kettle, { name: '美的双层防烫款', image: '/assets/kettle-double.webp', illustration: true }),
    productFromDetail({
      ...otherKettle, title: '美的电热水壶 · 一体无缝内胆款',
      specifications: [{ name: '容量（款式原文）', value: '1.7升' }, { name: '款式', value: otherKettle.label }],
      warnings: ['这件样例来自规格记录，壶体层数和额定功率未取得。'],
    }, { name: '美的一体内胆款', image: '/assets/kettle-illustration.webp', illustration: true }),
  ],
};

const demoDimensions = {
  kettle: [
    { label: '容量', fields: ['容量值', '容量（款式原文）'] },
    { label: '壶体层数', fields: ['壶体层数'] },
    { label: '额定功率', fields: ['额定功率'] },
  ],
  mouse: [
    { label: '连接接口', fields: ['鼠标接口'] },
    { label: '供电方式', fields: ['供电模式'] },
    { label: '净重量', fields: ['净重量'] },
  ],
};

export function demoView(category, maxPrice) {
  const products = demoProducts[category];
  const dimensions = demoDimensions[category].map(({ label, fields }) => evidenceRow(products, label, products.map(product => {
    const index = product.specifications.findIndex(fact => fields.includes(fact.name));
    return index < 0 ? null : index;
  })));
  const inBudget = products.filter(product => budgetState(product, maxPrice) === 'fits');
  const over = products.filter(product => budgetState(product, maxPrice) === 'over');
  const recommendation = inBudget.length
    ? `${inBudget.map(product => product.name).join('、')}的历史展示价在 ${maxPrice} 元预算内。${category === 'kettle' && inBudget.includes(products[1]) ? '一体内胆款的防烫信息待核实。' : ''}`
    : `这组历史样例没有能确认在 ${maxPrice} 元预算内的商品。`;
  return viewFromProducts({
    title: category === 'kettle' ? '电热水壶' : '无线鼠标', products, dimensions,
    recommendation: [recommendation, over.length ? `${over.map(product => product.name).join('、')}超过预算。` : ''].filter(Boolean).join('\n'),
    note: `苏宁历史样例 · 采集于 ${category === 'kettle' ? '2026 年 11 月 29 日' : '2026 年 11 月 28 日'}（北京时间）。展示价为采集时记录。`,
  });
}

export function demoMessages(category) {
  return category === 'kettle' ? [
    { role: 'user', content: '100 元以内，想买个两三人用的电热水壶。' },
    { role: 'assistant', content: '你更看重价格，还是防烫？' },
    { role: 'user', content: '预算改到 85 元，防烫优先。' },
  ] : [
    { role: 'user', content: '100 元以内，想看看办公用无线鼠标。' },
    { role: 'assistant', content: '这组历史资料可以比较连接、供电和重量。你可以继续调整预算。' },
  ];
}
