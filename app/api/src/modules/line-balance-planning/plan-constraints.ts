/**
 * 线平衡规划的工艺路线与工时守恒约束（P0）。
 *
 * 纯函数：来源快照与方案行由调用方注入，不访问数据库，可被测试直接 require。
 *
 * 约束口径（免 DDL，全部由现有数据派生）：
 *  1. 工艺路线阶段 = 来源工位在任务中的顺序（`t_task_station.seq_no`）。同一阶段内允许重排与并行。
 *  2. 跨阶段禁止「后工序作业排到前工序之前的工位」，即任何两行作业若来源阶段 a < b，
 *     则计划中的工位顺序必须满足 station(a) <= station(b)。
 *  3. 锚点作业不得离开来源工位：纯设备工位（受设备位置约束）默认锚定，
 *     另可由规则 `line_balance_route` 的 anchor_types / anchor_element_ids 追加。
 *  4. 工时守恒：同一来源动作的计划工时合计必须等于来源标准时间（默认 ±0.01s）；
 *     整项删除（保存时已强制填写原因并写审计）视为有意取消，不报违规。
 *  5. 节拍门禁：客户 Takt 已确认时，全线瓶颈不得超过 Takt。
 *  6. 显式优先图（E 批）：存在显式前置边时，工序先后按边判定（含环检测），不再按阶段序；
 *     无边（或边端点不在节点表内）时回落第 1~2 条阶段序规则，保证既有方案行为不变。
 *     图可由服务层从 `t_line_balance_route_node/edge` 读取（库图优先于规则 JSON），
 *     也可由 `t_task_station.seq_no` 反推：阶段节点按 `stage_no` 匹配来源阶段，同阶段内不建顺序边。
 *     节点 `anchor` 与规则窗口见 `RouteNode` / `RouteRuleConfig.window`。
 */
import type { PlanTimeCategory } from '../../entities/line-balance-plan-item.entity';

export interface ConstraintStation {
  station_id: string;
  seq_no: number;
  station_code?: string | null;
  station_name?: string | null;
  operation_mode?: string | null;
}

export interface ConstraintElement {
  element_id: string;
  station_id: string;
  type?: string | null;
}

export interface ConstraintItem {
  item_id: string;
  station_id: string;
  station_order: number;
  op_order: number;
  time_category: PlanTimeCategory | null;
  standard_time_s: number;
  source_element_id?: string | null;
  /** 显式优先图节点（DDL 待授权）；未回填时按 source_element_id 反查节点 */
  route_node_id?: string | null;
}

/** 显式优先图节点：对应 `t_line_balance_route_node` 的列口径（库图由 `LineBalanceRouteGraphService` 读取）。 */
export interface RouteNode {
  node_id: string;
  stage_no: number;
  name?: string | null;
  anchor?: boolean;
  source_element_id?: string | null;
}

/** 显式前置边：对应 `t_line_balance_route_edge` 的列口径（库图优先于规则 JSON）。 */
export interface RouteEdge {
  edge_id?: string | null;
  from_node_id: string;
  to_node_id: string;
  kind?: string | null;
}

export interface RouteGraph {
  nodes: RouteNode[];
  edges: RouteEdge[];
}

export const EMPTY_ROUTE_GRAPH: RouteGraph = { nodes: [], edges: [] };

export interface PlanningConstraintIssue {
  code: string;
  item_ids: string[];
  message: string;
}

export interface SourceTimeExpectation {
  element_id: string;
  description: string;
  station_id: string;
  /** 人员侧（Work + Walk + Wait）每件标准时间 */
  person_s: number;
  /** 设备自主运行每件时间；无有效设备区间为 0 */
  machine_s: number;
}

export interface RouteRuleConfig {
  anchorTypes: string[];
  anchorElementIds: string[];
  anchorMachineOnlyStation: boolean;
  /** 来源动作可移动窗口：source_element_id → 允许的 station_id（规则键 line_balance_route.window） */
  window: Record<string, string[]>;
  /** 显式优先图（规则键 route_nodes / route_edges）；为空时回落阶段序 */
  graph: RouteGraph;
}

