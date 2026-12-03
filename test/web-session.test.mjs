import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetState, compareProducts, explicitBudget, explicitPriceRange } from '../src/web-products.mjs';
import { ShoppingWebSession } from '../src/web-session.mjs';

const url = 'https://product.suning.com/0000000000/12439901869.html';
const plan = {
  action: 'search', query: '电热水壶', minPrice: null, maxPrice: 100,
  requirements: ['必须双层'], preferences: [], question: '', options: [],
};

function card(id, { title = `美的电热水壶 ${id}`, price = 79, shop = '苏宁自营' } = {}) {
  return {
    platform: 'suning', sku: String(id), title, price, currency: 'CNY', priceText: `¥${price}.00`,
    priceStatus: 'displayed', shopName: shop, commentText: '1.2万条评价',
    productUrl: `https://product.suning.com/0000000000/${id}.html`, imageUrl: null,
    sourceUrl: 'https://search.suning.com/%E7%94%B5%E7%83%AD%E6%B0%B4%E5%A3%B6/', collectedAt: '2026-12-03T00:00:00Z',
  };
}

function detailFor(id, { title = `美的电热水壶 ${id}`, price = 79, layers = '双层' } = {}) {
  return {
    productUrl: `https://product.suning.com/0000000000/${id}.html`, productId: String(id), title,
    collectedAt: '2026-12-03T00:00:00Z', price: { kind: 'exact', amount: price, displayText: `¥${price}.00` },
    specifications: [{ name: '容量值', value: '1.7L' }, { name: '壶体层数', value: layers }],
    images: [], qualityIssues: [], warnings: [],
  };
}

const keywordPlan = {
  ...plan, requirements: [], directions: [
    { query: '电热水壶', sorts: ['relevance'] },
    { query: '烧水壶', sorts: ['price_asc'] },
  ],
};

const show = { action: 'show' };

function review({ products, concern }, next = show) {
  return {
    next,
    rows: products.length ? [{ label: '容量', refs: products.map(() => '容量值') }] : [],
    checks: products.map(() => ({ relevant: true, conditions: concern.requirements.map(() => ({ result: 'unknown', ref: null })) })),
    answers: products.map(() => ({ result: 'unknown', ref: null })),
    preferred: null,
  };
}

function detailOf(product) {
  return product.specifications.find(fact => fact.name === '壶体层数')?.value;
}

test('模型表头不能把电源线长度标成容量，缺少硬条件依据的商品不能成为推荐', () => {
  const detail = {
    productUrl: url, productId: '12439901869', title: '电热水壶', collectedAt: '2026-11-29T00:00:00Z',
    price: { kind: 'exact', amount: 99, displayText: '¥99.00' },
    specifications: [{ name: '容量值', value: '1.7L' }, { name: '电源线长度', value: '1米' }, { name: '壶体层数', value: '双层' }],
  };
  const view = compareProducts(plan, [{ ...detail, name: '水壶', priceLabel: '¥99' }], {
    rows: [{ label: '容量', refs: ['电源线长度'] }, { label: '保温', refs: [null] }],
    checks: [{ relevant: true, conditions: [{ result: 'yes', ref: '不存在的参数' }] }], preferred: 0,
  });
  assert.deepEqual(view.dimensions, [{ label: '电源线长度', values: ['1米'] }, { label: '保温', values: [null] }]);
  assert.match(view.recommendation, /没有能确认满足全部要求/);
});

test('双边价格：低于下限与超过上限都不进入主结果，起价含义不清保留待核实', () => {
  const product = (kind, price) => ({ name: kind, priceLabel: String(price), price, specifications: [], evidence: 'detail' });
  assert.equal(budgetState(product('exact', { kind: 'exact', amount: 79 }), { minPrice: 80, maxPrice: 100 }), 'under');
  assert.equal(budgetState(product('exact', { kind: 'exact', amount: 129 }), { minPrice: 80, maxPrice: 100 }), 'over');
  assert.equal(budgetState(product('exact', { kind: 'exact', amount: 95 }), { minPrice: 80, maxPrice: 100 }), 'fits');
  assert.equal(budgetState(product('start', { kind: 'starting_at', amount: null, min: 89, max: null }), { minPrice: 80, maxPrice: 100 }), 'unknown');
});

