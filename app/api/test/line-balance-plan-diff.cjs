const assert = require('node:assert/strict');
const { diffLineBalancePlans } = require('../dist/src/modules/line-balance-planning/plan-diff');

const analysis = (overrides = {}) => ({
  station_rows: [
    { station_id: 's1', ct_s: 22, category_s: { work: 20, walk: 1, wait: 1, machine: 0 } },
    { station_id: 's2', ct_s: 18, category_s: { work: 16, walk: 1, wait: 1, machine: 0 } },
  ],
  operator_rows: [{ op_code: 'OP01' }, { op_code: 'OP02' }],
  line_bottleneck_s: 22,
  takt_s: 30,
  takt_load_pct: 73.33,
  station_balance_rate: 90.91,
  operator_balance_rate: 88.5,
  smoothness_index: 4,
  timeline: [],
  elapsed_s: 44,
  issues: [],
  ...overrides,
});

const item = (overrides) => ({
  item_id: 'item-x',
  source_element_id: 'element-x',
  description: '作业',
  station_id: 's1',
  station_code: 'S01',
  op_code: 'OP01',
  station_order: 1,
  op_order: 1,
  parallel_group: null,
  time_category: 'work',
  standard_time_s: 10,
  ...overrides,
});

const baseline = {
  plan: {
    plan_id: 'plan-v1', plan_name: '初版', version_no: 1, status: 'published',
    source_fingerprint: 'fp-1', source_is_current: true,
  },
  items: [
    item({ item_id: 'i-a1', source_element_id: 'e-a', description: '取料', station_id: 's1', standard_time_s: 20 }),
    item({ item_id: 'i-b1', source_element_id: 'e-b', description: '锁付', station_id: 's2', op_code: 'OP02', station_order: 1, standard_time_s: 16 }),
    item({ item_id: 'i-c1', source_element_id: 'e-c', description: '焊接', station_id: 's2', op_code: 'OP02', station_order: 2, time_category: 'machine', standard_time_s: 8 }),
    item({ item_id: 'i-m1', source_element_id: null, description: '手工补动作', station_id: 's1', station_order: 2, standard_time_s: 2 }),
  ],
  analysis: analysis({
    issues: [{ code: 'route-stage-order', item_ids: ['i-b1'], message: '基线路线违规' }],
  }),
};

const candidate = {
  plan: {
    plan_id: 'plan-v2', plan_name: '改善版', version_no: 2, status: 'draft',
    source_fingerprint: 'fp-1', source_is_current: false,
  },
  items: [
    item({ item_id: 'i-a1', source_element_id: 'e-a', description: '取料', station_id: 's1', standard_time_s: 20 }),
    // 同一来源动作在克隆后 item_id 会变，差异应按 source_element_id 匹配到「移动 + 改时」
    item({ item_id: 'i-b1-new', source_element_id: 'e-b', description: '锁付', station_id: 's1', op_code: 'OP01', station_order: 2, standard_time_s: 17.5 }),
    item({ item_id: 'i-m1', source_element_id: null, description: '手工补动作', station_id: 's1', station_order: 3, parallel_group: 'g1', standard_time_s: 2 }),
    item({ item_id: 'i-d1', source_element_id: 'e-d', description: '贴标', station_id: 's2', op_code: 'OP02', standard_time_s: 3 }),
  ],
  analysis: analysis({
    line_bottleneck_s: 24,
    takt_load_pct: 80,
    station_balance_rate: 91.67,
    smoothness_index: 6,
    elapsed_s: 48,
    issues: [{ code: 'route-anchor-moved', item_ids: ['i-b1-new'], message: '关键工序被移出固定工位' }],
  }),
};

const diff = diffLineBalancePlans(baseline, candidate);

assert.equal(diff.baseline.version_no, 1);
assert.equal(diff.candidate.version_no, 2);
assert.equal(diff.same_source, true, '两份方案来自同一来源指纹');
assert.equal(diff.baseline.item_count, 4);
assert.equal(diff.candidate.item_count, 4);
assert.deepEqual(diff.counts, { added: 1, removed: 1, moved: 2, retimed: 1, regrouped: 1, unchanged: 1 });
assert.deepEqual(diff.items.added.map((row) => row.key), ['src:e-d:work']);
assert.deepEqual(diff.items.removed.map((row) => row.key), ['src:e-c:machine']);

const movedB = diff.items.moved.find((row) => row.key === 'src:e-b:work');
assert.ok(movedB, '来源动作跨克隆按 source_element_id 匹配后识别为移动');
assert.equal(movedB.before.station_code, 'S01');
assert.equal(movedB.after.station_code, 'S01');
assert.equal(movedB.before.op_code, 'OP02');
assert.equal(movedB.after.op_code, 'OP01');
assert.equal(movedB.before.station_order, 1);
assert.equal(movedB.after.station_order, 2);
assert.ok(diff.items.moved.some((row) => row.key === 'id:i-m1'), '手工新增作业按 item_id 匹配并识别顺位移动');

assert.equal(diff.items.retimed[0].before_s, 16);
assert.equal(diff.items.retimed[0].after_s, 17.5);
assert.equal(diff.items.retimed[0].delta_s, 1.5);

assert.equal(diff.items.regrouped[0].before_group, null);
assert.equal(diff.items.regrouped[0].after_group, 'g1');

assert.equal(diff.metrics.line_bottleneck_s.baseline, 22);
assert.equal(diff.metrics.line_bottleneck_s.candidate, 24);
assert.equal(diff.metrics.line_bottleneck_s.delta, 2);
assert.equal(diff.metrics.station_balance_rate.delta, 0.76);
assert.equal(diff.metrics.smoothness_index.delta, 2);
assert.equal(diff.metrics.station_count.baseline, 2);
assert.equal(diff.metrics.work_s.baseline, 36);
assert.equal(diff.metrics.machine_s.baseline, 0);

assert.deepEqual(diff.route.baseline.map((issue) => issue.code), ['route-stage-order']);
assert.deepEqual(diff.route.candidate.map((issue) => issue.code), ['route-anchor-moved']);

// 来源不同（跨来源快照）时明确标记，避免把不可比的方案当作同一基线
const otherSource = diffLineBalancePlans(baseline, {
  ...candidate,
  plan: { ...candidate.plan, source_fingerprint: 'fp-2' },
});
assert.equal(otherSource.same_source, false);

console.log('PASS 版本 diff：新增/移除/移动/改时/重组 + 指标 Δ + 工艺路线违规（按来源动作跨克隆匹配）');