export const DEFAULT_ROUTE_RULE: RouteRuleConfig = {
  anchorTypes: [],
  anchorElementIds: [],
  anchorMachineOnlyStation: true,
  window: {},
  graph: EMPTY_ROUTE_GRAPH,
};

export const ROUTE_ISSUE_CODES = {
  stageOrder: 'route-stage-order',
  anchorMoved: 'route-anchor-moved',
  edgeOrder: 'route-edge-order',
  edgeCycle: 'route-edge-cycle',
  timeConservation: 'time-conservation',
  overTakt: 'over-takt',
} as const;

const MAX_ROUTE_ISSUES = 30;
const MAX_CONSERVATION_ISSUES = 30;
const DEFAULT_TOLERANCE_S = 0.01;

const stringList = (value: unknown): string[] => Array.isArray(value)
  ? [...new Set(value.filter((row): row is string => typeof row === 'string' && row.trim() !== '').map((row) => row.trim()))]
  : [];

function normalizeWindow(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string[]> = {};
  for (const [key, row] of Object.entries(value as Record<string, unknown>)) {
    const elementId = key.trim();
    const stations = stringList(row);
    if (elementId && stations.length > 0) out[elementId] = stations;
  }
  return out;
}

/** 优先图防御性解析：丢弃空节点、自环与端点缺失的边，保证残缺数据不阻断方案读写。 */
export function normalizeRouteGraph(nodesJson: unknown, edgesJson: unknown): RouteGraph {
  const nodes: RouteNode[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(nodesJson) ? nodesJson : []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    const nodeId = typeof row.node_id === 'string' ? row.node_id.trim() : '';
    if (!nodeId || seen.has(nodeId)) continue;
    seen.add(nodeId);
    const stage = Number(row.stage_no);
    nodes.push({
      node_id: nodeId,
      stage_no: Number.isFinite(stage) ? stage : nodes.length + 1,
      name: typeof row.name === 'string' ? row.name : null,
      anchor: row.anchor === true || row.anchor === 1,
      source_element_id: typeof row.source_element_id === 'string' && row.source_element_id.trim()
        ? row.source_element_id.trim()
        : null,
    });
  }
  const edges: RouteEdge[] = [];
  const edgeSeen = new Set<string>();
  for (const raw of Array.isArray(edgesJson) ? edgesJson : []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    const from = typeof row.from_node_id === 'string' ? row.from_node_id.trim() : '';
    const to = typeof row.to_node_id === 'string' ? row.to_node_id.trim() : '';
    if (!from || !to || from === to || !seen.has(from) || !seen.has(to)) continue;
    const key = `${from}\u0000${to}`;
    if (edgeSeen.has(key)) continue;
    edgeSeen.add(key);
    edges.push({
      edge_id: typeof row.edge_id === 'string' && row.edge_id.trim() ? row.edge_id.trim() : null,
      from_node_id: from,
      to_node_id: to,
      kind: typeof row.kind === 'string' && row.kind.trim() ? row.kind.trim() : null,
    });
  }
  return { nodes, edges };
}

/** 规则内容防御性解析：缺字段回落默认值，不因规则缺省而阻断方案读写。 */
export function normalizeRouteRule(json: unknown): RouteRuleConfig {
  const data = json && typeof json === 'object' && !Array.isArray(json) ? json as Record<string, unknown> : {};
  const anchorMachineOnly = data.anchor_machine_only_station;
  return {
    anchorTypes: stringList(data.anchor_types),
    anchorElementIds: stringList(data.anchor_element_ids),
    anchorMachineOnlyStation: typeof anchorMachineOnly === 'boolean'
      ? anchorMachineOnly
      : DEFAULT_ROUTE_RULE.anchorMachineOnlyStation,
    window: normalizeWindow(data.window),
    graph: normalizeRouteGraph(data.route_nodes ?? data.nodes, data.route_edges ?? data.edges),
  };
}

interface RouteContext {
  stationById: Map<string, ConstraintStation>;
  elementById: Map<string, ConstraintElement>;
  stationSeqById: Map<string, number>;
}

