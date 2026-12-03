import test from 'node:test';
import assert from 'node:assert/strict';
import { Assessment, Plan, Triage } from '../src/deepseek.mjs';

const base = {
  next: { action: 'show' },
  rows: [{ label: '容量', refs: ['容量值'] }],
  checks: [{ relevant: true, conditions: [{ result: 'yes', ref: '壶体层数' }] }],
  answers: [{ result: 'unknown', ref: null }],
  preferred: 0,
};

test('规划与批后决策容忍模型多返回的说明字段，但保留类型校验', () => {
  const plan = Plan.parse({
    action: 'search', query: '电热水壶', minPrice: null, maxPrice: 100,
    requirements: [], preferences: [], directions: [{ query: '电热水壶', sorts: ['relevance'], note: '补充' }],
    question: '', options: [], reasoning: '模型自带的解释字段',
  });
  assert.equal(plan.query, '电热水壶');
  assert.equal(plan.directions.length, 1);
  assert.throws(() => Plan.parse({ action: 'search', query: '水壶', minPrice: 200, maxPrice: 100 }));
});

test('条件或答案被写成字符串时降级为 unknown，不凭字符串判定合格', () => {
  const parsed = Assessment.parse({
    ...base,
    checks: [{ relevant: true, conditions: ['yes', '壶体层数'] }],
    answers: ['no', 'unknown'],
  });
  assert.deepEqual(parsed.checks[0].conditions, [
    { result: 'yes', ref: null },
    { result: 'unknown', ref: null },
  ]);
  assert.deepEqual(parsed.answers, [
    { result: 'no', ref: null },
    { result: 'unknown', ref: null },
  ]);
});

test('批后决策拒绝缺失核心字段，粗选接受额外说明', () => {
  assert.throws(() => Assessment.parse({ ...base, checks: undefined }));
  const triage = Triage.parse({ picks: [{ ref: '10809171724', question: '是否双层', why: '标题', score: 8 }] });
  assert.equal(triage.picks[0].ref, '10809171724');
});
