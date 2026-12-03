/**
 * 搜索预算：查询数、卡片数、详情数三个成本分开计。
 * 数值取自 docs/shopping-agent-search-design.md 第 3 节，网页层按决策成本选档。
 */

export const SEARCH_LIMIT = 30;
export const BATCH_SIZE = 3;

export const BUDGET_TIERS = {
  // 鼠标、数据线等低客单：2 次列表 60 张、3 件详情。
  low: {
    maxSearches: 2, maxCards: 60, maxDetails: 3, pagesPerDirection: 1,
    windowSize: 8, targetQualified: 2, deadlineMs: 90_000, maxReviews: 0, maxVariants: 0,
  },
  // 常规：2 词 × 2 页共 4 次列表 120 张、6 件详情。
  regular: {
    maxSearches: 4, maxCards: 120, maxDetails: 6, pagesPerDirection: 2,
    windowSize: 10, targetQualified: 3, deadlineMs: 90_000, maxReviews: 1, maxVariants: 1,
  },
  // 充分/高客单：3 词 × 4 页共 12 次列表 360 张、12 件详情。
  ample: {
    maxSearches: 12, maxCards: 360, maxDetails: 12, pagesPerDirection: 4,
    windowSize: 12, targetQualified: 3, deadlineMs: 120_000, maxReviews: 2, maxVariants: 2,
  },
};

export const SORTS = ['relevance', 'price_asc', 'price_desc'];

function ceilingOf(plan) {
  const max = plan?.maxPrice ?? null;
  const min = plan?.minPrice ?? null;
  if (max !== null) return max;
  return min !== null ? min : null;
}

/** 按决策成本分档；预算很低且没有硬条件时才用最低档。 */
export function budgetTierFor(plan) {
  const hard = plan?.requirements?.length ?? 0;
  const ceiling = ceilingOf(plan);
  if (ceiling !== null && ceiling < 100 && hard === 0) return 'low';
  if (ceiling === null || ceiling >= 1000 || hard >= 2) return 'ample';
  return 'regular';
}

/** 固定字段的预算对象，未知档位直接报错而不是静默降级。 */
export function budgetFor(plan, { tier = null, deadlineMs = null, limit = SEARCH_LIMIT } = {}) {
  const name = tier ?? budgetTierFor(plan);
  const preset = BUDGET_TIERS[name];
  if (!preset) throw new Error(`未知的搜索预算档位：${name}`);
  if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw new Error('单次列表返回数量必须在 1 到 30 之间。');
  return {
    tier: name,
    limit,
    ...preset,
    ...(deadlineMs == null ? {} : { deadlineMs }),
  };
}

export function normalizeQuery(query) {
  return String(query ?? '').trim().replace(/\s+/g, ' ');
}

/** 规范化搜索方向：去重关键词、补默认排序、合并同一关键词的多种排序。 */
export function planDirections(plan) {
  const raw = Array.isArray(plan?.directions) && plan.directions.length
    ? plan.directions
    : normalizeQuery(plan?.query) ? [{ query: plan.query, sorts: ['relevance'] }] : [];
  const byQuery = new Map();
  for (const direction of raw) {
    const query = normalizeQuery(direction?.query);
    if (!query || /https?:\/\//i.test(query)) continue;
    const key = query.toLowerCase();
    const sorts = [...new Set((direction.sorts?.length ? direction.sorts : ['relevance']).filter(sort => SORTS.includes(sort)))];
    const existing = byQuery.get(key);
    if (existing) existing.sorts = [...new Set([...existing.sorts, ...sorts])];
    else byQuery.set(key, { query, sorts: sorts.length ? sorts : ['relevance'] });
  }
  return [...byQuery.values()];
}

export function priceRange(plan) {
  return { minPrice: plan?.minPrice ?? null, maxPrice: plan?.maxPrice ?? null };
}

export function baseKey({ query, sort, minPrice = null, maxPrice = null }) {
  return JSON.stringify([normalizeQuery(query).toLowerCase(), sort, minPrice, maxPrice]);
}

/** 初始请求：每个方向每种排序先取第 1 页，后续按实际下一页追加。 */
export function initialSearchQueue(plan, cursor = {}) {
  const { minPrice, maxPrice } = priceRange(plan);
  const queue = [];
  for (const direction of planDirections(plan)) {
    for (const sort of direction.sorts) {
      const key = baseKey({ query: direction.query, sort, minPrice, maxPrice });
      const next = cursor[key];
      if (next === 'done') continue;
      const page = Number.isInteger(next) && next > 0 ? next : 1;
      queue.push({ query: direction.query, sort, page, minPrice, maxPrice });
    }
  }
  return queue;
}

/** 达标、零增量、额度、时限四条停止理由的固定文案。 */
export const STOP_REASONS = {
  target: '已达到目标合格件数。',
  listing_target: '已达到列表初筛目标，部分商品的详情待核对。',
  zero_new: '连续两批没有新增合格商品，先按已取得的资料整理。',
  budget: '已用完本轮的列表查询或详情额度，以下是已核实的部分。',
  deadline: '本轮已达到执行时限，以下是已核实的部分。',
  source: '来源受限，以下是已取得的资料及覆盖范围。',
  model: '按已核实的资料整理。',
};

export function stopNotice(reason) {
  return STOP_REASONS[reason] ?? '';
}
