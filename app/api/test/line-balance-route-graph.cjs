const assert = require('node:assert/strict');
const {
  validateRouteOrder,
} = require('../dist/src/modules/line-balance-planning/plan-constraints');
const {
  deriveRouteGraph, findRouteCycle, routeStageEdgeId, routeStageNodeId,
} = require('../dist/src/modules/line-balance-planning/route-graph-derive');
const {
  LineBalanceRouteGraphService,
} = require('../dist/src/modules/line-balance-planning/line-balance-route-graph.service');

// ---- 1) 反推：同 seq_no 合并为阶段节点，相邻阶段生成 hard 边，同阶段内不建边 ----
const stations = [
  { station_id: 's1', seq_no: 1, station_code: 'A01', station_name: '上料' },
  { station_id: 's2', seq_no: 2, station_code: 'B01', station_name: '装配' },
  { station_id: 's2b', seq_no: 2, station_code: 'B02', station_name: '锁付' },
  { station_id: 's3', seq_no: 3, station_code: 'C01', station_name: '检测' },
];
const derived = deriveRouteGraph('task-1', stations);
{
  assert.equal(derived.nodes.length, 3, '三个不同 seq_no 应生成三个阶段节点');
  assert.deepEqual(derived.nodes.map((node) => node.stage_no), [1, 2, 3]);
  assert.match(derived.nodes[1].name, /阶段2/);
  assert.match(derived.nodes[1].name, /B01\/B02/);
  assert.equal(derived.nodes.every((node) => node.anchor === false), true, '反推节点默认不锚定');
  assert.equal(derived.nodes.every((node) => node.source_element_id === null), true, '阶段节点不绑定单个来源动作');
  assert.deepEqual(derived.stages.map((stage) => stage.station_ids), [['s1'], ['s2', 's2b'], ['s3']]);

  assert.equal(derived.edges.length, 2, '三个相邻阶段应有两条硬边');
  assert.equal(derived.edges.every((edge) => edge.kind === 'hard'), true);
  assert.deepEqual(derived.edges.map((edge) => [edge.from_node_id, edge.to_node_id]), [
    [routeStageNodeId('task-1', 1), routeStageNodeId('task-1', 2)],
    [routeStageNodeId('task-1', 2), routeStageNodeId('task-1', 3)],
  ], '同阶段（s2/s2b）之间不得生成顺序边');
  assert.equal(new Set([...derived.nodes.map((node) => node.node_id),
    ...derived.edges.map((edge) => edge.edge_id)]).size, 5, '节点/边 ID 不得重复');
  assert.equal(derived.nodes.concat(derived.edges.map((edge) => ({ node_id: edge.edge_id })))
    .every((row) => row.node_id.length <= 36), true, 'ID 必须落在 NVARCHAR(36) 内');

  const again = deriveRouteGraph('task-1', stations);
  assert.deepEqual(again, derived, '重复反推必须幂等（ID 稳定）');
  assert.notEqual(routeStageNodeId('task-1', 1), routeStageNodeId('task-2', 1), '不同任务的节点 ID 必须不同');
  assert.ok(routeStageEdgeId('task-1', 1, 2).length <= 36);
  console.log('PASS 反推按 seq_no 生成阶段节点与相邻硬边');
}

// ---- 2) 无工位返回空图（调用方回落阶段序） ----
{
  const empty = deriveRouteGraph('task-1', []);
  assert.deepEqual(empty.nodes, []);
  assert.deepEqual(empty.edges, []);
  assert.deepEqual(empty.stages, []);
  console.log('PASS 无工位时反推为空图');
}