test('明确游戏用途的候选要核对多件详情，列表卡不算已核实', async () => {
  const cards = [1, 2, 3].map(id => card(id, { title: `游戏本 ${id}`, price: 6599 }));
  const session = new ShoppingWebSession({ ai: {
    plan: async () => ({ ...plan, query: '游戏本', maxPrice: 8000, requirements: [], preferences: ['能打 GTA 6'] }),
    triage: async ({ candidates }) => ({
      picks: candidates.map(({ ref }) => ({ ref, question: '显卡型号是什么', why: '游戏用途' })),
    }),
    compare: async ({ products, concern }) => ({
      ...review({ products, concern }),
      rows: [{ label: '内存容量', refs: products.map(() => null) }],
    }),
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async () => ({ status: 'ok', data: { products: cards, pagination: { hasNextPage: false } } }),
    getProductDetail: async ({ url: target }) => ({
      status: 'ok', data: {
        ...detailFor(target.match(/(\d+)\.html$/)[1], { title: '游戏本', price: 6599 }),
        specifications: [{ name: '内存容量 ×', value: '16GB' }],
      },
    }),
  }, budget: 'regular' });
  session.message('我想买个游戏本，能打 GTA 6，预算 8000');
  await session.work.done;
  const { stats, view } = session.snapshot();
  assert.equal(stats.details, 3);
  assert.ok(view.products.every(product => product.evidence === 'detail'));
  assert.deepEqual(view.dimensions, [{ label: '内存容量', values: ['16GB', '16GB', '16GB'] }]);
});

test('游戏兼容性没有证据时继续核对，普通硬件参数不算已确认兼容', async () => {
  const cards = Array.from({ length: 7 }, (_, id) => card(id + 1, { title: `游戏本 ${id + 1}`, price: 6599 }));
  const read = [];
  const session = new ShoppingWebSession({ ai: {
    plan: async () => ({ ...plan, query: '游戏本', maxPrice: 8000, requirements: ['能运行 GTA 6'] }),
    triage: async ({ candidates }) => ({
      picks: candidates.map(({ ref }) => ({ ref, question: '是否有该游戏的兼容性证据', why: '硬条件' })),
    }),
    compare: async observation => review(observation),
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async () => ({ status: 'ok', data: { products: cards, pagination: { hasNextPage: false } } }),
    getProductDetail: async ({ url: target }) => {
      read.push(target);
      return { status: 'ok', data: {
        ...detailFor(target.match(/(\d+)\.html$/)[1], { title: '游戏本', price: 6599 }),
        specifications: [{ name: '显卡型号', value: 'RTX3050' }],
      } };
    },
  }, budget: 'regular' });
  session.message('我想买个游戏本，能打 GTA 6，预算 8000');
  await session.work.done;
  const { stats, view } = session.snapshot();
  assert.deepEqual(read, cards.slice(0, 6).map(candidate => candidate.productUrl));
  assert.equal(stats.eligible, 0);
  assert.equal(stats.stopReason, 'zero_new');
  assert.match(view.recommendation, /仍待核实：能运行 GTA 6/);
});

