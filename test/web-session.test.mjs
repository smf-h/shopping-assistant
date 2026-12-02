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
  rows: [{ label: '容量', refs: ['容量值'] }],
  checks: [{ relevant: true, conditions: [{ result: 'yes', ref: '壶体层数' }] }], preferred: 0,
};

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
