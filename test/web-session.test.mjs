import test from 'node:test';
import assert from 'node:assert/strict';
import { compareProducts } from '../src/web-products.mjs';
import { ShoppingWebSession } from '../src/web-session.mjs';

const url = 'https://product.suning.com/0000000000/12439901869.html';
const plan = { action: 'search', query: '电热水壶', maxPrice: 100, requirements: ['必须双层'], preferences: [], question: '' };
const detail = {
  productUrl: url, productId: '12439901869', title: '电热水壶', collectedAt: '2026-11-29T00:00:00Z',
  price: { kind: 'exact', amount: 99, displayText: '¥99.00' },
  specifications: [{ name: '容量值', value: '1.7L' }, { name: '电源线长度', value: '1米' }, { name: '壶体层数', value: '双层' }],
};
const assessment = {
  next: { action: 'show' },
  rows: [{ label: '容量', refs: ['容量值'] }],
  checks: [{ relevant: true, conditions: [{ result: 'yes', ref: '壶体层数' }] }], preferred: 0,
};

const show = { action: 'show' };
function detailsFor(id, title = '电热水壶') {
  return { ...detail, title, productId: id, productUrl: `https://product.suning.com/0000000000/${id}.html` };
}

function review({ concern, products }, next = show) {
  return { next, rows: products.length ? [{ label: '容量', refs: products.map(() => '容量值') }] : [],
    checks: products.map(() => ({ relevant: true, conditions: concern.requirements.map(() => ({ result: 'unknown', ref: null })) })),
    preferred: null };
}

test('模型表头不能把电源线长度标成容量，缺少硬条件依据的商品不能成为推荐', () => {
  const view = compareProducts(plan, [{ ...detail, name: '水壶', priceLabel: '¥99' }], {
    rows: [{ label: '容量', refs: ['电源线长度'] }, { label: '保温', refs: [null] }],
    checks: [{ relevant: true, conditions: [{ result: 'yes', ref: '不存在的参数' }] }], preferred: 0,
  });
  assert.deepEqual(view.dimensions, [{ label: '电源线长度', values: ['1米'] }, { label: '保温', values: [null] }]);
  assert.match(view.recommendation, /没有能确认满足全部要求/);
});

test('网页等待人工后恢复原搜索，随后修改预算复用同一件详情', async () => {
  const calls = [];
  const ai = {
    plan: async ({ previousPlan }) => previousPlan ? { ...plan, action: 'reuse' } : { ...plan },
    compare: async () => assessment,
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
      return { status: 'ok', data: { products: [{ productUrl: url, price: 99 }] } };
    },
    getProductDetail: async () => { calls.push('detail'); return { status: 'partial', data: detail }; },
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

test('苏宁受限时网页显示真实状态且保留单独的历史样例入口', async () => {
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

test('取数后可以按实际下一页继续，已查看链接排除，到上限后展示现有商品', async () => {
  const rounds = [];
  const inputs = [];
  const next = { action: 'search', query: '电热水壶' };
  const session = new ShoppingWebSession({ ai: {
    plan: async () => ({ ...plan }),
    compare: async observation => { rounds.push(observation); return review(observation, next); },
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async args => {
      inputs.push(args);
      return { status: 'ok', data: { products: [{ productUrl: args.page === 1 ? url : detailsFor('101').productUrl }],
        pagination: { hasNextPage: true, nextPage: args.page + 1 } } };
    },
    getProductDetail: async ({ url: target }) => ({ status: 'ok', data: target === url ? detail : detailsFor('101') }),
    close: async () => {},
  } });
  session.message('找一款双层电热水壶');
  await session.work.done;
  assert.deepEqual(inputs.map(input => [input.page, input.excludeProductUrls]), [[1, []], [2, [url]]]);
  assert.deepEqual(rounds.map(round => [round.remainingSearches, round.products.length]), [[1, 1], [0, 2]]);
  assert.equal(session.snapshot().status, 'done');
  assert.equal(session.snapshot().view.products.length, 2);
  assert.match(session.snapshot().notice, /查询范围/);
  await session.close();
});

test('搜索前后都可追问，用户可以修改材质与用途，换品类时重新取数', async () => {
  const calls = [];
  const concerns = [];
  const session = new ShoppingWebSession({ ai: {
    plan: async ({ latestRequest, previousPlan }) => {
      if (latestRequest === '帮我选一个') return { ...plan, action: 'ask', query: '', question: '你想买什么商品？' };
      if (latestRequest === '换成无线鼠标') return { ...plan, query: '无线鼠标', requirements: [], preferences: [] };
      if (latestRequest === '不用双层，改成玻璃，主要在宿舍用') {
        assert.deepEqual(previousPlan.requirements, ['必须双层']);
        return { ...plan, action: 'reuse', requirements: ['必须玻璃材质'], preferences: ['宿舍使用'] };
      }
      return { ...plan, preferences: ['旅行使用'] };
    },
    compare: async observation => {
      concerns.push(observation.concern);
      const next = observation.concern.preferences.includes('旅行使用')
        ? { action: 'ask', question: '旅行时是自己带，还是只在住处使用？' } : show;
      return review(observation, next);
    },
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async ({ query }) => {
      calls.push(query);
      return { status: 'ok', data: { products: [{ productUrl: query === '无线鼠标' ? detailsFor('102').productUrl : url }] } };
    },
    getProductDetail: async ({ url: target }) => ({ status: 'ok', data: target === url ? detail : detailsFor('102', '无线鼠标') }),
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
  await send('不用双层，改成玻璃，主要在宿舍用');
  assert.equal(session.status, 'done');
  assert.deepEqual(concerns.at(-1).requirements, ['必须玻璃材质']);
  assert.deepEqual(concerns.at(-1).preferences, ['宿舍使用']);
  assert.deepEqual(calls, ['电热水壶']);
  await send('换成无线鼠标');
  assert.equal(session.status, 'done');
  assert.deepEqual(calls, ['电热水壶', '无线鼠标']);
  assert.deepEqual(concerns.at(-1).requirements, []);
  assert.equal(session.view.products[0].id, detailsFor('102').productUrl);
  await session.close();
});

test('首批无结果可以换关键词，不重复请求无后续的相同关键词', async () => {
  const terms = [];
  let checks = 0;
  const session = new ShoppingWebSession({ ai: {
    plan: async () => ({ ...plan }),
    compare: async observation => { checks += 1; return review(observation, { action: 'search', query: '双层电热水壶' }); },
  }, tools: {
    listSources: () => ({ sources: [{ id: 'suning', search: true }] }),
    searchProducts: async ({ query }) => { terms.push(query); return { status: 'empty' }; },
    close: async () => {},
  } });
  session.message('找双层电热水壶');
  await session.work.done;
  assert.deepEqual(terms, ['电热水壶', '双层电热水壶']);
  assert.equal(checks, 2);
  assert.equal(session.status, 'empty');
  await session.close();
});