test('常规预算按 2 词 × 2 页取列表，跨词去重，B 桶只读一件详情', async () => {
  const searches = [];
  const details = [];
  const triageCalls = [];
  const firstPage = Array.from({ length: 30 }, (_, index) => card(5000 + index));
  const session = new ShoppingWebSession({ ai: {
    plan: async () => ({ ...keywordPlan }),
    triage: async ({ candidates }) => {
      triageCalls.push(candidates.length);
      return { picks: [{ ref: candidates[0].ref, question: '页面展示价是否在本轮预算内', why: '价格明确' }] };
    },
    compare: async observation => {
      const { products } = observation;
      return {
        next: show,
        rows: products.length ? [{ label: '容量', refs: products.map(() => '容量值') }] : [],
        checks: products.map(() => ({ relevant: true, conditions: [] })),
        answers: products.map(() => ({ result: 'yes', ref: '容量值' })),
        preferred: 0,
      };
    },
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async args => {
      searches.push({ ...args });
      const products = args.query === '烧水壶' && args.page === 1
        ? firstPage.map(card => ({ ...card }))
        : Array.from({ length: 30 }, (_, index) => card((args.sort === 'price_asc' ? 6000 : 5000) + (args.page - 1) * 30 + index));
      return { status: 'ok', data: { products, pagination: { page: args.page, hasNextPage: args.page < 2, nextPage: args.page + 1 } } };
    },
    getProductDetail: async ({ url: target }) => {
      details.push(target);
      return { status: 'ok', data: detailFor(target.match(/(\d+)\.html$/)[1]) };
    },
    close: async () => {},
  }, budget: 'regular' });
  session.message('100 元以内买电热水壶');
  await session.work.done;
  assert.equal(session.snapshot().status, 'done');
  assert.equal(searches.length, 4, '2 个关键词各 2 页');
  assert.ok(searches.every(call => call.limit === 30));
  assert.ok(searches.every(call => call.maxPrice === 100 && call.minPrice === undefined));
  assert.deepEqual(searches.map(call => [call.query, call.sort, call.page]), [
    ['电热水壶', 'relevance', 1], ['烧水壶', 'price_asc', 1], ['电热水壶', 'relevance', 2], ['烧水壶', 'price_asc', 2],
  ]);
  assert.deepEqual(searches.map(call => call.excludeProductUrls.length), [0, 30, 30, 60]);
  assert.equal(session.snapshot().stats.cards, 90, '第二词第一页与第一词重复，去重后 90 张');
  assert.equal(details.length, 1, 'B 桶只读一件详情复核');
  assert.equal(triageCalls.length, 1, '粗选每轮只调一次');
  assert.equal(session.snapshot().stats.stopReason, 'listing_target');
  assert.equal(session.snapshot().view.products.length, 3);
  assert.equal(session.snapshot().stats.eligible, 1, '其余符合品类与预算的列表卡单独计数');
  assert.equal(session.snapshot().stats.cardOnly, 2);
  assert.match(session.snapshot().notice, /已浏览 90 张商品卡，核对 1 件详情/);
  await session.close();
});

test('C 桶每批 3 件串行读详情，连续两批零增量后停止', async () => {
  const details = [];
  const triageCalls = [];
  const session = new ShoppingWebSession({ ai: {
    plan: async () => ({ ...plan, directions: [{ query: '电热水壶', sorts: ['relevance'] }] }),
    triage: async ({ candidates }) => {
      triageCalls.push(candidates.length);
      return { picks: candidates.slice(0, 6).map(candidate => ({ ref: candidate.ref, question: '是否双层防烫', why: '硬条件' })) };
    },
    compare: async ({ products, remainingDetails }) => ({
      next: remainingDetails > 0 ? { action: 'detail' } : show,
      rows: products.length ? [{ label: '壶体层数', refs: products.map(() => '壶体层数') }] : [],
      checks: products.map(() => ({ relevant: true, conditions: [{ result: 'no', ref: '壶体层数' }] })),
      answers: products.map(() => ({ result: 'no', ref: '壶体层数' })),
      preferred: null,
    }),
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async args => ({ status: 'ok', data: {
      products: Array.from({ length: 30 }, (_, index) => card(7000 + (args.page - 1) * 30 + index)),
      pagination: { page: args.page, hasNextPage: args.page < 2, nextPage: args.page + 1 },
    } }),
    getProductDetail: async ({ url: target }) => {
      details.push(target);
      return { status: 'ok', data: detailFor(target.match(/(\d+)\.html$/)[1], { layers: '单层' }) };
    },
    close: async () => {},
  }, budget: 'regular' });
  session.message('90 元以内，必须双层的电热水壶');
  await session.work.done;
  assert.equal(details.length, 6, '两批各 3 件');
  assert.equal(triageCalls.length, 1);
  assert.equal(session.snapshot().stats.details, 6);
  assert.equal(session.snapshot().stats.stopReason, 'zero_new');
  assert.equal(session.snapshot().stats.eligible, 0);
  assert.match(session.snapshot().notice, /连续两批没有新增合格商品/);
  await session.close();
});

test('预算措辞与双边价格范围都能被识别', () => {
  assert.equal(explicitBudget('预算还是 100 元'), 100);
  assert.equal(explicitBudget('预算改到 80 元'), 80);
  assert.equal(explicitBudget('预算不超过 150 元'), 150);
  assert.deepEqual(explicitPriceRange('80 到 100 元'), { minPrice: 80, maxPrice: 100 });
  assert.equal(explicitPriceRange('100 元以内'), null);
});