function buildRouteContext(stations: ConstraintStation[], elements: ConstraintElement[]): RouteContext {
  const stationById = new Map(stations.map((row) => [row.station_id, row]));
  const stationSeqById = new Map<string, number>();
  for (const row of stations) {
    const seq = Number(row.seq_no);
    if (Number.isFinite(seq)) stationSeqById.set(row.station_id, seq);
  }
  return {
    stationById,
    elementById: new Map(elements.map((row) => [row.element_id, row])),
    stationSeqById,
  };
}

/** 来源阶段（工位顺序号）：有来源动作取来源工位；手工新增作业取当前工位。 */
function routeStageOf(item: ConstraintItem, context: RouteContext): number | null {
  const element = item.source_element_id ? context.elementById.get(item.source_element_id) : undefined;
  const sourceStationId = element?.station_id ?? item.station_id;
  const seq = context.stationSeqById.get(sourceStationId);
  return seq === undefined ? null : seq;
}

interface RouteGraphIndex {
  nodeById: Map<string, RouteNode>;
  nodeByElement: Map<string, RouteNode>;
  /** 阶段节点（无反查动作的节点）：来源阶段 → 节点，支撑按 `t_task_station.seq_no` 反推的库图 */
  nodeByStage: Map<number, RouteNode>;
  /** 端点均在节点表内的边（残缺边忽略，触发阶段序回落） */
  edges: RouteEdge[];
}

function buildGraphIndex(graph: RouteGraph | null | undefined): RouteGraphIndex {
  const nodeById = new Map<string, RouteNode>();
  const nodeByElement = new Map<string, RouteNode>();
  const nodeByStage = new Map<number, RouteNode>();
  for (const node of graph?.nodes ?? []) {
    nodeById.set(node.node_id, node);
    if (node.source_element_id && !nodeByElement.has(node.source_element_id)) {
      nodeByElement.set(node.source_element_id, node);
    }
    const stage = Number(node.stage_no);
    if (!node.source_element_id && Number.isFinite(stage) && !nodeByStage.has(stage)) {
      nodeByStage.set(stage, node);
    }
  }
  const edges = (graph?.edges ?? []).filter((edge) => edge.from_node_id !== edge.to_node_id
    && nodeById.has(edge.from_node_id) && nodeById.has(edge.to_node_id));
  return { nodeById, nodeByElement, nodeByStage, edges };
}

/**
 * 作业 → 路线节点：优先显式 route_node_id，其次按来源动作反查，
 * 最后按来源阶段匹配阶段节点（仅来源作业参与，手工作业仍豁免）。
 */
function routeNodeOf(item: ConstraintItem, index: RouteGraphIndex, context: RouteContext): RouteNode | null {
  if (item.route_node_id) {
    const byId = index.nodeById.get(item.route_node_id);
    if (byId) return byId;
  }
  if (!item.source_element_id) return null;
  const byElement = index.nodeByElement.get(item.source_element_id);
  if (byElement) return byElement;
  const stage = routeStageOf(item, context);
  return stage === null ? null : index.nodeByStage.get(stage) ?? null;
}

const routeNodeLabel = (node: RouteNode): string => node.name?.trim() || node.node_id;

/** 环检测（Kahn）：返回所有未能拓扑出队的节点，空数组表示无环。 */
function detectEdgeCycle(index: RouteGraphIndex): string[] {
  const adjacency = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  const touch = (id: string) => {
    if (indegree.has(id)) return;
    indegree.set(id, 0);
    adjacency.set(id, []);
  };
  for (const edge of index.edges) {
    touch(edge.from_node_id);
    touch(edge.to_node_id);
    adjacency.get(edge.from_node_id)!.push(edge.to_node_id);
    indegree.set(edge.to_node_id, (indegree.get(edge.to_node_id) ?? 0) + 1);
  }
  const queue = [...indegree.entries()].filter(([, degree]) => degree === 0).map(([id]) => id);
  let visited = 0;
  while (queue.length > 0) {
    const id = queue.shift()!;
    visited += 1;
    for (const next of adjacency.get(id) ?? []) {
      const degree = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, degree);
      if (degree === 0) queue.push(next);
    }
  }
  if (visited === indegree.size) return [];
  return [...indegree.entries()].filter(([, degree]) => degree > 0).map(([id]) => id).sort();
}

