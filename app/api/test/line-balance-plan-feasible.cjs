const assert = require('node:assert/strict');
const { generateFeasibleCandidates } = require('../dist/src/modules/line-balance-planning/plan-feasible-generator');

const stations = [
  { station_id: 's1', station_code: 'S01', station_name: '上料', seq_no: 1 },
  { station_id: 's2', station_code: 'S02', station_name: '装配', seq_no: 2 },
  { station_id: 's3', station_code: 'S03', station_name: '检测', seq_no: 3 },
];
const operators = ['OP01', 'OP02', 'OP03', 'OP04', 'OP05', 'OP06', 'OP07']
  .map((op_code, index) => ({ op_code, seq_no: index + 1, label: null }));
const item = (id, element, station, seconds, order, extra = {}) => ({
  item_id: id,
  source_element_id: element,
  station_id: station,
  op_code: 'OP01',
  time_category: 'work',
  standard_time_s: seconds,
  station_order: order,
  op_order: order,
  parallel_group: null,
  wait_mode: null,
  operator_required: 0,
  ...extra,
});
const items = [
  item('i1', 'e1', 's1', 10, 1, { op_code: 'OP01' }),
  item('i2', 'e2', 's1', 6, 2, { op_code: 'OP02' }),
  item('i3', 'e3', 's2', 12, 1, { op_code: 'OP03' }),
  item('i4', 'e4', 's2', 4, 2, { op_code: 'OP04' }),
  item('i5', 'e5', 's3', 8, 1, { op_code: 'OP05' }),
  item('i6', 'e6', 's1', 5, 3, { parallel_group: 'g1', op_code: 'OP06' }),
  item('i7', 'e7', 's1', 3, 3, { parallel_group: 'g1', time_category: 'machine', op_code: 'OP07' }),
];
const keyOf = (row) => `src:${row.source_element_id}:${row.time_category ?? ''}`;
const stages = Object.fromEntries(items.map((row) => [keyOf(row), { e1: 1, e2: 1, e3: 2, e4: 3, e5: 3, e6: 1, e7: 1 }[row.source_element_id]]));
const baseline = Object.fromEntries(items.map((row) => [keyOf(row), row.station_id]));
const anchored_item_keys = ['src:e5:work'];
const input = {
  stations,
  operators,
  items,
  takt_s: 22,
  stages,
  anchored_item_keys,
  baseline_station_by_key: baseline,
  station_count: 3,
};

const result = generateFeasibleCandidates(input);
console.log('CANDIDATES', JSON.stringify(result.candidates.map((row) => ({
  key: row.candidate_key,
  feasible: row.feasible,
  stations: row.station_count,
  lower_bound_s: row.lower_bound_s,
  bottleneck_s: row.bottleneck_s,
  sx: row.smoothness_index,
  changed: row.changed_item_count,
  assignment: row.assignment.map((placement) => `${placement.item_key}@${placement.station_id}#${placement.station_order}`),
})), null, 2));
assert.equal(result.candidates.length, 3, '应产出三个候选');
assert.deepEqual(result.candidates.map((row) => row.candidate_key), ['balance-first', 'takt-first', 'minimal-change']);
assert.equal(result.lower_bound_s, 15, '下界 = max(最大作业 12, 总工时 45 / 3 = 15)');

const balance = result.candidates[0];
assert.equal(balance.feasible, true);
assert.equal(balance.station_count, 3);
assert.equal(balance.analysis.station_rows.length, 3);
assert.ok(balance.bottleneck_s <= 21, `平衡优先不应劣于基线瓶颈 21，实际 ${balance.bottleneck_s}`);
assert.equal(balance.changed_item_count > 0, true);

const takt = result.candidates[1];
assert.equal(takt.feasible, true, 'Takt 22 下三个工位应可行');
assert.equal(takt.station_count, 3);
assert.ok(takt.analysis.takt_load_pct <= 100);

const minimal = result.candidates[2];
assert.equal(minimal.feasible, true);
assert.ok(
  minimal.changed_item_count <= balance.changed_item_count,
  `改动最小候选的改动作业数 ${minimal.changed_item_count} 应不大于平衡优先 ${balance.changed_item_count}`,
);

// 路由阶段单调：前阶段工位序号不得晚于后阶段
const stationIndex = new Map(stations.map((row, index) => [row.station_id, index]));
const stageOf = (placement) => stages[placement.item_key];
for (const candidate of result.candidates) {
  const byStage = new Map();
  for (const placement of candidate.assignment) {
    const stage = stageOf(placement);
    byStage.set(stage, [...(byStage.get(stage) ?? []), stationIndex.get(placement.station_id)]);
  }
  const stageKeys = [...byStage.keys()].sort((a, b) => a - b);
  for (let index = 1; index < stageKeys.length; index += 1) {
    assert.ok(
      Math.max(...byStage.get(stageKeys[index - 1])) <= Math.min(...byStage.get(stageKeys[index])),
      `${candidate.candidate_key} 破坏了工艺路线阶段顺序`,
    );
  }
}

// 锚点保持在 s3
for (const candidate of result.candidates) {
  const anchor = candidate.assignment.find((row) => row.item_key === 'src:e5:work');
  assert.equal(anchor.station_id, 's3', `${candidate.candidate_key} 移动了锚点作业`);
}

// 并行组保持同站同阶段
for (const candidate of result.candidates) {
  const g1 = candidate.assignment.filter((row) => ['src:e6:work', 'src:e7:machine'].includes(row.item_key));
  assert.equal(g1.length, 2);
  assert.equal(g1[0].station_id, g1[1].station_id);
  assert.equal(g1[0].station_order, g1[1].station_order);
  assert.equal(g1[0].parallel_group, 'g1');
}

// 确定性：同输入两次结果完全一致
const again = generateFeasibleCandidates(input);
assert.deepEqual(again.candidates.map((row) => row.assignment), result.candidates.map((row) => row.assignment));

// 不可行：Takt 低于理论下界且需要增加工位（超出既有工位数）
const infeasible = generateFeasibleCandidates({ ...input, takt_s: 8 });
assert.equal(infeasible.feasible, false);
assert.equal(infeasible.candidates.length, 1);
assert.equal(infeasible.candidates[0].reason_code, 'station_capacity_exceeded');
assert.equal(infeasible.candidates[0].lower_bound_s, 12);

// 不可行：工位数不变但启发式结果仍超节拍
const overTakt = generateFeasibleCandidates({ ...input, takt_s: 16 });
assert.equal(overTakt.feasible, false);
assert.ok(overTakt.candidates.every((candidate) => candidate.reason_code === 'takt_not_met'));
assert.ok(overTakt.candidates.every((candidate) => candidate.analysis !== null), '不可行候选仍返回分析供评审');
assert.equal(overTakt.candidates[0].lower_bound_s, 15);

// 固定节拍模式缺 Takt
const missingTakt = generateFeasibleCandidates({ ...input, takt_s: null });
assert.equal(missingTakt.candidates[1].feasible, false);
assert.equal(missingTakt.candidates[1].reason_code, 'takt_missing');

console.log('PASS line-balance-plan-feasible: LPT + local improvement, 3 candidates, route monotonic, anchors, parallel blocks, determinism, infeasible reasons');
