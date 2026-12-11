const assert = require('node:assert/strict');
const {
  buildTaskLineBalancePrompt,
  parseTaskLineBalanceSuggestions,
} = require('../dist/src/modules/ai-insight/line-balance-suggestions');
const { buildLineAnalysis } = require('../dist/src/modules/analysis/engine');
const { makeBucketResolver } = require('../dist/src/modules/batch-export/time-buckets');

const stations = [
  {
    station_id: 'station-a',
    station_code: 'A01',
    name: '预装',
    version: 3,
    seq_no: 1,
    ct_s: 12,
    tt_s: 10,
    va_pct: 60,
    element_count: 1,
    actions: [{
      seq: 4,
      type: '取放',
      desc: '取出部件并放到定位治具',
      va_class: 'RNVA',
      std_time: 4.2,
      segment_id: 'seg-a',
      segment_no: 1,
      segment_name: '预装段',
      segment_seq: 2,
    }],
  },
  {
    station_id: 'station-b',
    station_code: 'B01',
    name: '锁付',
    version: 2,
    seq_no: 2,
    ct_s: 8,
    tt_s: 10,
    va_pct: 75,
    element_count: 1,
    actions: [{
      seq: 9,
      type: '检查',
      desc: '目视确认螺钉到位',
      va_class: 'VA',
      std_time: 2.5,
      segment_id: 'seg-b',
      segment_no: 1,
      segment_name: '锁付段',
      segment_seq: 1,
    }],
  },
];

const prompt = buildTaskLineBalancePrompt({
  task_id: 'task-1',
  balance_rate: 83.3,
  expected_station_count: 3,
  stations,
  missing_station_ids: ['station-c'],
});
assert.match(prompt, /task-1/);
assert.match(prompt, /station-c/);
assert.match(prompt, /segment_name/);
assert.match(prompt, /不得虚构工位、动作序号/);

const parsed = parseTaskLineBalanceSuggestions(JSON.stringify([{
  title: '评估预装与锁付的工作重排',
  method: 'R',
  problem: '预装负荷高于锁付，输入动作存在可评估的重新分配空间。',
  measure: '由工艺人员评估将预装段的取放准备调整至锁付工位前置作业。',
  expected_effect: '降低工位间负荷差异。',
  risk: '需确认工艺顺序、人员技能及质量控制点。',
  verification: '现场试作并复测完整循环，确认质量与安全要求不变。',
  references: [
    { station_id: 'station-a', seqs: [4] },
    { station_id: 'station-b', seqs: [9] },
  ],
}]), stations);
assert.equal(parsed.suggestions.length, 1);
assert.equal(parsed.discarded_count, 0);
assert.equal(parsed.suggestions[0].references[0].elements[0].segment_name, '预装段');
assert.equal(parsed.suggestions[0].references[1].station_code, 'B01');

const invalidReference = parseTaskLineBalanceSuggestions(JSON.stringify([{
  title: '不应采纳',
  method: 'C',
  problem: '负荷存在差异。',
  measure: '评估动作合并。',
  expected_effect: '改善负荷分布。',
  risk: '需现场确认。',
  verification: '通过现场复测确认。',
  references: [{ station_id: 'station-a', seqs: [999] }],
}]), stations);
assert.equal(invalidReference.suggestions.length, 0);
assert.equal(invalidReference.discarded_count, 1);
assert.throws(() => parseTaskLineBalanceSuggestions('not json', stations), /JSON/);

const action = (seq, type, vaClass, stdTime, overrides = {}) => ({
  element_id: `element-${seq}`,
  seq,
  type,
  desc: `动作 ${seq}`,
  dur_s: stdTime,
  std_time: stdTime,
  va_class: vaClass,
  outlier_flag: 0,
  ...overrides,
});
const resolveBucket = makeBucketResolver({
  groups: [{ level1: '自定义等待', time_bucket: 'wait' }],
});
const lineAnalysis = buildLineAnalysis('line-1', [
  {
    station: { station_id: 'station-a', name: '预装', version: 3, tt: 15 },
    elements: [
      action(1, '操作', 'VA', 10),
      action(2, '等待', 'VA', 2),
      action(3, '自定义等待', 'RNVA', 3),
      action(4, '取放', 'RNVA', 1),
      action(5, '等待', 'NVA', 1),
      action(6, '等待', 'NVA', 4, { outlier_flag: 1 }),
      action(7, '等待', 'VA', 5, { is_cycle_variation: true }),
      action(8, '等待', 'VA', 6, { counts_toward_standard_ct: false }),
    ],
  },
  {
    station: { station_id: 'station-b', name: '锁付', version: 2, tt: 15 },
    elements: [
      action(9, '操作', 'VA', 6),
      action(10, '等待', 'NVA', 2),
    ],
  },
], { types: [] }, { triggers: [] }, (type) => resolveBucket(type) === 'wait');

assert.equal(lineAnalysis.rows[0].ct_s, 17);
assert.equal(lineAnalysis.rows[0].wait_s, 6);
assert.equal(lineAnalysis.rows[0].operator_ct_s, 11);
assert.equal(lineAnalysis.rows[0].operator_va_s, 10);
assert.equal(lineAnalysis.rows[0].operator_rnva_s, 1);
assert.equal(lineAnalysis.rows[0].operator_nva_s, 0);
assert.equal(lineAnalysis.rows[1].ct_s, 8);
assert.equal(lineAnalysis.rows[1].wait_s, 2);
assert.equal(lineAnalysis.rows[1].operator_ct_s, 6);
assert.equal(lineAnalysis.rows[1].operator_nva_s, 0);
assert.equal(lineAnalysis.balance_rate, 73.5);
assert.equal(lineAnalysis.operator_balance_rate, 50.0);

console.log('task-line-balance: contract checks passed');