function anchorSourceOf(
  item: ConstraintItem,
  context: RouteContext,
  rule: RouteRuleConfig,
  node: RouteNode | null,
): { anchored: boolean; sourceStationId: string | null } {
  const element = item.source_element_id ? context.elementById.get(item.source_element_id) : undefined;
  const sourceStationId = element?.station_id ?? null;
  const station = context.stationById.get(sourceStationId ?? item.station_id);
  const machineOnly = rule.anchorMachineOnlyStation && station?.operation_mode === 'machine_only';
  const nodeAnchor = node?.anchor === true;
  if (!element) return { anchored: machineOnly || nodeAnchor, sourceStationId };
  const byId = rule.anchorElementIds.includes(element.element_id);
  const byType = Boolean(element.type) && rule.anchorTypes.includes(String(element.type));
  return { anchored: byId || byType || machineOnly || nodeAnchor, sourceStationId };
}

const stationLabel = (station: ConstraintStation | undefined, stationId: string): string =>
  station?.station_code?.trim() || station?.station_name?.trim() || stationId;

const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

/**
 * 工艺路线校验：锚点不得移出固定工位；工序先后按显式前置边（优先图）判定，
 * 无显式边时回落来源阶段序。
 */
export function validateRouteOrder(input: {
  stations: ConstraintStation[];
  elements: ConstraintElement[];
  items: ConstraintItem[];
  rule?: RouteRuleConfig;
  /** 显式优先图；缺省时取 rule.graph */
  graph?: RouteGraph | null;
}): PlanningConstraintIssue[] {
  const rule = input.rule ?? DEFAULT_ROUTE_RULE;
  const graphIndex = buildGraphIndex(input.graph ?? rule.graph);
  const context = buildRouteContext(input.stations, input.elements);
  const issues: PlanningConstraintIssue[] = [];

  for (const item of input.items) {
    const node = routeNodeOf(item, graphIndex, context);
    const { anchored, sourceStationId } = anchorSourceOf(item, context, rule, node);
    if (!anchored || !sourceStationId || sourceStationId === item.station_id) continue;
    issues.push({
      code: ROUTE_ISSUE_CODES.anchorMoved,
      item_ids: [item.item_id],
      message: `关键工序「${item.item_id}」被移出固定工位：来源 ${stationLabel(
        context.stationById.get(sourceStationId), sourceStationId,
      )} → 计划 ${stationLabel(context.stationById.get(item.station_id), item.station_id)}。`,
    });
    if (issues.length >= MAX_ROUTE_ISSUES) return issues;
  }

  // 显式边存在时按边判定（环优先于顺序）；无边时回落阶段序，保证既有方案行为不变。
  if (graphIndex.edges.length > 0) {
    const cycle = detectEdgeCycle(graphIndex);
    if (cycle.length > 0) {
      const inCycle = new Set(cycle);
      issues.push({
        code: ROUTE_ISSUE_CODES.edgeCycle,
        item_ids: input.items
          .filter((item) => {
            const node = routeNodeOf(item, graphIndex, context);
            return node ? inCycle.has(node.node_id) : false;
          })
          .map((item) => item.item_id)
          .slice(0, 8),
        message: `显式前置图存在环（${cycle.slice(0, 6).map((nodeId) => {
          const node = graphIndex.nodeById.get(nodeId);
          return node ? routeNodeLabel(node) : nodeId;
        }).join(' → ')}），无法判定工序先后；请先修正路线边。`,
      });
      return issues;
    }
    issues.push(...validateEdgeOrder(input.items, graphIndex, context));
    return issues;
  }

  const ordered = input.items
    .map((item) => ({
      item,
      stage: routeStageOf(item, context),
      stationSeq: context.stationSeqById.get(item.station_id) ?? null,
    }))
    .filter((row) => row.stage !== null && row.stationSeq !== null)
    .sort((a, b) => (a.stationSeq! - b.stationSeq!)
      || (Number(a.item.station_order) - Number(b.item.station_order))
      || (Number(a.item.op_order) - Number(b.item.op_order))
      || a.item.item_id.localeCompare(b.item.item_id));

  let maxStage = Number.NEGATIVE_INFINITY;
  let maxStageSourceStationId: string | null = null;
  let maxStagePlanStationId: string | null = null;
  let maxStageItemId: string | null = null;
  const reported = new Set<string>();
  for (const row of ordered) {
    const stage = row.stage!;
    if (stage < maxStage) {
      const key = `${stage}\u0000${row.item.station_id}`;
      if (reported.has(key)) continue;
      reported.add(key);
      const element = row.item.source_element_id ? context.elementById.get(row.item.source_element_id) : undefined;
      const sourceStationId = element?.station_id ?? row.item.station_id;
      issues.push({
        code: ROUTE_ISSUE_CODES.stageOrder,
        item_ids: [...(maxStageItemId ? [maxStageItemId] : []), row.item.item_id],
        message: `工艺路线顺序被破坏：来源工位「${stationLabel(context.stationById.get(maxStageSourceStationId ?? ''), maxStageSourceStationId ?? '')}」`
          + `的作业被安排在工位「${stationLabel(context.stationById.get(maxStagePlanStationId ?? ''), maxStagePlanStationId ?? '')}」，`
          + `排在了来源工位「${stationLabel(context.stationById.get(sourceStationId), sourceStationId)}」的作业`
          + `（工位「${stationLabel(context.stationById.get(row.item.station_id), row.item.station_id)}」）之前，后工序被前移。`,
      });
      if (issues.length >= MAX_ROUTE_ISSUES) break;
    } else if (stage > maxStage) {
      maxStage = stage;
      const element = row.item.source_element_id ? context.elementById.get(row.item.source_element_id) : undefined;
      maxStageSourceStationId = element?.station_id ?? row.item.station_id;
      maxStagePlanStationId = row.item.station_id;
      maxStageItemId = row.item.item_id;
    }
  }
  return issues;
}

