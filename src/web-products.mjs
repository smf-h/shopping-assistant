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

function validImage(value) {
  if (typeof value !== 'string' || !value) return null;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
}

export function productFromDetail(detail, { name, cached = false, image, illustration = false } = {}) {
  const target = resolveProductUrl(detail.productUrl);
  if (target.platform !== 'suning' || target.productId !== detail.productId) throw new Error('商品身份与苏宁详情链接不一致。');
  return {
    id: target.url, url: target.url, title: detail.title, name: name ?? shortName(detail),
    collectedAt: detail.collectedAt, price: detail.price, priceLabel: detail.price.displayText || '价格未取得',
    specifications: detail.specifications, image: image ?? validImage(detail.images?.[0]), illustration, cached,
    warnings: [...new Set([...(detail.qualityIssues ?? []).map(issue => issue.message), ...(detail.warnings ?? [])])],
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

export function budgetState(product, maxPrice) {
  if (maxPrice == null) return 'unlimited';
  const { kind, amount, min } = product.price;
  if (kind === 'exact') return amount <= maxPrice ? 'fits' : 'over';
  return min != null && min > maxPrice ? 'over' : 'unknown';
}

export function explicitBudget(message) {
  const match = message.match(/预算\s*(?:改(?:成|为|到)?|降(?:到|为)?|提高到|上限(?:为)?|是|在|控制在|不超过|最多)?\s*[：:¥￥]?\s*(\d+(?:\.\d{1,2})?)(?![\d.]|[,，]\d|\s*[-–~～至到]\s*\d)|(?<![\d.,，])(\d+(?:\.\d{1,2})?)\s*(?:元|块钱)(?:以内|以下|之内)/);
  if (!match) return null;
  const amount = Number(match[1] ?? match[2]);
  return amount > 0 && amount <= 100_000_000 ? amount : null;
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

export function viewFromProducts({ title, products, dimensions, recommendation, note }) {
  return { title, products, dimensions, recommendation, note, cached: products.some(product => product.cached) };
}

function referencedFact(product, name) {
  if (name === null) return null;
  const matches = product.specifications.filter(fact => fact.name === name);
  if (!matches.length || matches.some(fact => fact.value !== matches[0].value)) return null;
  return matches[0];
}

export function compareProducts(plan, products, assessment, { cachedSearch = false } = {}) {
  const labels = new Set();
  const dimensions = [];
  for (const { label, refs } of assessment.rows) {
    if (refs.length !== products.length) throw new Error('对比项的资料引用数量与商品数量不符。');
    const facts = refs.map((ref, index) => referencedFact(products[index], ref));
    const names = [...new Set(facts.flatMap(fact => fact ? [fact.name] : []))];
    for (const name of names.length ? names : [label]) {
      if (labels.has(name)) continue;
      labels.add(name);
      dimensions.push({ label: name, values: facts.map(fact => fact?.name === name ? fact.value : null) });
    }
  }
  if (assessment.checks.length !== products.length) throw new Error('模型核对的商品数量与本轮商品不同。');
  if (assessment.preferred !== null && !products[assessment.preferred]) throw new Error('模型建议了本轮不存在的商品。');
  const choices = assessment.checks.map(({ conditions, relevant }, index) => {
    const product = products[index];
    if (conditions.length !== plan.requirements.length) throw new Error('模型未逐项核对本轮明确条件。');
    const checks = conditions.map(({ result, ref }) => {
      if (result === 'unknown') return result;
      if (!referencedFact(product, ref)) return 'unknown';
      return result;
    });
    const budget = budgetState(product, plan.maxPrice);
    const match = !relevant || budget === 'over' || checks.includes('no') ? 'excluded'
      : budget === 'unknown' || checks.includes('unknown') ? 'unverified' : 'eligible';
    return { product, index, match };
  });
  const eligible = choices.filter(choice => choice.match === 'eligible');
  const winner = eligible.find(choice => choice.index === assessment.preferred)
    ?? (plan.preferences.length ? null : eligible[0]);
  const priority = { eligible: 0, unverified: 1, excluded: 2 };
  const displayed = choices.length <= 3 ? choices : [...choices].sort((left, right) => {
    if (left === winner) return -1;
    if (right === winner) return 1;
    return priority[left.match] - priority[right.match];
  }).slice(0, 3);
  const waiting = displayed.filter(choice => choice.match === 'unverified').map(choice => choice.product.name);
  const exceeded = displayed.map(choice => choice.product).filter(product => budgetState(product, plan.maxPrice) === 'over').map(product => product.name);
  const lines = [];
  if (winner) {
    lines.push(`这批候选可优先了解${winner.product.name}。${plan.maxPrice !== null ? `页面展示价 ${winner.product.priceLabel}，在 ${plan.maxPrice} 元预算内。` : ''}`);
    const reasons = dimensions.filter(row => row.values[winner.index] !== null).slice(0, 2)
      .map(row => `${row.label}为 ${row.values[winner.index]}`);
    if (reasons.length) lines.push(`已读取的相关参数：${reasons.join('；')}。`);
  } else if (eligible.length) {
    const names = displayed.filter(choice => choice.match === 'eligible').map(choice => choice.product.name).join('、');
    lines.push(`${names}${plan.maxPrice !== null ? `的页面展示价在 ${plan.maxPrice} 元预算内` : '符合已核对的明确条件'}，偏好方面的资料还不足以确定首选。`);
  } else {
    lines.push('这批候选中暂没有能确认满足全部要求的商品。');
  }
  if (waiting.length) lines.push(`${waiting.join('、')}仍有关键条件或预算待核实。`);
  if (exceeded.length) lines.push(`${exceeded.join('、')}超过 ${plan.maxPrice} 元预算。`);
  const view = viewFromProducts({ title: plan.query || '选购结果', products: displayed.map(choice => choice.product),
    dimensions: dimensions.map(row => ({ label: row.label, values: displayed.map(choice => row.values[choice.index]) })),
    recommendation: lines.join('\n'), note: '价格为页面展示信息，采集时间与原始参数见商品详情。' });
  return { ...view, cached: view.cached || cachedSearch };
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
