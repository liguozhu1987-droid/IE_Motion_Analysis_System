const assert = require('node:assert/strict');
const {
  validateLineBalanceProposal,
  PROPOSAL_VIOLATION_CODES,
} = require('../dist/src/modules/line-balance-planning/plan-proposal-validator');
const {
  LINE_BALANCE_PROPOSAL_SCHEMA,
  PROPOSAL_LIMITS,
  OPERATION_TYPES,
  FORBIDDEN_OPERATION_FIELDS,
} = require('../dist/src/modules/line-balance-planning/plan-proposal.types');
const { analyzeLineBalancePlan } = require('../dist/src/modules/line-balance-planning/planning-engine');

const stations = [
  { station_id: 's1', station_code: 'S01', station_name: '上料', seq_no: 1 },
  { station_id: 's2', station_code: 'S02', station_name: '装配', seq_no: 2 },
  { station_id: 's3', station_code: 'S03', station_name: '焊接', seq_no: 3, operation_mode: 'machine_only' },
];
const operators = [
  { op_code: 'OP01', seq_no: 1, label: null },
  { op_code: 'OP02', seq_no: 2, label: null },
];
const item = (overrides) => ({
  item_id: 'i-x',
  station_id: 's1',
  op_code: 'OP01',
  time_category: 'work',
  standard_time_s: 10,
  station_order: 1,
  op_order: 1,
  parallel_group: null,
  wait_mode: null,
  operator_required: 0,
  ...overrides,
});
const items = [
  item({ item_id: 'i1', source_element_id: 'e1', station_id: 's1', standard_time_s: 10, station_order: 1, op_order: 1 }),
  item({ item_id: 'i2', source_element_id: 'e2', station_id: 's2', op_code: 'OP02', standard_time_s: 12, station_order: 1, op_order: 1 }),
  item({
    item_id: 'i3', source_element_id: 'e3', station_id: 's3', op_code: 'OP02', time_category: 'machine',
    standard_time_s: 8, station_order: 1, op_order: 1, station_operation_mode: 'machine_only',
  }),
  item({ item_id: 'i4', source_element_id: 'e4', station_id: 's1', standard_time_s: 0.01, station_order: 2, op_order: 2 }),
  item({ item_id: 'm1', station_id: 's1', standard_time_s: 2, station_order: 3, op_order: 3 }),
];
const elements = [
  { element_id: 'e1', station_id: 's1' },
  { element_id: 'e2', station_id: 's2' },
  { element_id: 'e3', station_id: 's3' },
  { element_id: 'e4', station_id: 's1' },
];
const expectations = [
  { element_id: 'e1', description: '上料', station_id: 's1', person_s: 10, machine_s: 0 },
  { element_id: 'e2', description: '装配', station_id: 's2', person_s: 12, machine_s: 0 },
  { element_id: 'e3', description: '焊接', station_id: 's3', person_s: 0, machine_s: 8 },
  { element_id: 'e4', description: '点胶', station_id: 's1', person_s: 0.01, machine_s: 0 },
];

const baselineAnalysis = analyzeLineBalancePlan(stations, operators, items, 60);
const context = (overrides = {}) => ({
  plan_id: 'plan-1',
  baseline_version_no: 3,
  stations,
  operators,
  items,
  takt_s: 60,
  elements,
  expectations,
  baseline_analysis: baselineAnalysis,
  ...overrides,
});
const proposal = (operations, overrides = {}) => ({
  proposal_id: 'p-1',
  plan_id: 'plan-1',
  baseline_version_no: 3,
  intent: 'reduce_bottleneck',
  operations,
  ...overrides,
});
const target = (stationId, order = 5, opCode = 'OP01') => ({
  station_id: stationId, op_code: opCode, station_order: order, op_order: order,
});
const codes = (result) => result.violations.map((row) => row.code);
const has = (result, code) => codes(result).includes(code);