/** 显式边的顺序判定：排序后每个节点的首个作业不得早于其前置节点的末个作业。 */
function validateEdgeOrder(
  items: ConstraintItem[],
  index: RouteGraphIndex,
  context: RouteContext,
): PlanningConstraintIssue[] {
  const issues: PlanningConstraintIssue[] = [];
  const ranked = items
    .map((item) => ({
      item,
      node: routeNodeOf(item, index, context),
      stationSeq: context.stationSeqById.get(item.station_id) ?? Number.MAX_SAFE_INTEGER,
    }))
    .filter((row) => row.node !== null)
    .sort((a, b) => (a.stationSeq - b.stationSeq)
      || (Number(a.item.station_order) - Number(b.item.station_order))
      || (Number(a.item.op_order) - Number(b.item.op_order))
      || a.item.item_id.localeCompare(b.item.item_id));

  const spans = new Map<string, {
    first: { item: ConstraintItem; rank: number };
    last: { item: ConstraintItem; rank: number };
    node: RouteNode;
  }>();
  ranked.forEach((row, rank) => {
    const node = row.node!;
    const span = spans.get(node.node_id);
    if (!span) {
      spans.set(node.node_id, { first: { item: row.item, rank }, last: { item: row.item, rank }, node });
      return;
    }
    span.last = { item: row.item, rank };
  });

  const reported = new Set<string>();
  for (const edge of index.edges) {
    const from = spans.get(edge.from_node_id);
    const to = spans.get(edge.to_node_id);
    // 未映射到计划作业的节点不参与判定（手工作业同样豁免）。
    if (!from || !to) continue;
    if (to.first.rank >= from.last.rank) continue;
    const key = `${edge.from_node_id}\u0000${edge.to_node_id}`;
    if (reported.has(key)) continue;
    reported.add(key);
    issues.push({
      code: ROUTE_ISSUE_CODES.edgeOrder,
      item_ids: [from.last.item.item_id, to.first.item.item_id],
      message: `显式前置边被违反：「${routeNodeLabel(from.node)}」的作业「${from.last.item.item_id}」`
        + `排在了「${routeNodeLabel(to.node)}」的作业「${to.first.item.item_id}」之后，后工序被前移。`,
    });
    if (issues.length >= MAX_ROUTE_ISSUES) break;
  }
  return issues;
}