test('模型粗选返回非法引用时按规则顺序继续，不阻塞详情读取', async () => {
  const details = [];
  const session = new ShoppingWebSession({ ai: {
    plan: async () => ({ ...keywordPlan }),
    triage: async () => ({ picks: [{ ref: '不存在', question: '是否双层', why: '非法' }, { ref: '5000', question: '', why: '' }] }),
    compare: async observation => review(observation),
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async args => ({ status: 'ok', data: {
      products: Array.from({ length: 30 }, (_, index) => card(8000 + (args.page - 1) * 30 + index)),
      pagination: { page: args.page, hasNextPage: args.page < 2, nextPage: args.page + 1 },
    } }),
    getProductDetail: async ({ url: target }) => {
      details.push(target);
      return { status: 'ok', data: detailFor(target.match(/(\d+)\.html$/)[1]) };
    },
    close: async () => {},
  }, budget: 'regular' });
  session.message('100 元以内买电热水壶');
  await session.work.done;
  assert.equal(session.snapshot().status, 'done');
  assert.equal(details.length, 1);
  assert.match(session.snapshot().notice, /规则顺序/);
  await session.close();
});

test('模型判断失败时保留已读详情并给出可定位原因', async () => {
  const session = new ShoppingWebSession({ ai: {
    plan: async () => ({ ...keywordPlan }),
    triage: async ({ candidates }) => ({ picks: [{ ref: candidates[0].ref, question: '是否适合', why: '首件' }] }),
    compare: async () => { throw new Error('DeepSeek 返回的结构有误（answers.0.ref: 需要字符串）'); },
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async args => ({ status: 'ok', data: {
      products: [card(11000 + args.page)], pagination: { page: args.page, hasNextPage: args.page < 2, nextPage: args.page + 1 },
    } }),
    getProductDetail: async ({ url: target }) => ({ status: 'ok', data: detailFor(target.match(/(\d+)\.html$/)[1]) }),
    close: async () => {},
  }, budget: 'regular' });
  session.message('100 元以内买电热水壶');
  await session.work.done;
  assert.equal(session.snapshot().status, 'done');
  assert.equal(session.snapshot().view.products.length, 1);
  assert.match(session.snapshot().notice, /模型判断失败/);
  assert.match(session.snapshot().notice, /answers\.0\.ref/);
  assert.equal(session.snapshot().stats.details, 1);
  await session.close();
});

test('网页等待人工后恢复原搜索，修改预算复用同一件详情且不重复取数', async () => {
  const calls = [];
  const ai = {
    plan: async ({ previousPlan }) => previousPlan ? { ...plan, action: 'reuse' } : { ...plan },
    compare: async () => ({
      next: show, rows: [{ label: '容量', refs: ['容量值'] }],
      checks: [{ relevant: true, conditions: [{ result: 'yes', ref: '壶体层数' }] }],
      answers: [{ result: 'yes', ref: '壶体层数' }], preferred: 0,
    }),
  };
  const tools = {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async () => {
      calls.push('search');
      return { status: 'needs_login_or_verification', sessionId: 'internal-1', targetUrl: 'https://search.suning.com/', message: '需要登录。' };
    },
    resumeProductDetail: async ({ sessionId }) => {
      assert.equal(sessionId, 'internal-1');
      calls.push('resume');
      return { status: 'ok', data: { products: [card(12439901869)], pagination: { hasNextPage: false, nextPage: null } } };
    },
    getProductDetail: async () => { calls.push('detail'); return { status: 'partial', data: detailFor('12439901869', { price: 99 }) }; },
    close: async () => {},
  };
  const session = new ShoppingWebSession({ ai, tools });
  session.message('100 元以内，买双层电热水壶');
  await session.work.done;
  assert.equal(session.snapshot().status, 'waiting_browser');
  assert.equal(session.snapshot().pending.sessionId, undefined);
  assert.throws(() => session.message('预算改到 80 元'), { statusCode: 409 });
  session.resume();
  await session.work.done;
  assert.equal(session.snapshot().status, 'done');
  assert.deepEqual(session.snapshot().view.dimensions, [{ label: '容量值', values: ['1.7L'] }]);
  session.message('预算改到 80 元');
  await session.work.done;
  assert.match(session.snapshot().view.recommendation, /超过 80 元预算/);
  assert.deepEqual(calls, ['search', 'resume', 'detail']);
  await session.close();
});