// 协议与 schema 契约
assert.equal(OPERATION_TYPES.length, 10);
assert.ok(PROPOSAL_LIMITS.max_operations === 40);
assert.ok(LINE_BALANCE_PROPOSAL_SCHEMA.properties.operations.items.oneOf.length === 10);
assert.ok(FORBIDDEN_OPERATION_FIELDS.includes('standard_time_s'));

// 1. 合法搬移
const valid = validateLineBalanceProposal(
  proposal([{ type: 'move_item', item_key: 'src:e1:work', target: target('s1', 4) }]),
  context(),
);
assert.equal(valid.ok, true, `合法搬移应通过：${JSON.stringify(valid.violations)}`);
assert.ok(valid.scorecard, '提供 baseline_analysis 时应产出评分卡');
assert.ok(valid.scorecard.total >= 0 && valid.scorecard.reference_total > 0);
assert.equal(valid.scorecard.passed_gate, true);
assert.ok(valid.scorecard.dimensions.bottleneck.weight === 35);
assert.ok(valid.scorecard.dimensions.takt.weight === 20);
assert.ok(valid.scorecard.dimensions.smoothness.weight === 20);
assert.ok(valid.scorecard.dimensions.balance.weight === 15);
assert.ok(valid.scorecard.dimensions.change_cost.weight === 10);
assert.equal(valid.normalized_operations.length, 1);
assert.equal(valid.dropped_operations, 0);
assert.ok(valid.validation_trace.checked.includes('route-order'));

// 2. 工时字段
const timeField = validateLineBalanceProposal(
  proposal([{ type: 'move_item', item_key: 'src:e1:work', target: target('s1', 4), standard_time_s: 10 }]),
  context(),
);
assert.equal(timeField.ok, false);
assert.ok(has(timeField, PROPOSAL_VIOLATION_CODES.timeField));

// 3. 实体字段
const entityField = validateLineBalanceProposal(
  proposal([{ type: 'move_item', item_key: 'src:e1:work', target: target('s1', 4), status: 'published' }]),
  context(),
);
assert.equal(entityField.ok, false);
assert.ok(has(entityField, PROPOSAL_VIOLATION_CODES.entityField));

// 4. schema（非法 intent）
const badSchema = validateLineBalanceProposal(
  proposal([{ type: 'move_item', item_key: 'src:e1:work', target: target('s1', 4) }], { intent: 'unknown' }),
  context(),
);
assert.equal(badSchema.ok, false);
assert.ok(has(badSchema, PROPOSAL_VIOLATION_CODES.schema));

// 5. 引用不存在的作业
const badRef = validateLineBalanceProposal(
  proposal([{ type: 'move_item', item_key: 'src:missing:work', target: target('s1', 4) }]),
  context(),
);
assert.equal(badRef.ok, false);
assert.ok(has(badRef, PROPOSAL_VIOLATION_CODES.ref));

// 6. 跨来源合并
const mergeSource = validateLineBalanceProposal(
  proposal([{ type: 'merge_items', item_keys: ['src:e1:work', 'src:e2:work'], label: '合并' }]),
  context(),
);
assert.equal(mergeSource.ok, false);
assert.ok(has(mergeSource, PROPOSAL_VIOLATION_CODES.mergeSource));

// 7. 拆分粒度过细
const splitCount = validateLineBalanceProposal(
  proposal([{ type: 'split_item', item_key: 'src:e4:work', part_count: 2 }]),
  context(),
);
assert.equal(splitCount.ok, false);
assert.ok(has(splitCount, PROPOSAL_VIOLATION_CODES.splitCount));

// 8. 删除建议缺原因：丢弃操作但不阻断其余提案
const deleteNoReason = validateLineBalanceProposal(
  proposal([
    { type: 'remove_item', item_key: 'src:e1:work', reason_text: '   ' },
    { type: 'add_note', item_key: 'src:e1:work', note: '建议取消' },
  ]),
  context(),
);
assert.equal(deleteNoReason.ok, true);
assert.equal(deleteNoReason.dropped_operations, 1);
assert.ok(has(deleteNoReason, PROPOSAL_VIOLATION_CODES.deleteNoReason));
assert.equal(deleteNoReason.normalized_operations.length, 1);

