const assert = require('node:assert/strict');
const {
  DEFAULT_ROUTE_RULE,
  evaluatePlanningConstraints,
  normalizeRouteGraph,
  normalizeRouteRule,
  validateRouteOrder,
  validateTaktFeasibility,
  validateTimeConservation,
} = require('../dist/src/modules/line-balance-planning/plan-constraints');

const stations = [
  { station_id: 'st-a', seq_no: 1, station_code: 'A01', station_name: '预装', operation_mode: 'person_only' },
  { station_id: 'st-b', seq_no: 2, station_code: 'B01', station_name: '装配', operation_mode: 'person_only' },
  { station_id: 'st-c', seq_no: 3, station_code: 'C01', station_name: '焊接', operation_mode: 'machine_only' },
  { station_id: 'st-d', seq_no: 4, station_code: 'D01', station_name: '检测', operation_mode: 'person_only' },
];

const elements = [
  { element_id: 'e1', station_id: 'st-a', type: '装配' },
  { element_id: 'e2', station_id: 'st-b', type: '锁付' },
  { element_id: 'e3', station_id: 'st-c', type: '机器自动' },
  { element_id: 'e4', station_id: 'st-d', type: '检测' },
];

let seq = 0;
function item(id, stationId, sourceElementId, stationOrder = ++seq, timeCategory = 'work', seconds = 10) {
  return {
    item_id: id,
    station_id: stationId,
    station_order: stationOrder,
    op_order: stationOrder,
    time_category: timeCategory,
    standard_time_s: seconds,
    source_element_id: sourceElementId,
  };
}

const codes = (issues) => issues.map((issue) => issue.code);

// 1) 合法再平衡：把阶段 2 的作业前移到阶段 1 的工位，只要不越过其后的阶段即可。
{
  const items = [
    item('i1', 'st-a', 'e1', 1),
    item('i2', 'st-a', 'e2', 2),
    item('i3', 'st-c', 'e3', 1, 'machine', 20),
    item('i4', 'st-d', 'e4', 1),
  ];
  const issues = validateRouteOrder({ stations, elements, items });
  assert.deepEqual(issues, [], '同站/前移再平衡不应报工艺路线违规');
  console.log('PASS 合法再平衡不误报');
}

// 2) 跨工位顺序倒置：阶段 4 的作业被排到阶段 3 之前。
{
  const items = [
    item('i1', 'st-a', 'e1', 1),
    item('i2', 'st-b', 'e2', 1),
    item('i3', 'st-c', 'e3', 1, 'machine', 20),
    item('i4', 'st-b', 'e4', 2),
  ];
  const issues = validateRouteOrder({ stations, elements, items });
  assert.ok(codes(issues).includes('route-stage-order'), '应报跨工位工艺路线违规');
  assert.ok(issues.some((issue) => issue.item_ids.includes('i3')), '违规应定位到后工序被前移的作业');
  console.log('PASS 跨工位顺序倒置被拦截', `（${issues[0].message}）`);
}

// 3) 锚点：纯设备工位的作业不得移出固定工位。
{
  const items = [
    item('i1', 'st-a', 'e1', 1),
    item('i3', 'st-a', 'e3', 2, 'machine', 20),
    item('i4', 'st-d', 'e4', 1),
  ];
  const issues = validateRouteOrder({ stations, elements, items });
  assert.ok(codes(issues).includes('route-anchor-moved'), '设备工位作业被移动应报锚点违规');
  console.log('PASS 关键工序锚点被移动时拦截');
}

// 4) 规则可追加锚点类型。
{
  const rule = normalizeRouteRule({ anchor_types: ['锁付'], anchor_element_ids: [], anchor_machine_only_station: true });
  const items = [
    item('i1', 'st-a', 'e1', 1),
    item('i2', 'st-d', 'e2', 1),
  ];
  const issues = validateRouteOrder({ stations, elements, items, rule });
  assert.ok(codes(issues).includes('route-anchor-moved'), '规则声明的锚点类型应生效');
  console.log('PASS 规则声明的锚点类型生效');
}

// 5) 规则缺省与畸形输入回落默认值。
{
  assert.deepEqual(normalizeRouteRule(undefined), DEFAULT_ROUTE_RULE);
  const parsed = normalizeRouteRule({ anchor_types: ['焊接', 42], anchor_element_ids: 'bad', anchor_machine_only_station: false });
  assert.deepEqual(parsed.anchorTypes, ['焊接']);
  assert.deepEqual(parsed.anchorElementIds, []);
  assert.equal(parsed.anchorMachineOnlyStation, false);
  console.log('PASS 规则解析容错');
}

// 6) 手工新增作业（无来源要素）不参与工艺路线判定，避免误报。
{
  const items = [item('m1', 'st-a', null, 1), item('i4', 'st-d', 'e4', 1)];
  assert.deepEqual(validateRouteOrder({ stations, elements, items }), []);
  console.log('PASS 手工新增作业不参与路线判定');
}