/** 工时守恒：同一来源动作的计划工时合计必须等于来源标准时间。 */
export function validateTimeConservation(input: {
  items: ConstraintItem[];
  expectations: SourceTimeExpectation[];
  tolerance_s?: number;
}): PlanningConstraintIssue[] {
  const tolerance = Number.isFinite(input.tolerance_s) ? Number(input.tolerance_s) : DEFAULT_TOLERANCE_S;
  const rowsByElement = new Map<string, ConstraintItem[]>();
  for (const item of input.items) {
    if (!item.source_element_id) continue;
    rowsByElement.set(item.source_element_id, [...(rowsByElement.get(item.source_element_id) ?? []), item]);
  }
  const issues: PlanningConstraintIssue[] = [];
  for (const expectation of input.expectations) {
    const rows = rowsByElement.get(expectation.element_id) ?? [];
    // 整项删除（保存时已强制填写原因并写审计）不在本校验内重复拦截。
    if (rows.length === 0) continue;
    const personRows = rows.filter((row) => row.time_category !== 'machine');
    const machineRows = rows.filter((row) => row.time_category === 'machine');
    const personSum = round2(personRows.reduce((sum, row) => sum + (Number(row.standard_time_s) || 0), 0));
    const machineSum = round2(machineRows.reduce((sum, row) => sum + (Number(row.standard_time_s) || 0), 0));
    const personExpected = round2(expectation.person_s);
    const machineExpected = round2(expectation.machine_s);

    if (personRows.length > 0 && Math.abs(personSum - personExpected) > tolerance) {
      issues.push({
        code: ROUTE_ISSUE_CODES.timeConservation,
        item_ids: personRows.map((row) => row.item_id),
        message: `「${expectation.description || expectation.element_id}」人员工时与来源不守恒：计划合计 ${personSum} 秒，来源标准时间 ${personExpected} 秒（差 ${round2(personSum - personExpected)} 秒）。`,
      });
    }
    if (machineRows.length > 0 && Math.abs(machineSum - machineExpected) > tolerance) {
      issues.push({
        code: ROUTE_ISSUE_CODES.timeConservation,
        item_ids: machineRows.map((row) => row.item_id),
        message: `「${expectation.description || expectation.element_id}」设备工时与来源不守恒：计划合计 ${machineSum} 秒，来源设备区间 ${machineExpected} 秒（差 ${round2(machineSum - machineExpected)} 秒）。`,
      });
    }
    if (issues.length >= MAX_CONSERVATION_ISSUES) break;
  }
  return issues;
}

/** 节拍门禁：客户 Takt 已确认时，全线瓶颈不得超节拍。 */
export function validateTaktFeasibility(input: {
  takt_s: number | null;
  line_bottleneck_s: number;
  tolerance_s?: number;
}): PlanningConstraintIssue[] {
  const takt = Number(input.takt_s);
  const bottleneck = Number(input.line_bottleneck_s);
  const tolerance = Number.isFinite(input.tolerance_s) ? Number(input.tolerance_s) : DEFAULT_TOLERANCE_S;
  if (!Number.isFinite(takt) || takt <= 0 || !Number.isFinite(bottleneck) || bottleneck <= 0) return [];
  if (bottleneck <= takt + tolerance) return [];
  return [{
    code: ROUTE_ISSUE_CODES.overTakt,
    item_ids: [],
    message: `全线瓶颈 ${round2(bottleneck)} 秒超过客户 Takt ${round2(takt)} 秒（负荷 ${round2((bottleneck / takt) * 100)}%），不得送审或发布。`,
  }];
}

export function evaluatePlanningConstraints(input: {
  stations: ConstraintStation[];
  elements: ConstraintElement[];
  items: ConstraintItem[];
  expectations: SourceTimeExpectation[];
  takt_s: number | null;
  line_bottleneck_s: number;
  rule?: RouteRuleConfig;
  graph?: RouteGraph | null;
  tolerance_s?: number;
}): PlanningConstraintIssue[] {
  return [
    ...validateRouteOrder(input),
    ...validateTimeConservation(input),
    ...validateTaktFeasibility(input),
  ];
}