// 9. 目标位置冲突：丢弃该搬移
const dupTarget = validateLineBalanceProposal(
  proposal([{ type: 'move_item', item_key: 'src:e1:work', target: target('s1', 3) }]),
  context(),
);
assert.equal(dupTarget.ok, true);
assert.equal(dupTarget.dropped_operations, 1);
assert.ok(has(dupTarget, PROPOSAL_VIOLATION_CODES.dupTarget));

// 10. 跨阶段倒置
const stageOrder = validateLineBalanceProposal(
  proposal([{ type: 'move_item', item_key: 'src:e1:work', target: target('s3', 5) }]),
  context(),
);
assert.equal(stageOrder.ok, false);
assert.ok(has(stageOrder, PROPOSAL_VIOLATION_CODES.routeStageOrder));

// 11. 锚点（纯设备工位）被移动
const anchorMoved = validateLineBalanceProposal(
  proposal([{ type: 'move_item', item_key: 'src:e3:machine', target: target('s1', 5, 'OP02') }]),
  context(),
);
assert.equal(anchorMoved.ok, false);
assert.ok(has(anchorMoved, PROPOSAL_VIOLATION_CODES.routeAnchorMoved));

// 12. 工时守恒（来源期望被篡改）
const conservation = validateLineBalanceProposal(
  proposal([{ type: 'move_item', item_key: 'src:e1:work', target: target('s1', 4) }]),
  context({
    expectations: expectations.map((row) => (row.element_id === 'e1' ? { ...row, person_s: 11 } : row)),
  }),
);
assert.equal(conservation.ok, false);
assert.ok(has(conservation, PROPOSAL_VIOLATION_CODES.timeConservation));

// 13. 超节拍
const overTakt = validateLineBalanceProposal(
  proposal([{ type: 'move_item', item_key: 'src:e1:work', target: target('s1', 4) }]),
  context({ takt_s: 11 }),
);
assert.equal(overTakt.ok, false);
assert.ok(has(overTakt, PROPOSAL_VIOLATION_CODES.overTakt));

// 14. 引擎并发冲突（同 OP 同阶段、不同并行组）
const conflictItems = [
  item({ item_id: 'c1', source_element_id: 'e1', station_id: 's1', station_order: 1, parallel_group: 'g1' }),
  item({ item_id: 'c2', source_element_id: 'e2', station_id: 's1', station_order: 1, parallel_group: 'g2' }),
];
const conflict = validateLineBalanceProposal(
  proposal([{ type: 'add_note', note: '仅记录' }]),
  context({ items: conflictItems, elements, expectations: [], takt_s: 60 }),
);
assert.equal(conflict.ok, false);
assert.ok(has(conflict, PROPOSAL_VIOLATION_CODES.operatorParallelConflict));

// 15. 窗口越界仅提示（flag），不单独阻断
const windowFlag = validateLineBalanceProposal(
  proposal([{ type: 'move_item', item_key: 'src:e3:machine', target: target('s2', 5, 'OP02') }]),
  context({ windows: { e3: ['s3'] } }),
);
assert.ok(windowFlag.violations.some((row) => row.code === PROPOSAL_VIOLATION_CODES.routeWindow && row.severity === 'flag'));

// 16. 提案规模超限
const tooMany = validateLineBalanceProposal(
  proposal(Array.from({ length: 41 }, () => ({
    type: 'move_item', item_key: 'src:e1:work', target: target('s1', 4),
  }))),
  context(),
);
assert.equal(tooMany.ok, false);
assert.ok(has(tooMany, PROPOSAL_VIOLATION_CODES.schema) || has(tooMany, PROPOSAL_VIOLATION_CODES.proposalBudget));