test('首批无结果可以换关键词，不重复请求已经取过的相同请求', async () => {
  const terms = [];
  let checks = 0;
  const session = new ShoppingWebSession({ ai: {
    plan: async () => ({ ...plan }),
    compare: async observation => {
      checks += 1;
      return review(observation, { action: 'search', query: '双层电热水壶' });
    },
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async ({ query }) => { terms.push(query); return { status: 'empty' }; },
    close: async () => {},
  }, budget: 'regular' });
  session.message('找双层电热水壶');
  await session.work.done;
  assert.deepEqual(terms, ['电热水壶', '双层电热水壶']);
  assert.equal(checks, 2);
  assert.equal(session.status, 'empty');
  assert.match(session.notice, /没有可继续的搜索范围/);
  await session.close();
});

test('详情额度用完按已核实资料部分交付，追问保留现有结果和选项', async () => {
  const asks = [];
  const session = new ShoppingWebSession({ ai: {
    plan: async () => ({ ...plan, requirements: [] }),
    triage: async ({ candidates }) => ({ picks: candidates.slice(0, 3).map(candidate => ({ ref: candidate.ref, question: '是否适合两三人使用', why: '容量' })) }),
    compare: async ({ products, remainingDetails }) => {
      if (products.length && asks.length < 1) {
        asks.push(true);
        return {
          next: { action: 'ask', question: '预算内只有 1.5L，要容量还是坚持预算？', options: ['接受 1.5L', '提高预算'] },
          rows: products.length ? [{ label: '容量', refs: products.map(() => '容量值') }] : [],
          checks: products.map(() => ({ relevant: true, conditions: [] })),
          answers: products.map(() => ({ result: 'unknown', ref: null })),
          preferred: null,
        };
      }
      return {
        next: remainingDetails > 0 ? { action: 'detail' } : show,
        rows: products.length ? [{ label: '容量', refs: products.map(() => '容量值') }] : [],
        checks: products.map(() => ({ relevant: true, conditions: [] })),
        answers: products.map(() => ({ result: 'unknown', ref: null })),
        preferred: null,
      };
    },
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async args => ({ status: 'ok', data: {
      products: Array.from({ length: 30 }, (_, index) => card(9000 + (args.page - 1) * 30 + index)),
      pagination: { page: args.page, hasNextPage: args.page < 2, nextPage: args.page + 1 },
    } }),
    getProductDetail: async ({ url: target }) => ({ status: 'ok', data: detailFor(target.match(/(\d+)\.html$/)[1]) }),
    close: async () => {},
  }, budget: 'regular' });
  session.message('100 元以内，两三人用的电热水壶');
  await session.work.done;
  assert.equal(session.snapshot().status, 'clarify');
  assert.ok(session.snapshot().view.products.length >= 1);
  assert.deepEqual(session.snapshot().options, ['接受 1.5L', '提高预算']);
  assert.match(session.snapshot().notice, /已浏览/);
  await session.close();
});

test('详情额度耗尽时停止并说明覆盖范围，不再追加请求', async () => {
  const details = [];
  const session = new ShoppingWebSession({ ai: {
    plan: async () => ({ ...keywordPlan, requirements: ['必须双层'] }),
    triage: async ({ candidates }) => ({ picks: candidates.slice(0, 6).map(candidate => ({ ref: candidate.ref, question: '是否双层', why: '硬条件' })) }),
    compare: async ({ products, remainingDetails }) => ({
      next: remainingDetails > 0 ? { action: 'detail' } : show,
      rows: products.length ? [{ label: '壶体层数', refs: products.map(() => '壶体层数') }] : [],
      checks: products.map(product => ({ relevant: true, conditions: [{
        result: details.length && detailOf(product) === '双层' ? 'yes' : 'no', ref: '壶体层数',
      }] })),
      answers: products.map(() => ({ result: 'unknown', ref: null })),
      preferred: null,
    }),
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async args => ({ status: 'ok', data: {
      products: Array.from({ length: 30 }, (_, index) => card(10000 + (args.page - 1) * 30 + index)),
      pagination: { page: args.page, hasNextPage: args.page < 2, nextPage: args.page + 1 },
    } }),
    getProductDetail: async ({ url: target }) => {
      const id = Number(target.match(/(\d+)\.html$/)[1]);
      details.push(id);
      return { status: 'ok', data: detailFor(id, { layers: id % 10 === 3 ? '双层' : '单层' }) };
    },
    close: async () => {},
  }, budget: 'regular' });
  session.message('90 元以内，必须双层的电热水壶');
  await session.work.done;
  assert.equal(details.length, 6, '常规档详情上限 6');
  assert.equal(session.snapshot().stats.stopReason, 'budget');
  assert.match(session.snapshot().notice, /详情额度|额度/);
  await session.close();
});

