import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../auth/auth-user.interface';
import { assertTaskOperable, findReadableTask } from '../../core/task-scope/task-scope';
import { LineBalanceRouteEdge } from '../../entities/line-balance-route-edge.entity';
import { LineBalanceRouteNode } from '../../entities/line-balance-route-node.entity';
import { TaskStation } from '../../entities/task-station.entity';
import {
  DeriveRouteGraphDto, RouteEdgeInputDto, RouteNodeInputDto, RouteNodePatchDto,
} from './line-balance-route-graph.dto';
import { EMPTY_ROUTE_GRAPH, RouteGraph, RouteRuleConfig, normalizeRouteGraph } from './plan-constraints';
import { deriveRouteGraph, findRouteCycle, routeStageEdgeId } from './route-graph-derive';

const scopeOf = (taskId: string, tenantId: string) => ({ task_id: taskId, tenant_id: tenantId });

const nodeView = (node: LineBalanceRouteNode) => ({
  node_id: node.node_id,
  stage_no: Number(node.stage_no),
  name: node.name,
  anchor: Number(node.anchor) === 1,
  source_element_id: node.source_element_id ?? null,
  note: node.note ?? null,
});

const edgeView = (edge: LineBalanceRouteEdge) => ({
  edge_id: edge.edge_id,
  from_node_id: edge.from_node_id,
  to_node_id: edge.to_node_id,
  kind: edge.kind,
});

/**
 * 显式工艺路线优先图的读写入口（F 批）。
 *
 * - 读：`loadGraph` 按 (tenant_id, task_id) 取 `t_line_balance_route_node/edge`，
 *   存在节点即视为「库图」，由 `applyToRule` 覆盖规则 JSON 中的图；无节点时保留原规则（既有行为不变）。
 * - 写：`derive` 从 `t_task_station.seq_no` 反推阶段节点与相邻硬边（merge 幂等 / replace 重建），
 *   节点与边的增删改用于最小维护（调整阶段归属、断边、加边），不含画布 UI。
 * - 窗口（`line_balance_route.window`）仍取规则 JSON：表结构无窗口列（2026-12-20 迁移未加）。
 */