// ---- 3) 库图优先于阶段序：断边 + 加反向边后允许与阶段序不同的顺序 ----
const routeStations = [
  { station_id: 'g1', seq_no: 1, station_code: 'G1', station_name: '上料', operation_mode: 'person_only' },
  { station_id: 'g2', seq_no: 2, station_code: 'G2', station_name: '装配', operation_mode: 'person_only' },
  { station_id: 'g3', seq_no: 3, station_code: 'G3', station_name: '检测', operation_mode: 'person_only' },
];
const routeElements = [
  { element_id: 'ge1', station_id: 'g1' },
  { element_id: 'ge2', station_id: 'g2' },
  { element_id: 'ge3', station_id: 'g3' },
];
const graph = deriveRouteGraph('task-9', routeStations);
const item = (id, stationId, sourceElementId, stationOrder) => ({
  item_id: id,
  station_id: stationId,
  station_order: stationOrder,
  op_order: stationOrder,
  time_category: 'work',
  standard_time_s: 10,
  source_element_id: sourceElementId,
});
const codes = (issues) => issues.map((issue) => issue.code);
const stageNode = (stage) => routeStageNodeId('task-9', stage);
const withoutEdge = (source, edges) => edges.filter((edge) => !(edge.from_node_id === source.from && edge.to_node_id === source.to));
{
  const items = [
    item('i2', 'g1', 'ge2', 1),
    item('i1', 'g2', 'ge1', 1),
  ];
  assert.ok(codes(validateRouteOrder({ stations: routeStations, elements: routeElements, items }))
    .includes('route-stage-order'), '无库图时按阶段序拦截阶段 2 被排到阶段 1 之前');
  assert.ok(codes(validateRouteOrder({ stations: routeStations, elements: routeElements, items, graph }))
    .includes('route-edge-order'), '反推图 n1→n2 同样拦截该排布');

  const reversed = {
    nodes: graph.nodes,
    edges: [
      ...withoutEdge({ from: stageNode(1), to: stageNode(2) }, graph.edges),
      { from_node_id: stageNode(2), to_node_id: stageNode(1), kind: 'hard' },
    ],
  };
  assert.deepEqual(codes(validateRouteOrder({
    stations: routeStations, elements: routeElements, items, graph: reversed,
  })).filter((code) => code.startsWith('route-')), [],
  '库图断掉 n1→n2 并加 n2→n1 后，该排布按库图放行，不再套用阶段序');
  console.log('PASS 库图优先于阶段序，断边加边可表达不同顺序');
}

// ---- 4) 库图反向边被违反：阶段序合法也拦截 ----
{
  const items = [
    item('i1', 'g1', 'ge1', 1),
    item('i2', 'g2', 'ge2', 1),
  ];
  assert.deepEqual(codes(validateRouteOrder({ stations: routeStations, elements: routeElements, items })),
    [], '无库图时该排布符合阶段序');
  const reversed = {
    nodes: graph.nodes,
    edges: [
      ...withoutEdge({ from: stageNode(1), to: stageNode(2) }, graph.edges),
      { from_node_id: stageNode(2), to_node_id: stageNode(1), kind: 'hard' },
    ],
  };
  const found = codes(validateRouteOrder({
    stations: routeStations, elements: routeElements, items, graph: reversed,
  }));
  assert.ok(found.includes('route-edge-order'), '库图 n2→n1 被违反时应拦截');
  assert.equal(found.includes('route-stage-order'), false, '有边时不再回落阶段序');
  console.log('PASS 阶段节点按来源阶段匹配，库图反向边被违反时拦截');
}

// ---- 5) 断边后判定变化 ----
{
  const items = [
    item('i1', 'g2', 'ge1', 1),
    item('i2', 'g1', 'ge2', 1),
  ];
  const broken = { nodes: graph.nodes, edges: withoutEdge({ from: stageNode(1), to: stageNode(2) }, graph.edges) };
  const found = codes(validateRouteOrder({
    stations: routeStations, elements: routeElements, items, graph: broken,
  }));
  assert.deepEqual(found.filter((code) => code.startsWith('route-')), [],
    '断掉 n1→n2 后同一排布不再被判违规（其余边仍存在，不回落阶段序）');
  console.log('PASS 断边后判定结果随之变化');
}

