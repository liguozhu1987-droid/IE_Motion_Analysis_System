/**
 * 由工位顺序（`t_task_station.seq_no`）反推显式工艺路线优先图（纯函数，不访问数据库）。
 *
 * 口径：
 *  1. 同一 `seq_no` 的工位归为同一阶段，生成一个阶段节点（节点承载阶段，不承载单个动作）。
 *  2. 相邻阶段之间生成一条 hard 前置边；同阶段内不建顺序边，阶段内仍允许重排与并行。
 *  3. 节点 / 边 ID 由 task_id + 阶段确定性派生：重复反推幂等，merge 模式可复用人工维护的节点。
 *
 * 与 `plan-constraints.ts` 的映射关系：阶段节点不带 `source_element_id`，
 * 校验层按作业来源阶段（`stage_no`）匹配节点，手工作业仍不参与路线判定。
 */
import { createHash } from 'node:crypto';
import type { RouteEdge, RouteGraph, RouteNode } from './plan-constraints';

export interface RouteStageStation {
  station_id: string;
  seq_no: number;
  station_code?: string | null;
  station_name?: string | null;
}

export interface DerivedRouteStage {
  stage_no: number;
  node_id: string;
  station_ids: string[];
}

export interface DerivedRouteGraph extends RouteGraph {
  stages: DerivedRouteStage[];
}

const MAX_NODE_NAME = 128;

/** 阶段节点 ID（≤36 位）：按 task + 阶段稳定。 */
export function routeStageNodeId(taskId: string, stageNo: number): string {
  return `rn-${createHash('sha1').update(`${taskId}\u0000${stageNo}`).digest('hex').slice(0, 32)}`;
}

/** 阶段边 ID（≤36 位）：按 task + 起止阶段稳定。 */
export function routeStageEdgeId(taskId: string, fromStage: number, toStage: number): string {
  return `re-${createHash('sha1').update(`${taskId}\u0000${fromStage}\u0000${toStage}`).digest('hex').slice(0, 32)}`;
}

function stageName(stageNo: number, stations: RouteStageStation[]): string {
  const labels = [...new Set(stations
    .map((station) => station.station_code?.trim() || station.station_name?.trim() || station.station_id)
    .filter((label) => Boolean(label)))];
  const name = `阶段${stageNo}${labels.length > 0 ? `：${labels.join('/')}` : ''}`;
  return name.length > MAX_NODE_NAME ? `${name.slice(0, MAX_NODE_NAME - 1)}…` : name;
}

/** 反推：阶段升序生成节点，相邻阶段生成 hard 边；无有效工位时返回空图。 */
export function deriveRouteGraph(taskId: string, stations: RouteStageStation[]): DerivedRouteGraph {
  const byStage = new Map<number, RouteStageStation[]>();
  for (const station of stations) {
    const stage = Number(station.seq_no);
    if (!Number.isFinite(stage)) continue;
    byStage.set(stage, [...(byStage.get(stage) ?? []), station]);
  }
  const stageNos = [...byStage.keys()].sort((a, b) => a - b);
  const nodes: RouteNode[] = stageNos.map((stageNo) => ({
    node_id: routeStageNodeId(taskId, stageNo),
    stage_no: stageNo,
    name: stageName(stageNo, byStage.get(stageNo) ?? []),
    anchor: false,
    source_element_id: null,
  }));
  const edges: RouteEdge[] = [];
  for (let index = 1; index < stageNos.length; index += 1) {
    edges.push({
      edge_id: routeStageEdgeId(taskId, stageNos[index - 1], stageNos[index]),
      from_node_id: routeStageNodeId(taskId, stageNos[index - 1]),
      to_node_id: routeStageNodeId(taskId, stageNos[index]),
      kind: 'hard',
    });
  }
  const stages: DerivedRouteStage[] = stageNos.map((stageNo) => ({
    stage_no: stageNo,
    node_id: routeStageNodeId(taskId, stageNo),
    station_ids: [...new Set((byStage.get(stageNo) ?? []).map((station) => station.station_id))],
  }));
  return { nodes, edges, stages };
}

/** 环检测（Kahn）：返回未能拓扑出队的节点 ID，空数组表示无环。用于拒绝形成环的新增边。 */
export function findRouteCycle(nodes: RouteNode[], edges: RouteEdge[]): string[] {
  const nodeIds = new Set(nodes.map((node) => node.node_id));
  const adjacency = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  const touch = (id: string) => {
    if (indegree.has(id)) return;
    indegree.set(id, 0);
    adjacency.set(id, []);
  };
  for (const id of nodeIds) touch(id);
  for (const edge of edges) {
    if (edge.from_node_id === edge.to_node_id) continue;
    if (!nodeIds.has(edge.from_node_id) || !nodeIds.has(edge.to_node_id)) continue;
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