@Injectable()
export class LineBalanceRouteGraphService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  /** 库图读取：无落库节点时返回空图，调用方据此回落阶段序。 */
  async loadGraph(taskId: string, tenantId: string): Promise<RouteGraph> {
    const scope = scopeOf(taskId, tenantId);
    const [nodes, edges] = await Promise.all([
      this.ds.getRepository(LineBalanceRouteNode).find({
        where: scope as any,
        order: { stage_no: 'ASC', node_id: 'ASC' },
      }),
      this.ds.getRepository(LineBalanceRouteEdge).find({
        where: scope as any,
        order: { created_at: 'ASC' },
      }),
    ]);
    if (nodes.length === 0) return EMPTY_ROUTE_GRAPH;
    return normalizeRouteGraph(nodes.map(nodeView), edges.map(edgeView));
  }

  /** 库图优先：有落库节点时替换规则中的图；否则原样返回规则，保证既有方案行为不变。 */
  async applyToRule(taskId: string, tenantId: string, rule: RouteRuleConfig): Promise<RouteRuleConfig> {
    const graph = await this.loadGraph(taskId, tenantId);
    return graph.nodes.length === 0 ? rule : { ...rule, graph };
  }

  async detail(taskId: string, user: AuthUser) {
    await findReadableTask(this.ds, taskId, user);
    const graph = await this.loadGraph(taskId, user.tenantId);
    return {
      task_id: taskId,
      source: graph.nodes.length > 0 ? 'db' : 'empty',
      node_count: graph.nodes.length,
      edge_count: graph.edges.length,
      nodes: graph.nodes,
      edges: graph.edges,
    };
  }

  /** 反推阶段节点与相邻硬边：merge 只补缺口（保留人工改过的节点/边），replace 清空重建。 */
  async derive(taskId: string, dto: DeriveRouteGraphDto, user: AuthUser) {
    await this.assertRouteEditor(taskId, user);
    const stations = await this.ds.getRepository(TaskStation).find({
      where: { ...scopeOf(taskId, user.tenantId), membership_status: 'active' } as any,
      order: { seq_no: 'ASC', station_id: 'ASC' },
    });
    if (stations.length === 0) throw new ConflictException('任务没有有效工位，无法反推工艺路线图');
    const derived = deriveRouteGraph(taskId, stations.map((station) => ({
      station_id: station.station_id,
      seq_no: Number(station.seq_no),
      station_code: station.station_code_snapshot,
      station_name: station.station_name_snapshot,
    })));
    const mode = dto.mode ?? 'merge';
    const summary = {
      created_nodes: 0, created_edges: 0, kept_nodes: 0, kept_edges: 0, deleted_nodes: 0, deleted_edges: 0,
    };
    await this.ds.transaction(async (manager) => {
      const nodeRepo = manager.getRepository(LineBalanceRouteNode);
      const edgeRepo = manager.getRepository(LineBalanceRouteEdge);
      const scope = scopeOf(taskId, user.tenantId);
      if (mode === 'replace') {
        summary.deleted_edges = (await edgeRepo.delete(scope as any)).affected ?? 0;
        summary.deleted_nodes = (await nodeRepo.delete(scope as any)).affected ?? 0;
      }
      const [existingNodes, existingEdges] = mode === 'replace'
        ? [[], []] as [LineBalanceRouteNode[], LineBalanceRouteEdge[]]
        : await Promise.all([
          nodeRepo.find({ where: scope as any, order: { stage_no: 'ASC' } }),
          edgeRepo.find({ where: scope as any }),
        ]);
      const nodeIdByStage = new Map<number, string>();
      for (const node of existingNodes) {
        const stage = Number(node.stage_no);
        if (!nodeIdByStage.has(stage)) nodeIdByStage.set(stage, node.node_id);
      }
      const nodesToCreate: LineBalanceRouteNode[] = [];
      for (const node of derived.nodes) {
        if (nodeIdByStage.has(node.stage_no)) {
          summary.kept_nodes += 1;
          continue;
        }
        nodeIdByStage.set(node.stage_no, node.node_id);
        nodesToCreate.push(nodeRepo.create({
          node_id: node.node_id,
          tenant_id: user.tenantId,
          task_id: taskId,
          stage_no: node.stage_no,
          name: node.name ?? `阶段${node.stage_no}`,
          anchor: node.anchor ? 1 : 0,
          source_element_id: null,
          note: '由工位顺序（seq_no）反推',
        }));
      }
      if (nodesToCreate.length > 0) await nodeRepo.save(nodesToCreate);
      summary.created_nodes = nodesToCreate.length;

      const edgeKey = (from: string, to: string) => `${from}\u0000${to}`;
      const existingEdgeKeys = new Set(existingEdges.map((edge) => edgeKey(edge.from_node_id, edge.to_node_id)));
      const existingEdgeIds = new Set(existingEdges.map((edge) => edge.edge_id));
      const edgesToCreate: LineBalanceRouteEdge[] = [];
      for (let index = 1; index < derived.stages.length; index += 1) {
        const fromStage = derived.stages[index - 1].stage_no;
        const toStage = derived.stages[index].stage_no;
        const fromId = nodeIdByStage.get(fromStage);
        const toId = nodeIdByStage.get(toStage);
        if (!fromId || !toId) continue;
        if (existingEdgeKeys.has(edgeKey(fromId, toId))) {
          summary.kept_edges += 1;
          continue;
        }
        existingEdgeKeys.add(edgeKey(fromId, toId));
        const stableId = routeStageEdgeId(taskId, fromStage, toStage);
        const edgeId = existingEdgeIds.has(stableId) ? randomUUID() : stableId;
        existingEdgeIds.add(edgeId);
        edgesToCreate.push(edgeRepo.create({
          edge_id: edgeId,
          tenant_id: user.tenantId,
          task_id: taskId,
          from_node_id: fromId,
          to_node_id: toId,
          kind: 'hard',
        }));
      }
      if (edgesToCreate.length > 0) await edgeRepo.save(edgesToCreate);
      summary.created_edges = edgesToCreate.length;
    });
    const graph = await this.loadGraph(taskId, user.tenantId);
    return {
      task_id: taskId,
      mode,
      ...summary,
      stages: derived.stages,
      nodes: graph.nodes,
      edges: graph.edges,
    };
  }

  async createNode(taskId: string, dto: RouteNodeInputDto, user: AuthUser) {
    await this.assertRouteEditor(taskId, user);
    const repo = this.ds.getRepository(LineBalanceRouteNode);
    const node = repo.create({
      node_id: randomUUID(),
      tenant_id: user.tenantId,
      task_id: taskId,
      stage_no: dto.stage_no,
      name: dto.name.trim(),
      anchor: dto.anchor ? 1 : 0,
      source_element_id: dto.source_element_id?.trim() || null,
      note: dto.note?.trim() || null,
    });
    await repo.save(node);
    return nodeView(node);
  }

  /** 调整阶段归属、锚点、来源动作或备注；阶段号改动后同阶段内的顺序边需人工复核。 */
  async updateNode(taskId: string, nodeId: string, dto: RouteNodePatchDto, user: AuthUser) {
    await this.assertRouteEditor(taskId, user);
    const repo = this.ds.getRepository(LineBalanceRouteNode);
    const node = await repo.findOne({ where: { node_id: nodeId, ...scopeOf(taskId, user.tenantId) } as any });
    if (!node) throw new NotFoundException('路线节点不存在');
    if (dto.stage_no !== undefined) node.stage_no = dto.stage_no;
    if (dto.name !== undefined) node.name = dto.name.trim();
    if (dto.anchor !== undefined) node.anchor = dto.anchor ? 1 : 0;
    if (dto.source_element_id !== undefined) node.source_element_id = dto.source_element_id?.trim() || null;
    if (dto.note !== undefined) node.note = dto.note?.trim() || null;
    await repo.save(node);
    return nodeView(node);
  }

  /** 删除节点并级联删除其两端边（避免悬挂边被读入时静默丢弃）。 */
  async deleteNode(taskId: string, nodeId: string, user: AuthUser) {
    await this.assertRouteEditor(taskId, user);
    const scope = scopeOf(taskId, user.tenantId);
    const node = await this.ds.getRepository(LineBalanceRouteNode).findOne({
      where: { node_id: nodeId, ...scope } as any,
    });
    if (!node) throw new NotFoundException('路线节点不存在');
    let deletedEdges = 0;
    await this.ds.transaction(async (manager) => {
      const edgeRepo = manager.getRepository(LineBalanceRouteEdge);
      deletedEdges += (await edgeRepo.delete({ ...scope, from_node_id: nodeId } as any)).affected ?? 0;
      deletedEdges += (await edgeRepo.delete({ ...scope, to_node_id: nodeId } as any)).affected ?? 0;
      await manager.getRepository(LineBalanceRouteNode).delete({ node_id: nodeId, ...scope } as any);
    });
    return { node_id: nodeId, deleted: true, deleted_edges: deletedEdges };
  }

  /** 加边：端点必须同属本任务，禁止自环/重边，并在写入前拒绝会形成环的边。 */
  async createEdge(taskId: string, dto: RouteEdgeInputDto, user: AuthUser) {
    await this.assertRouteEditor(taskId, user);
    const scope = scopeOf(taskId, user.tenantId);
    const fromNodeId = dto.from_node_id.trim();
    const toNodeId = dto.to_node_id.trim();
    if (fromNodeId === toNodeId) throw new BadRequestException('前置边的起点与终点不能相同');
    const nodeRepo = this.ds.getRepository(LineBalanceRouteNode);
    const edgeRepo = this.ds.getRepository(LineBalanceRouteEdge);
    const [nodes, edges] = await Promise.all([
      nodeRepo.find({ where: scope as any }),
      edgeRepo.find({ where: scope as any }),
    ]);
    const nodeIds = new Set(nodes.map((node) => node.node_id));
    if (!nodeIds.has(fromNodeId) || !nodeIds.has(toNodeId)) {
      throw new BadRequestException('前置边端点必须是本任务已存在的路线节点');
    }
    if (edges.some((edge) => edge.from_node_id === fromNodeId && edge.to_node_id === toNodeId)) {
      throw new ConflictException('该前置边已存在');
    }
    const graphNodes = nodes.map((node) => ({
      node_id: node.node_id, stage_no: Number(node.stage_no), source_element_id: node.source_element_id,
    }));
    const graphEdges = [
      ...edges.map((edge) => ({
        from_node_id: edge.from_node_id, to_node_id: edge.to_node_id, kind: edge.kind,
      })),
      { from_node_id: fromNodeId, to_node_id: toNodeId, kind: dto.kind ?? 'hard' },
    ];
    const cycle = findRouteCycle(graphNodes, graphEdges);
    if (cycle.length > 0) {
      throw new ConflictException(`新增前置边会形成环（${cycle.slice(0, 6).join(' → ')}），请先调整边`);
    }
    const edge = edgeRepo.create({
      edge_id: randomUUID(),
      tenant_id: user.tenantId,
      task_id: taskId,
      from_node_id: fromNodeId,
      to_node_id: toNodeId,
      kind: dto.kind ?? 'hard',
    });
    await edgeRepo.save(edge);
    return edgeView(edge);
  }

  /** 断边：删除一条前置边，之后的顺序判定回落到其余边（无边则回落阶段序）。 */
  async deleteEdge(taskId: string, edgeId: string, user: AuthUser) {
    await this.assertRouteEditor(taskId, user);
    const repo = this.ds.getRepository(LineBalanceRouteEdge);
    const edge = await repo.findOne({ where: { edge_id: edgeId, ...scopeOf(taskId, user.tenantId) } as any });
    if (!edge) throw new NotFoundException('路线前置边不存在');
    await repo.delete({ edge_id: edgeId, ...scopeOf(taskId, user.tenantId) } as any);
    return { edge_id: edgeId, deleted: true };
  }

  /** 路线图维护与方案编辑同权限：任务可操作 + 非历史归集/已归档。 */
  private async assertRouteEditor(taskId: string, user: AuthUser) {
    const task = await assertTaskOperable(this.ds, taskId, user);
    if (task.round_type === 'legacy' || task.status === 'archived') {
      throw new ConflictException('历史归集或已归档任务不能维护工艺路线图');
    }
    return task;
  }
}