// 17. objective-regression：只有改动成本、没有指标改善 → 软提示（flag），不阻断
const regression = validateLineBalanceProposal(
  proposal([{ type: 'reorder_station', station_id: 's1', ordered_item_keys: ['src:e1:work', 'src:e4:work', 'id:m1'] }]),
  context(),
);
assert.equal(regression.ok, true, `objective-regression 不应阻断：${JSON.stringify(regression.violations)}`);
const regressionFlag = regression.violations.find((row) => row.code === 'objective-regression');
assert.ok(regressionFlag, '评分低于基线参照时应给出 objective-regression');
assert.equal(regressionFlag.severity, 'flag');
assert.ok(regression.scorecard.total < regression.scorecard.reference_total);
assert.match(regressionFlag.message, /默认不勾选/);

// 18. 显式优先图：边满足时不再按来源阶段拦截（同一提案在无图时报 route-stage-order）
const routeGraph = {
  nodes: [
    { node_id: 'n1', stage_no: 1, name: '上料', source_element_id: 'e1' },
    { node_id: 'n2', stage_no: 2, name: '装配', source_element_id: 'e2' },
    { node_id: 'n3', stage_no: 3, name: '焊接', source_element_id: 'e3' },
    { node_id: 'n4', stage_no: 1, name: '点胶', source_element_id: 'e4' },
  ],
  edges: [{ from_node_id: 'n3', to_node_id: 'n4' }],
};
const moveE4 = proposal([{ type: 'move_item', item_key: 'src:e4:work', target: target('s3', 5) }]);
const withoutGraph = validateLineBalanceProposal(moveE4, context());
assert.ok(has(withoutGraph, PROPOSAL_VIOLATION_CODES.routeStageOrder), '无显式边时应按阶段序拦截');
const withGraph = validateLineBalanceProposal(moveE4, context({ graph: routeGraph }));
assert.equal(withGraph.ok, true, `边满足时不应按阶段序拦截：${JSON.stringify(withGraph.violations)}`);
assert.ok(!has(withGraph, PROPOSAL_VIOLATION_CODES.routeStageOrder));

// 19. 显式优先图：边被违反时阻断（同排布在无图时合法）
const reversedGraph = { nodes: routeGraph.nodes, edges: [{ from_node_id: 'n2', to_node_id: 'n1' }] };
const edgeOrder = validateLineBalanceProposal(
  proposal([{ type: 'add_note', note: '仅记录' }]),
  context({ graph: reversedGraph }),
);
assert.equal(edgeOrder.ok, false);
assert.ok(has(edgeOrder, PROPOSAL_VIOLATION_CODES.routeEdgeOrder));

// 20. 显式优先图成环：阻断并提示先修正路线边
const cycleGraph = {
  nodes: routeGraph.nodes,
  edges: [
    { from_node_id: 'n1', to_node_id: 'n2' },
    { from_node_id: 'n2', to_node_id: 'n1' },
  ],
};
const edgeCycle = validateLineBalanceProposal(
  proposal([{ type: 'add_note', note: '仅记录' }]),
  context({ graph: cycleGraph }),
);
assert.equal(edgeCycle.ok, false);
assert.ok(has(edgeCycle, PROPOSAL_VIOLATION_CODES.routeEdgeCycle));
assert.ok(!has(edgeCycle, PROPOSAL_VIOLATION_CODES.routeEdgeOrder));

// 21. 窗口越界在显式优先图下仍只提示（flag）
const windowWithGraph = validateLineBalanceProposal(
  proposal([{ type: 'move_item', item_key: 'src:e4:work', target: target('s2', 6) }]),
  context({ graph: routeGraph, windows: { e4: ['s1'] } }),
);
assert.ok(windowWithGraph.violations.some((row) => (
  row.code === PROPOSAL_VIOLATION_CODES.routeWindow && row.severity === 'flag'
)), '窗口越界应为 flag');

console.log('PASS line-balance-plan-proposal: protocol, forbidden fields, refs/ECRS ops, route/anchor/window, conservation, takt, engine conflicts, explicit route graph');