test('来源受限时保留真实状态，历史样例入口不受影响', async () => {
  const session = new ShoppingWebSession({ ai: { plan: async () => ({ ...plan }) }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async () => ({ status: 'blocked', message: '商品页面返回 HTTP 429。' }),
    close: async () => {},
  } });
  session.message('买水壶');
  await session.work.done;
  assert.equal(session.snapshot().status, 'blocked');
  assert.equal(session.snapshot().mode, 'live');
  assert.equal(session.snapshot().view, null);
  session.demo('kettle');
  assert.equal(session.snapshot().mode, 'demo');
  assert.match(session.snapshot().view.note, /历史样例/);
  await session.close();
});

test('入口缺关键信息时只问一个问题并带 2–4 个选项', async () => {
  const session = new ShoppingWebSession({ ai: {
    plan: async () => ({ ...plan, action: 'ask', query: '', question: '你主要用它做什么？', options: ['办公', '游戏', '随身携带'] }),
    compare: async () => { throw new Error('追问时不应取数'); },
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async () => { throw new Error('追问时不应搜索'); },
    close: async () => {},
  } });
  session.message('帮我选一个');
  await session.work.done;
  assert.equal(session.snapshot().status, 'clarify');
  assert.deepEqual(session.snapshot().options, ['办公', '游戏', '随身携带']);
  assert.equal(session.snapshot().messages.at(-1).content, '你主要用它做什么？');
  await session.close();
});

test('搜索前后都可追问，用户可以修改材质与用途，换品类时重新取数', async () => {
  const calls = [];
  const concerns = [];
  const session = new ShoppingWebSession({ ai: {
    plan: async ({ latestRequest, previousPlan }) => {
      if (latestRequest === '帮我选一个') return { ...plan, action: 'ask', query: '', question: '你想买什么商品？', options: ['电热水壶', '无线鼠标'] };
      if (latestRequest === '换成无线鼠标') return { ...plan, query: '无线鼠标', requirements: [], preferences: [], directions: [{ query: '无线鼠标', sorts: ['relevance'] }] };
      if (latestRequest === '不用双层，改成玻璃，主要在宿舍用') {
        assert.deepEqual(previousPlan.requirements, ['必须双层']);
        return { ...plan, action: 'reuse', requirements: ['必须玻璃材质'], preferences: ['宿舍使用'] };
      }
      return { ...plan, preferences: ['旅行使用'] };
    },
    triage: async ({ candidates }) => ({ picks: [{ ref: candidates[0].ref, question: '是否符合需求', why: '首件' }] }),
    compare: async observation => {
      concerns.push(observation.concern);
      const next = observation.concern.preferences.includes('旅行使用')
        ? { action: 'ask', question: '旅行时是自己带，还是只在住处使用？', options: ['自己带', '只在住处'] } : show;
      return review(observation, next);
    },
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async ({ query }) => {
      calls.push(query);
      return { status: 'ok', data: {
        products: [card(query === '无线鼠标' ? 102 : 101, { title: query === '无线鼠标' ? '罗技无线鼠标' : '美的电热水壶' })],
        pagination: { hasNextPage: false, nextPage: null },
      } };
    },
    getProductDetail: async ({ url: target }) => {
      const id = Number(target.match(/(\d+)\.html$/)[1]);
      return { status: 'ok', data: detailFor(id, { title: id === 102 ? '罗技无线鼠标' : '美的电热水壶' }) };
    },
    close: async () => {},
  } });
  async function send(message) { session.message(message); await session.work.done; }
  await send('帮我选一个');
  assert.equal(session.status, 'clarify');
  assert.deepEqual(calls, []);
  await send('旅行用的双层电热水壶');
  assert.equal(session.status, 'clarify');
  assert.equal(session.view.products.length, 1);
  assert.equal(session.view.recommendation, null);
  assert.match(session.messages.at(-1).content, /自己带/);
  assert.deepEqual(session.snapshot().options, ['自己带', '只在住处']);
  await send('不用双层，改成玻璃，主要在宿舍用');
  assert.equal(session.status, 'done');
  assert.deepEqual(concerns.at(-1).requirements, ['必须玻璃材质']);
  assert.deepEqual(concerns.at(-1).preferences, ['宿舍使用']);
  assert.deepEqual(calls, ['电热水壶']);
  await send('换成无线鼠标');
  assert.equal(session.status, 'done');
  assert.deepEqual(calls, ['电热水壶', '无线鼠标']);
  assert.deepEqual(concerns.at(-1).requirements, []);
  assert.equal(session.view.products[0].id, 'https://product.suning.com/0000000000/102.html');
  await session.close();
});