const expectations = [
  { element_id: 'e1', description: '预装螺栓', station_id: 'st-a', person_s: 10, machine_s: 0 },
  { element_id: 'e2', description: '锁付', station_id: 'st-b', person_s: 12, machine_s: 0 },
  { element_id: 'e3', description: '焊接设备运行', station_id: 'st-c', person_s: 0, machine_s: 20 },
];

// 7) 工时守恒：相等放行（含拆分后合计）。
{
  const items = [
    item('i1', 'st-a', 'e1', 1, 'work', 4),
    item('i2', 'st-a', 'e1', 2, 'work', 6),
    item('i3', 'st-b', 'e2', 1, 'work', 12),
    item('i4', 'st-c', 'e3', 1, 'machine', 20),
  ];
  assert.deepEqual(validateTimeConservation({ items, expectations }), []);
  console.log('PASS 拆分后工时合计与来源一致时放行');
}

// 8) 工时守恒：凭空增加工时被拦截。
{
  const items = [item('i1', 'st-a', 'e1', 1, 'work', 13)];
  const issues = validateTimeConservation({ items, expectations });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].code, 'time-conservation');
  assert.match(issues[0].message, /不守恒/);
  console.log('PASS 凭空增加工时被拦截');
}

// 9) 工时守恒：静默缩短工时被拦截。
{
  const items = [item('i1', 'st-a', 'e1', 1, 'work', 7)];
  const issues = validateTimeConservation({ items, expectations });
  assert.equal(issues.length, 1);
  console.log('PASS 静默缩短工时被拦截');
}

// 10) 整项删除（已留痕）放行；设备工时被改小同样拦截。
{
  assert.deepEqual(validateTimeConservation({
    items: [item('i1', 'st-a', 'e1', 1, 'work', 10)],
    expectations,
  }), []);
  const shrinkMachine = validateTimeConservation({
    items: [item('i4', 'st-c', 'e3', 1, 'machine', 5)],
    expectations,
  });
  assert.equal(shrinkMachine.length, 1);
  assert.ok(shrinkMachine[0].item_ids.includes('i4'));
  console.log('PASS 整项删除放行且设备工时改写被拦截');
}

// 11) 节拍门禁。
{
  assert.equal(validateTaktFeasibility({ takt_s: 40, line_bottleneck_s: 38 }).length, 0);
  const over = validateTaktFeasibility({ takt_s: 40, line_bottleneck_s: 45 });
  assert.equal(over[0].code, 'over-takt');
  assert.match(over[0].message, /112\.5%/);
  assert.equal(validateTaktFeasibility({ takt_s: null, line_bottleneck_s: 45 }).length, 0);
  console.log('PASS 节拍门禁仅在有 Takt 时生效');
}

// 12) 集成入口：三类约束合并返回，违规不重复。
{
  const items = [
    item('i1', 'st-a', 'e1', 1, 'work', 13),
    item('i2', 'st-b', 'e2', 1, 'work', 12),
    item('i4', 'st-b', 'e4', 2, 'work', 10),
    item('i3', 'st-d', 'e3', 1, 'machine', 20),
  ];
  const issues = evaluatePlanningConstraints({
    stations,
    elements,
    items,
    expectations,
    takt_s: 30,
    line_bottleneck_s: 45,
  });
  const found = codes(issues);
  assert.ok(found.includes('route-stage-order'), '集成入口应包含工艺路线违规');
  assert.ok(found.includes('route-anchor-moved'), '集成入口应包含锚点违规');
  assert.ok(found.includes('time-conservation'), '集成入口应包含工时守恒违规');
  assert.ok(found.includes('over-takt'), '集成入口应包含节拍违规');
  assert.equal(new Set(found.filter((code) => code === 'over-takt')).size, found.filter((code) => code === 'over-takt').length);
  console.log('PASS 集成入口合并三类约束');
}

// ---- E 批：显式优先图（边优先于阶段序，缺边回落阶段序）----

const graphStations = [
  { station_id: 'g1', seq_no: 1, station_code: 'G1', station_name: '上料', operation_mode: 'person_only' },
  { station_id: 'g2', seq_no: 2, station_code: 'G2', station_name: '装配', operation_mode: 'person_only' },
  { station_id: 'g3', seq_no: 3, station_code: 'G3', station_name: '检测', operation_mode: 'person_only' },
];
const graphElements = [
  { element_id: 'ge1', station_id: 'g1' },
  { element_id: 'ge2', station_id: 'g2' },
  { element_id: 'ge3', station_id: 'g3' },
];
const graphNodes = [
  { node_id: 'n1', stage_no: 1, name: '上料', source_element_id: 'ge1' },
  { node_id: 'n2', stage_no: 2, name: '装配', source_element_id: 'ge2' },
  { node_id: 'n3', stage_no: 3, name: '检测', source_element_id: 'ge3' },
];
const graph = (edges, nodes = graphNodes) => ({ nodes, edges });