// ---- 6) 无库图回落阶段序；手工作业仍不参与路线判定 ----
{
  const items = [item('i2', 'g1', 'ge2', 1), item('i1', 'g2', 'ge1', 1)];
  const found = codes(validateRouteOrder({ stations: routeStations, elements: routeElements, items }));
  assert.ok(found.includes('route-stage-order'), '无图时回落阶段序');
  const manual = validateRouteOrder({
    stations: routeStations, elements: routeElements, items: [item('m1', 'g1', null, 1)], graph,
  });
  assert.deepEqual(manual, [], '手工新增作业不参与阶段节点匹配');
  console.log('PASS 无图回落阶段序且手工作业豁免');
}

// ---- 7) 环检测：反推图无环，新增回边形成环 ----
{
  assert.deepEqual(findRouteCycle(graph.nodes, graph.edges), [], '反推图必须无环');
  const cycle = findRouteCycle(graph.nodes, [
    ...graph.edges,
    { from_node_id: routeStageNodeId('task-9', 3), to_node_id: routeStageNodeId('task-9', 1) },
  ]);
  assert.deepEqual(cycle, [stageNode(1), stageNode(2), stageNode(3)].sort(),
    '回边应被识别为环，供新增边时拒绝');
  console.log('PASS 环检测识别新增回边');
}

// ---- 8) 服务读取库图：按 (tenant_id, task_id) 取数，库图覆盖规则 JSON ----
(async () => {
  const nodeRows = [
    { node_id: 'n1', stage_no: 1, name: '阶段1', anchor: 0, source_element_id: null, note: null },
    { node_id: 'n2', stage_no: 2, name: '阶段2', anchor: 1, source_element_id: null, note: null },
  ];
  const edgeRows = [{ edge_id: 'e-1', from_node_id: 'n1', to_node_id: 'n2', kind: 'hard' }];
  const calls = [];
  const fakeDs = {
    getRepository: (entity) => ({
      find: async (options) => {
        calls.push({ entity: entity.name, where: options.where });
        return entity.name === 'LineBalanceRouteNode' ? nodeRows : edgeRows;
      },
    }),
  };
  const service = new LineBalanceRouteGraphService(fakeDs);
  const loaded = await service.loadGraph('task-1', 'tenant-1');
  assert.equal(loaded.nodes.length, 2);
  assert.equal(loaded.nodes[1].anchor, true, '库中 anchor=1 应还原为锚定节点');
  assert.equal(loaded.edges.length, 1);
  assert.equal(calls.length, 2, '节点与边各查一次');
  assert.equal(calls.every((call) => call.where.task_id === 'task-1' && call.where.tenant_id === 'tenant-1'), true,
    '读图必须带 tenant_id + task_id 隔离条件');

  const rule = {
    anchorTypes: [], anchorElementIds: [], anchorMachineOnlyStation: true, window: {},
    graph: { nodes: [{ node_id: 'rule-node', stage_no: 1, name: '规则节点' }], edges: [] },
  };
  const merged = await service.applyToRule('task-1', 'tenant-1', rule);
  assert.deepEqual(merged.graph, loaded, '有库图时必须覆盖规则 JSON 的图');
  assert.equal(merged.window, rule.window, '窗口仍取规则 JSON');
  console.log('PASS 服务从库读图并覆盖规则图');

  const emptyDs = {
    getRepository: (entity) => ({ find: async () => (entity.name === 'LineBalanceRouteNode' ? [] : []) }),
  };
  const emptyService = new LineBalanceRouteGraphService(emptyDs);
  const untouched = await emptyService.applyToRule('task-1', 'tenant-1', rule);
  assert.equal(untouched, rule, '无库图时原样返回规则，既有行为不变');
  assert.deepEqual(await emptyService.loadGraph('task-1', 'tenant-1'), { nodes: [], edges: [] });
  console.log('PASS 无库图回落规则 JSON');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