test('整轮时限到达时停止取数并交付已取得的部分', async () => {
  const session = new ShoppingWebSession({ ai: {
    plan: async () => ({ ...plan }),
    compare: async observation => review(observation),
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async () => { throw new Error('时限内不应再搜索'); },
    close: async () => {},
  }, budget: { deadlineMs: 0 } });
  session.message('买电热水壶');
  await session.work.done;
  assert.equal(session.snapshot().stats.stopReason, 'deadline');
  assert.match(session.snapshot().notice, /执行时限/);
  await session.close();
});

test('详情第一件结束后已超过时限时，不继续读同一批的商品', async () => {
  let now = 0;
  const details = [];
  const session = new ShoppingWebSession({ ai: {
    plan: async () => plan,
    compare: async () => { assert.fail('到达时限后不应再调用模型'); },
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async () => ({ status: 'ok', data: { products: [card(1), card(2), card(3)] } }),
    getProductDetail: async ({ url: target, timeoutMs }) => {
      details.push(timeoutMs);
      now = 1600;
      return { status: 'ok', data: detailFor(target.split('/').at(-1).split('.')[0]) };
    },
  }, budget: { tier: 'regular', deadlineMs: 1500 }, now: () => now });
  session.message('找双层电热水壶');
  await session.work.done;
  assert.deepEqual(details, [1500]);
  assert.equal(session.snapshot().view.products.length, 1);
  assert.equal(session.snapshot().stats.stopReason, 'deadline');
});

test('搜索受限后停止访问苏宁，可选评论需要验证时释放会话', async () => {
  const calls = [];
  let blocked = true;
  const session = new ShoppingWebSession({ ai: {
    plan: async () => plan,
    compare: async observation => review(observation),
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async ({ page }) => {
      calls.push(`search ${page}`);
      if (blocked && page === 2) return { status: 'blocked', message: '苏宁限制访问。' };
      return { status: 'ok', data: { products: [card(1)], pagination: { hasNextPage: blocked, nextPage: 2 } } };
    },
    getProductDetail: async () => { calls.push('detail'); return { status: 'ok', data: detailFor(1) }; },
    getProductReviews: async () => {
      calls.push('review');
      return { status: 'needs_login_or_verification', sessionId: 'review-session' };
    },
    closeSession: async ({ sessionId }) => { calls.push(`close ${sessionId}`); },
  }, budget: 'regular' });
  session.message('找双层电热水壶');
  await session.work.done;
  assert.deepEqual(calls, ['search 1', 'search 2']);
  assert.equal(session.snapshot().stats.stopReason, 'source');
  assert.equal(session.snapshot().stats.eligible, 0);
  assert.equal(session.snapshot().view.products[0].evidence, 'card');
  blocked = false;
  session.message('再找双层电热水壶');
  await session.work.done;
  assert.deepEqual(calls.slice(2), ['search 1', 'detail', 'review', 'close review-session']);
  assert.equal(session.status, 'done');
});