// 13) 显式边优先于阶段序：边允许的调序不再按来源阶段拦截。
{
  const items = [
    item('i3', 'g2', 'ge3', 1),
    item('i2', 'g3', 'ge2', 1),
  ];
  assert.ok(codes(validateRouteOrder({ stations: graphStations, elements: graphElements, items }))
    .includes('route-stage-order'), '无显式边时应按阶段序拦截');
  const withEdges = validateRouteOrder({
    stations: graphStations,
    elements: graphElements,
    items,
    graph: graph([{ from_node_id: 'n3', to_node_id: 'n2' }]),
  });
  assert.deepEqual(withEdges, [], '显式边满足时应放行，不再套用阶段序');
  console.log('PASS 显式前置边优先于阶段序');
}

// 14) 显式边被违反：阶段序合法也拦截。
{
  const items = [
    item('i1', 'g1', 'ge1', 1),
    item('i2', 'g2', 'ge2', 1),
  ];
  assert.deepEqual(validateRouteOrder({ stations: graphStations, elements: graphElements, items }), [],
    '无显式边时该排布合法');
  const withEdges = validateRouteOrder({
    stations: graphStations,
    elements: graphElements,
    items,
    graph: graph([{ from_node_id: 'n2', to_node_id: 'n1' }]),
  });
  assert.ok(codes(withEdges).includes('route-edge-order'), '违反显式前置边应报 route-edge-order');
  assert.match(withEdges[0].message, /显式前置边被违反/);
  console.log('PASS 违反显式前置边被拦截', `（${withEdges[0].message}）`);
}

// 15) 环检测：成环时不判定先后，直接报告环。
{
  const items = [
    item('i1', 'g1', 'ge1', 1),
    item('i2', 'g2', 'ge2', 1),
  ];
  const issues = validateRouteOrder({
    stations: graphStations,
    elements: graphElements,
    items,
    graph: graph([
      { from_node_id: 'n1', to_node_id: 'n2' },
      { from_node_id: 'n2', to_node_id: 'n1' },
    ]),
  });
  assert.deepEqual(codes(issues), ['route-edge-cycle'], '成环时只报环，不再叠加顺序违规');
  assert.match(issues[0].message, /存在环/);
  console.log('PASS 显式前置图环检测');
}

// 16) 节点 anchor：锚定节点离开来源工位被拦截。
{
  const items = [item('i1', 'g2', 'ge1', 1)];
  const anchored = graph([], graphNodes.map((node) => (node.node_id === 'n1' ? { ...node, anchor: true } : node)));
  const issues = validateRouteOrder({ stations: graphStations, elements: graphElements, items, graph: anchored });
  assert.deepEqual(codes(issues), ['route-anchor-moved'], '节点 anchor 应视为不可移动');
  console.log('PASS 节点 anchor 生效');
}

// 17) 残缺边（端点缺失）忽略并回落阶段序。
{
  const items = [
    item('i2', 'g1', 'ge2', 1),
    item('i1', 'g2', 'ge1', 1),
  ];
  assert.equal(normalizeRouteGraph(graphNodes, [{ from_node_id: 'ghost', to_node_id: 'n1' }]).edges.length, 0,
    '端点缺失的边应被丢弃');
  const issues = validateRouteOrder({
    stations: graphStations,
    elements: graphElements,
    items,
    graph: graph([{ from_node_id: 'ghost', to_node_id: 'n1' }]),
  });
  assert.ok(codes(issues).includes('route-stage-order'), '无边可用时应回落阶段序规则');
  console.log('PASS 残缺边回落阶段序');
}

// 18) 规则解析：window 与优先图可来自规则 JSON，缺省为空。
{
  assert.deepEqual(normalizeRouteRule(undefined).graph, { nodes: [], edges: [] });
  assert.deepEqual(normalizeRouteRule(undefined).window, {});
  const parsed = normalizeRouteRule({
    window: { ge1: ['g1', 'g2'], ge_bad: 'g1' },
    route_nodes: graphNodes,
    route_edges: [{ from_node_id: 'n1', to_node_id: 'n2' }, { from_node_id: 'n2', to_node_id: 'n3' }],
  });
  assert.deepEqual(parsed.window, { ge1: ['g1', 'g2'] });
  assert.equal(parsed.graph.nodes.length, 3);
  assert.equal(parsed.graph.edges.length, 2);
  console.log('PASS 规则解析 window / 优先图');
}

console.log('\nline-balance-plan-constraints: ALL PASS');
