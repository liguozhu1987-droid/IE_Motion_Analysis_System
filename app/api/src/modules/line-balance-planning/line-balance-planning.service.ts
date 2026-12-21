import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { APP_CONFIG, AppConfig } from '../../core/config/configuration';
import { LlmGatewayService, LlmMessage } from '../../ai/llm-gateway.service';
import { AuthUser } from '../../auth/auth-user.interface';
import { RulesService } from '../../core/rules/rules.service';
import { CycleObservation } from '../../entities/cycle-observation.entity';
import { DecompositionSegment } from '../../entities/decomposition-segment.entity';
import { DecompositionTask } from '../../entities/decomposition-task.entity';
import { Element } from '../../entities/element.entity';
import { AuditLog } from '../../entities/audit-log.entity';
import { LineBalancePlan } from '../../entities/line-balance-plan.entity';
import { LineBalancePlanDependency } from '../../entities/line-balance-plan-dependency.entity';
import { LineBalancePlanItem, PlanTimeCategory } from '../../entities/line-balance-plan-item.entity';
import { LineBalancePlanOp } from '../../entities/line-balance-plan-op.entity';
import { TaskMember } from '../../entities/task-member.entity';
import { TaskStation } from '../../entities/task-station.entity';
import { assertTaskOperable, findReadableTask } from '../../core/task-scope/task-scope';
import { hasFullAccess } from '../../rbac/full-access';
import { periodicUnitStandardTime } from '../elements/cycle-metrics';
import { makeBucketResolver } from '../batch-export/time-buckets';
import {
  AiProposalRequestDto, CreateLineBalancePlanDto, PlanItemInput, PlanOperatorInput, RejectLineBalancePlanDto,
  SaveLineBalancePlanDto,
} from './line-balance-planning.dto';
import type { PlanItemRemovalInput } from './line-balance-planning.dto';
import {
  ENTITY_WRITE_BATCH_SIZE, SOURCE_SCOPE_BATCH_SIZE, splitIntoBatches,
} from './line-balance-planning-batches';
import {
  selectPlanningSourceElements, PlanningSourceElement, PlanningSourceSegment,
} from './planning-source-elements';
import {
  analyzeLineBalancePlan, buildPlanningDependencies, isOperatorTime,
  PlanningAnalysis, PlanningItem, PlanningOperator, PlanningStation,
} from './planning-engine';
import {
  DEFAULT_ROUTE_RULE, PlanningConstraintIssue, RouteRuleConfig, SourceTimeExpectation,
  evaluatePlanningConstraints, normalizeRouteRule,
} from './plan-constraints';
import { LineBalanceRouteGraphService } from './line-balance-route-graph.service';
import { derivePlanSourceActivities, projectDraftPlanItems } from './plan-source-activities';
import { diffLineBalancePlans, PlanDiffSide } from './plan-diff';
import {
  LINE_BALANCE_PROPOSAL_SCHEMA, PROPOSAL_PROMPT_VERSION,
} from './plan-proposal.types';
import {
  ProposalItem, ProposalValidationContext, validateLineBalanceProposal,
} from './plan-proposal-validator';

interface SourceSnapshot {
  stations: TaskStation[];
  elements: PlanningSourceElement[];
  cycles: CycleObservation[];
  segments: DecompositionSegment[];
  fingerprint: string;
  commonTakt: number | null;
}

/** 同一来源动作可派生「人员作业 + 设备区间」两项；机器项按 machine 类别匹配，其余按人员项匹配。 */
function pickSourceItem(
  candidates: LineBalancePlanItem[],
  category: LineBalancePlanItem['time_category'],
): LineBalancePlanItem | undefined {
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];
  if (category === 'machine') return candidates.find((candidate) => candidate.time_category === 'machine');
  return candidates.find((candidate) => candidate.time_category !== 'machine');
}

@Injectable()
export class LineBalancePlanningService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly rules: RulesService,
    @Optional() @Inject(APP_CONFIG) private readonly cfg?: AppConfig,
    @Optional() private readonly llm?: LlmGatewayService,
    @Optional() private readonly routeGraph?: LineBalanceRouteGraphService,
  ) {}

  async list(taskId: string, user: AuthUser) {
    await findReadableTask(this.ds, taskId, user);
    const items = await this.ds.getRepository(LineBalancePlan).find({
      where: { task_id: taskId, tenant_id: user.tenantId } as any,
      order: { created_at: 'DESC' },
    });
    return { items };
  }

  async create(taskId: string, dto: CreateLineBalancePlanDto, user: AuthUser) {
    const task = await this.assertPlanEditor(taskId, user);
    const snapshot = await this.loadSourceSnapshot(task, user);
    const planId = randomUUID();
    const now = new Date();
    const planName = String(dto.plan_name ?? '').trim() || `产线平衡方案 ${now.toISOString().slice(0, 10)}`;
    const resolveBucket = makeBucketResolver(this.rules.getActive('motion_standard').json);
    const { operators, items } = this.seedSourcePlan(snapshot, user.tenantId, planId, resolveBucket);

    const plan = this.makePlan({
      planId,
      taskId,
      tenantId: user.tenantId,
      planName,
      versionNo: 0,
      parentPlanId: null,
      sourceFingerprint: snapshot.fingerprint,
      taktS: snapshot.commonTakt,
      createdBy: user.userId,
    });
    const dependencies = this.buildDependencies(user.tenantId, planId, items);
    await this.ds.transaction(async (manager) => {
      plan.version_no = await this.nextPlanVersion(manager, user.tenantId, taskId);
      await manager.getRepository(LineBalancePlan).save(plan);
      for (const batch of splitIntoBatches(operators, ENTITY_WRITE_BATCH_SIZE)) {
        await manager.getRepository(LineBalancePlanOp).save(batch);
      }
      for (const batch of splitIntoBatches(items, ENTITY_WRITE_BATCH_SIZE)) {
        await manager.getRepository(LineBalancePlanItem).save(batch);
      }
      for (const batch of splitIntoBatches(dependencies, ENTITY_WRITE_BATCH_SIZE)) {
        await manager.getRepository(LineBalancePlanDependency).save(batch);
      }
    });
    return this.detail(taskId, planId, user);
  }

  private seedSourcePlan(
    snapshot: SourceSnapshot,
    tenantId: string,
    planId: string,
    resolveBucket: ReturnType<typeof makeBucketResolver>,
  ): { operators: LineBalancePlanOp[]; items: LineBalancePlanItem[] } {
    const operators: LineBalancePlanOp[] = [];
    const items: LineBalancePlanItem[] = [];
    snapshot.stations.forEach((station, stationIndex) => {
      const opCode = `OP${String(stationIndex + 1).padStart(2, '0')}`;
      const machineOnly = station.operation_mode === 'machine_only';
      if (!machineOnly) {
        operators.push(this.makeOperator(
          tenantId, planId, opCode, stationIndex + 1, station.station_name_snapshot ?? null,
        ));
      }
      let stationOrder = 0;
      let opOrder = 0;
      const stationElements = snapshot.elements
        .filter((element) => element.station_id === station.station_id && element.bol_version === station.bol_version);
      for (const element of stationElements) {
        const elementCycles = snapshot.cycles.filter((cycle) =>
          cycle.station_id === element.station_id
          && cycle.bol_version === element.bol_version
          && (element.segment_id
            ? cycle.segment_id === element.segment_id
            : cycle.segment_id == null));
        const normalizedTime = periodicUnitStandardTime(element, elementCycles);
        const activities = derivePlanSourceActivities(element, normalizedTime, resolveBucket);
        const stationStep = ++stationOrder;
        const operatorStep = machineOnly ? stationStep : ++opOrder;
        const parallelGroup = activities.length > 1 ? randomUUID() : null;
        for (const activity of activities) {
          items.push(this.makeItem({
            tenantId,
            planId,
            station,
            opCode: machineOnly ? '' : opCode,
            stationOrder: stationStep,
            opOrder: operatorStep,
            sourceElementId: element.element_id,
            sourceSegmentId: element.segment_id,
            sourceSeq: element.seq,
            description: activity.description,
            sourceStdTime: activity.timeCategory === 'machine'
              ? activity.standardTime
              : Number(element.std_time),
            standardTime: activity.standardTime,
            activityKind: element.activity_kind === 'periodic' ? 'periodic' : 'cycle',
            frequencyQty: Number(element.frequency_qty ?? 1),
            frequencyUnit: element.frequency_unit === 'cycle' ? 'cycle' : 'piece',
            timeCategory: activity.timeCategory,
            parallelGroup,
            waitMode: activity.waitMode,
            operatorRequired: false,
          }));
        }
      }
    });
    return { operators, items };
  }

  async detail(taskId: string, planId: string, user: AuthUser, snapshotOverride?: SourceSnapshot) {
    const task = await findReadableTask(this.ds, taskId, user);
    const plan = await this.findPlan(taskId, planId, user.tenantId);
    const [operators, items, snapshot] = await Promise.all([
      this.ds.getRepository(LineBalancePlanOp).find({
        where: { tenant_id: user.tenantId, plan_id: planId } as any,
        order: { seq_no: 'ASC' },
      }),
      this.ds.getRepository(LineBalancePlanItem).find({
        where: { tenant_id: user.tenantId, plan_id: planId } as any,
        order: { station_id: 'ASC', station_order: 'ASC', op_order: 'ASC' },
      }),
      snapshotOverride ? Promise.resolve(snapshotOverride) : this.loadSourceSnapshot(task, user),
    ]);
    const stationMap = new Map(snapshot.stations.map((station) => [station.station_id, station]));
    const resolveBucket = makeBucketResolver(this.rules.getActive('motion_standard').json);
    const sourceElementIds = new Set(snapshot.elements.map((element) => element.element_id));
    const draftItems = plan.status === 'draft'
      ? items.filter((row) => !row.source_element_id || sourceElementIds.has(row.source_element_id))
      : items;
    const projectedItems = plan.status === 'draft'
      ? projectDraftPlanItems(draftItems, snapshot.elements, resolveBucket)
      : items;
    const sourceActorKindById = new Map(snapshot.elements.map((element) => [
      element.element_id,
      element.actor_kind ?? 'person',
    ] as const));
    const machineOnlyOpCodes = new Set(projectedItems
      .filter((row) => stationMap.get(row.station_id)?.operation_mode === 'machine_only' && row.op_code)
      .map((row) => row.op_code));
    const personWorkOpCodes = new Set(projectedItems
      .filter((row) => {
        const operationMode = stationMap.get(row.station_id)?.operation_mode ?? 'person_only';
        return isOperatorTime({ ...row, station_operation_mode: operationMode }) && Boolean(row.op_code);
      })
      .map((row) => row.op_code));
    const effectiveOperators = snapshot.stations.some((station) => station.operation_mode !== 'machine_only')
      ? operators.filter((operator) =>
        !machineOnlyOpCodes.has(operator.op_code) || personWorkOpCodes.has(operator.op_code))
      : [];
    const effectiveItems = projectedItems.map((row) => {
      const operationMode = stationMap.get(row.station_id)?.operation_mode ?? 'person_only';
      return Object.assign(row, {
        ...(operationMode === 'machine_only' ? { op_code: '', operator_required: 0 } : {}),
        source_actor_kind: row.source_element_id
          ? sourceActorKindById.get(row.source_element_id) ?? null
          : null,
        station_operation_mode: operationMode,
      });
    });
    const effectiveDependencies = this.buildDependencies(user.tenantId, planId, effectiveItems);
    const stations: PlanningStation[] = snapshot.stations.map((station) => ({
      station_id: station.station_id,
      station_code: station.station_code_snapshot ?? station.station_id,
      station_name: station.station_name_snapshot ?? station.station_id,
      seq_no: station.seq_no,
      operation_mode: station.operation_mode,
    }));
    const analysis = analyzeLineBalancePlan(
      stations,
      effectiveOperators.map((row): PlanningOperator => ({ op_code: row.op_code, seq_no: row.seq_no, label: row.label })),
      effectiveItems.map((row): PlanningItem => ({
        item_id: row.item_id,
        station_id: row.station_id,
        op_code: row.op_code,
        time_category: row.time_category,
        standard_time_s: Number(row.standard_time_s),
        station_order: row.station_order,
        op_order: row.op_order,
        parallel_group: row.parallel_group,
        wait_mode: row.wait_mode,
        operator_required: row.operator_required,
        source_actor_kind: row.source_actor_kind,
        station_operation_mode: row.station_operation_mode,
      })),
      plan.takt_s == null ? null : Number(plan.takt_s),
      effectiveDependencies.map((row) => ({
        predecessor_item_id: row.predecessor_item_id,
        successor_item_id: row.successor_item_id,
      })),
    );
    const constraintIssues = evaluatePlanningConstraints({
      stations: stations.map((station) => ({
        station_id: station.station_id,
        seq_no: station.seq_no,
        station_code: station.station_code,
        station_name: station.station_name,
        operation_mode: station.operation_mode,
      })),
      elements: snapshot.elements.map((element) => ({
        element_id: element.element_id,
        station_id: element.station_id,
        type: element.type,
      })),
      items: effectiveItems.map((row) => ({
        item_id: row.item_id,
        station_id: row.station_id,
        station_order: Number(row.station_order),
        op_order: Number(row.op_order),
        time_category: row.time_category,
        standard_time_s: Number(row.standard_time_s),
        source_element_id: row.source_element_id,
      })),
      expectations: this.sourceTimeExpectations(snapshot, resolveBucket),
      takt_s: plan.takt_s == null ? null : Number(plan.takt_s),
      line_bottleneck_s: analysis.line_bottleneck_s,
      rule: await this.routeRuleFor(taskId, user),
    });
    const canEdit = await this.canEditTask(task, user);
    return {
      plan,
      operators: effectiveOperators,
      items: effectiveItems,
      dependencies: effectiveDependencies,
      source_is_current: snapshot.fingerprint === plan.source_fingerprint,
      analysis: this.withEmptyPlanIssue(
        analysis, effectiveOperators.length, effectiveItems.length, effectiveItems.some(isOperatorTime),
        constraintIssues,
      ),
      task_owner_user_id: task.owner_user_id,
      can_edit: canEdit,
      can_approve: task.owner_user_id === user.userId,
      stations: stations.map((station) => ({
        station_id: station.station_id,
        station_code: station.station_code,
        station_name: station.station_name,
        seq_no: station.seq_no,
        operation_mode: station.operation_mode,
      })),
    };
  }

  async itemRemovalHistory(taskId: string, planId: string, query: string | undefined, page: number, user: AuthUser) {
    await findReadableTask(this.ds, taskId, user);
    await this.findPlan(taskId, planId, user.tenantId);
    const builder = this.ds.getRepository(AuditLog).createQueryBuilder('a')
      .where('a.tenant_id = :tenantId', { tenantId: user.tenantId })
      .andWhere('a.task_id = :taskId', { taskId })
      .andWhere('a.entity = :entity', { entity: 'line_balance_plan_item' })
      .andWhere('a.entity_id = :planId', { planId })
      .andWhere('a.action = :action', { action: 'line_balance_plan_item_remove' })
      .orderBy('a.created_at', 'DESC')
      .skip((page - 1) * 100)
      .take(100);
    const search = query?.trim();
    if (search) {
      builder.andWhere(
        '(a.before_json LIKE :search OR a.after_json LIKE :search OR a.username LIKE :search)',
        { search: `%${search}%` },
      );
    }
    const [rows, total] = await builder.getManyAndCount();
    return {
      page,
      page_size: 100,
      total,
      items: rows.map((row) => {
        const before = row.before_json ? JSON.parse(row.before_json) : {};
        const after = row.after_json ? JSON.parse(row.after_json) : {};
        return {
          log_id: row.log_id,
          operator: row.username ?? '系统',
          created_at: row.created_at,
          ...(before.item ?? {}),
          reason: after.reason ?? '',
        };
      }),
    };
  }

  async preview(taskId: string, planId: string, dto: SaveLineBalancePlanDto, user: AuthUser) {
    const task = await this.assertPlanEditor(taskId, user);
    const plan = await this.findPlan(taskId, planId, user.tenantId);
    if (plan.status !== 'draft') throw new ConflictException('只有草稿方案可以预览修改');
    const snapshot = await this.loadSourceSnapshot(task, user);
    const resolveBucket = makeBucketResolver(this.rules.getActive('motion_standard').json);
    const operators: PlanningOperator[] = (dto.operators ?? []).map((row, index) => ({
      op_code: row.op_code.trim().toUpperCase(),
      seq_no: row.seq_no ?? index + 1,
      label: row.label?.trim() || null,
    }));
    const sourceActorKindById = new Map(snapshot.elements.map((element) => [
      element.element_id,
      element.actor_kind ?? 'person',
    ] as const));
    const items: PlanningItem[] = (dto.items ?? []).map((row, index) => ({
      item_id: row.item_id ?? `preview-${index + 1}`,
      station_id: row.station_id,
      op_code: row.op_code,
      time_category: row.time_category ?? null,
      standard_time_s: Number(row.standard_time_s),
      station_order: row.station_order,
      op_order: row.op_order,
      parallel_group: row.parallel_group?.trim() || null,
      wait_mode: row.wait_mode ?? null,
      walk_from_station_id: row.walk_from_station_id ?? null,
      walk_to_station_id: row.walk_to_station_id ?? null,
      operator_required: row.operator_required === true ? 1 : 0,
      source_actor_kind: row.source_element_id
        ? sourceActorKindById.get(row.source_element_id) ?? 'person'
        : null,
      station_operation_mode: snapshot.stations.find((station) => station.station_id === row.station_id)?.operation_mode
        ?? 'person_only',
    }));
    if (new Set(items.map((item) => item.item_id)).size !== items.length) {
      throw new BadRequestException('预览中的计划作业 ID 必须唯一');
    }
    const takt = dto.takt_s == null ? plan.takt_s : Number(dto.takt_s);
    const analysis = analyzeLineBalancePlan(
      snapshot.stations.map((station) => ({
        station_id: station.station_id,
        station_code: station.station_code_snapshot ?? station.station_id,
        station_name: station.station_name_snapshot ?? station.station_id,
        seq_no: station.seq_no,
        operation_mode: station.operation_mode,
      })),
      operators,
      items,
      takt == null ? null : Number(takt),
      buildPlanningDependencies(items),
    );
    const constraintIssues = evaluatePlanningConstraints({
      stations: snapshot.stations.map((station) => ({
        station_id: station.station_id,
        seq_no: station.seq_no,
        station_code: station.station_code_snapshot,
        station_name: station.station_name_snapshot,
        operation_mode: station.operation_mode,
      })),
      elements: snapshot.elements.map((element) => ({
        element_id: element.element_id,
        station_id: element.station_id,
        type: element.type,
      })),
      items: (dto.items ?? []).map((row, index) => ({
        item_id: row.item_id ?? `preview-${index + 1}`,
        station_id: row.station_id,
        station_order: Number(row.station_order),
        op_order: Number(row.op_order),
        time_category: row.time_category ?? null,
        standard_time_s: Number(row.standard_time_s),
        source_element_id: row.source_element_id ?? null,
      })),
      expectations: this.sourceTimeExpectations(snapshot, resolveBucket),
      takt_s: takt == null ? null : Number(takt),
      line_bottleneck_s: analysis.line_bottleneck_s,
      rule: await this.routeRuleFor(taskId, user),
    });
    return {
      analysis: this.withEmptyPlanIssue(
        analysis, operators.length, items.length, items.some(isOperatorTime), constraintIssues,
      ),
      source_is_current: snapshot.fingerprint === plan.source_fingerprint,
    };
  }

  async save(taskId: string, planId: string, dto: SaveLineBalancePlanDto, user: AuthUser) {
    const task = await this.assertPlanEditor(taskId, user);
    const plan = await this.findPlan(taskId, planId, user.tenantId);
    if (plan.status !== 'draft') throw new ConflictException('只有草稿方案可以编辑；请复制为新版本后再修改');
    const snapshot = await this.loadSourceSnapshot(task, user);
    const before = await this.detail(taskId, planId, user, snapshot);
    const stationMap = new Map(snapshot.stations.map((row) => [row.station_id, row]));
    const existingItems = await this.ds.getRepository(LineBalancePlanItem).find({
      where: { tenant_id: user.tenantId, plan_id: planId } as any,
    });
    const existingItemsById = new Map(existingItems.map((row) => [row.item_id, row]));
    const existingItemIds = new Set(existingItemsById.keys());
    const requestedRemovals = dto.removed_items ?? [];
    const requestedRemovalById = new Map<string, PlanItemRemovalInput>();
    for (const removal of requestedRemovals) {
      const itemId = removal.item_id?.trim();
      if (itemId) {
        if (requestedRemovalById.has(itemId)) throw new BadRequestException('删除记录中存在重复的动作要素');
        requestedRemovalById.set(itemId, removal);
        if (!existingItemsById.has(itemId)
          && (!removal.source_derived || !removal.source_element_id
            || !snapshot.elements.some((row) => row.element_id === removal.source_element_id))) {
          throw new BadRequestException('删除记录中的动作要素不属于当前方案');
        }
      }
      if (removal.source_element_id && !snapshot.elements.some((row) => row.element_id === removal.source_element_id)) {
        throw new BadRequestException('删除记录的来源动作不属于任务锁定版本');
      }
      if (!stationMap.has(removal.station_id)) throw new BadRequestException('删除记录的工位不属于当前任务');
      if (typeof removal.reason !== 'string' || removal.reason.trim().length < 2) {
        throw new BadRequestException('删除动作要素必须填写至少 2 个字符的原因');
      }
    }
    const submittedItemIds = new Set((dto.items ?? []).map((row) => row.item_id).filter((id): id is string => Boolean(id)));
    const automaticallyRemoved = existingItems.filter((existing) => {
      if (submittedItemIds.has(existing.item_id)) return false;
      const stillRepresented = !requestedRemovalById.has(existing.item_id)
        && existing.source_element_id && (dto.items ?? []).some((input) =>
        input.source_element_id === existing.source_element_id
        && input.station_id === existing.station_id
        && input.time_category === existing.time_category);
      return !stillRepresented;
    });
    const explicitRemovalIds = new Set(requestedRemovalById.keys());
    const missingRemovalReason = automaticallyRemoved.find((row) =>
      !explicitRemovalIds.has(row.item_id)
      && !(row.source_element_id && !snapshot.elements.some((element) => element.element_id === row.source_element_id)));
    if (missingRemovalReason) {
      throw new BadRequestException('删除动作要素必须填写原因后再保存方案');
    }
    if (requestedRemovals.some((removal) => removal.item_id && submittedItemIds.has(removal.item_id))) {
      throw new BadRequestException('删除记录与当前方案内容不一致，请刷新后重试');
    }
    const opCodes = new Set<string>();
    const operators = (dto.operators ?? []).map((input, index) => {
      const code = input.op_code.trim().toUpperCase();
      if (!/^OP\d{2,3}$/.test(code) || opCodes.has(code)) {
        throw new BadRequestException('OP 编号必须唯一且符合 OP01…OP999 格式');
      }
      opCodes.add(code);
      return this.makeOperator(user.tenantId, planId, code, input.seq_no ?? index + 1, input.label ?? null);
    });
    const items = (dto.items ?? []).map((input, index) => {
      const station = stationMap.get(input.station_id);
      if (!station) throw new BadRequestException(`计划作业 ${index + 1} 的工位不属于该任务`);
      const machineOnly = station.operation_mode === 'machine_only';
      if (machineOnly && input.time_category !== 'machine') {
        throw new BadRequestException(`纯设备工位的计划作业 ${index + 1} 必须是 Machine 类别`);
      }
      if (machineOnly && input.operator_required === true) {
        throw new BadRequestException(`纯设备工位的计划作业 ${index + 1} 不能要求人员看守或分配 OP`);
      }
      const opCode = machineOnly ? '' : input.op_code.trim().toUpperCase();
      const requiresOperator = isOperatorTime({
        time_category: input.time_category ?? null,
        wait_mode: input.wait_mode ?? null,
        operator_required: input.operator_required === true ? 1 : 0,
        station_operation_mode: station.operation_mode,
      });
      if ((requiresOperator && !opCodes.has(opCode)) || (opCode && !opCodes.has(opCode))) {
        throw new BadRequestException(`计划作业 ${index + 1} 的 OP 不在方案中`);
      }
      if (input.source_element_id && !snapshot.elements.some((row) => row.element_id === input.source_element_id)) {
        throw new BadRequestException(`计划作业 ${index + 1} 的来源动作不属于任务锁定版本`);
      }
      const sourceElement = snapshot.elements.find((row) => row.element_id === input.source_element_id);
      if (input.source_segment_id && sourceElement?.segment_id !== input.source_segment_id) {
        throw new BadRequestException(`计划作业 ${index + 1} 的作业段与来源动作不一致`);
      }
      if (input.item_id && !existingItemIds.has(input.item_id)) {
        throw new BadRequestException(`计划作业 ${index + 1} 的 ID 不属于当前方案`);
      }
      const time = Number(input.standard_time_s);
      if (!Number.isFinite(time) || time < 0) throw new BadRequestException(`计划作业 ${index + 1} 的标准时间无效`);
      return this.makeItem({
        tenantId: user.tenantId,
        planId,
        station,
        opCode,
        stationOrder: input.station_order,
        opOrder: input.op_order,
        sourceElementId: input.source_element_id ?? null,
        sourceSegmentId: input.source_segment_id ?? null,
        sourceSeq: input.source_seq ?? null,
        description: input.description.trim(),
        sourceStdTime: Number(sourceElement?.std_time ?? 0),
        standardTime: time,
        activityKind: input.activity_kind,
        frequencyQty: Number(input.frequency_qty),
        frequencyUnit: input.frequency_unit,
        itemId: input.item_id ?? randomUUID(),
        timeCategory: input.time_category ?? null,
        parallelGroup: input.parallel_group?.trim() || null,
        waitMode: input.wait_mode ?? null,
        walkFrom: input.walk_from_station_id ?? null,
        walkTo: input.walk_to_station_id ?? null,
        operatorRequired: machineOnly ? false : input.operator_required === true,
      });
    });
    if (new Set(items.map((item) => item.item_id)).size !== items.length) {
      throw new BadRequestException('计划作业 ID 必须唯一');
    }
    const takt = dto.takt_s == null ? plan.takt_s : Number(dto.takt_s);
    if (takt != null && (!Number.isFinite(takt) || takt <= 0)) throw new BadRequestException('客户 takt 必须大于 0 秒');
    const dependencies = this.buildDependencies(user.tenantId, planId, items);
    const dependencyIssue = this.findDependencyCycle(items, dependencies);
    if (dependencyIssue) throw new BadRequestException(dependencyIssue);

    await this.ds.transaction(async (manager) => {
      const planRepo = manager.getRepository(LineBalancePlan);
      const current = await planRepo.findOne({
        where: { plan_id: planId, task_id: taskId, tenant_id: user.tenantId } as any,
      });
      if (!current || current.status !== 'draft') throw new ConflictException('方案状态已变更，请刷新后重试');
      await manager.getRepository(LineBalancePlanDependency).delete({ tenant_id: user.tenantId, plan_id: planId } as any);
      await manager.getRepository(LineBalancePlanItem).delete({ tenant_id: user.tenantId, plan_id: planId } as any);
      await manager.getRepository(LineBalancePlanOp).delete({ tenant_id: user.tenantId, plan_id: planId } as any);
      current.plan_name = String(dto.plan_name ?? current.plan_name).trim().slice(0, 128) || current.plan_name;
      current.takt_s = takt;
      await planRepo.save(current);
      for (const batch of splitIntoBatches(operators, ENTITY_WRITE_BATCH_SIZE)) {
        await manager.getRepository(LineBalancePlanOp).save(batch);
      }
      for (const batch of splitIntoBatches(items, ENTITY_WRITE_BATCH_SIZE)) {
        await manager.getRepository(LineBalancePlanItem).save(batch);
      }
      for (const batch of splitIntoBatches(dependencies, ENTITY_WRITE_BATCH_SIZE)) {
        await manager.getRepository(LineBalancePlanDependency).save(batch);
      }
      const auditEntries = requestedRemovals.map((removal) => {
        const existing = removal.item_id ? existingItemsById.get(removal.item_id) : undefined;
        const station = stationMap.get(existing?.station_id ?? removal.station_id);
        const itemSnapshot = {
          item_id: existing?.item_id ?? removal.item_id ?? null,
          source_element_id: existing?.source_element_id ?? removal.source_element_id ?? null,
          source_segment_id: existing?.source_segment_id ?? removal.source_segment_id ?? null,
          source_seq: existing?.source_seq ?? removal.source_seq ?? null,
          description: existing?.description ?? removal.description,
          station_id: existing?.station_id ?? removal.station_id,
          station_code_snapshot: existing?.station_code_snapshot ?? station?.station_code_snapshot ?? removal.station_code_snapshot ?? '',
          station_name_snapshot: existing?.station_name_snapshot ?? station?.station_name_snapshot ?? removal.station_name_snapshot ?? '',
          op_code: existing?.op_code ?? removal.op_code,
          time_category: existing?.time_category ?? removal.time_category ?? null,
          standard_time_s: Number(existing?.standard_time_s ?? removal.standard_time_s),
        };
        return manager.getRepository(AuditLog).create({
          log_id: randomUUID(),
          tenant_id: user.tenantId,
          user_id: user.userId,
          username: user.username,
          action: 'line_balance_plan_item_remove',
          entity: 'line_balance_plan_item',
          entity_id: planId,
          task_id: taskId,
          before_json: JSON.stringify({ item: itemSnapshot }),
          after_json: JSON.stringify({ reason: removal.reason.trim() }),
          ip: null,
        });
      });
      const staleSourceEntries = automaticallyRemoved
        .filter((row) => row.source_element_id
          && !snapshot.elements.some((element) => element.element_id === row.source_element_id))
        .map((row) => manager.getRepository(AuditLog).create({
          log_id: randomUUID(),
          tenant_id: user.tenantId,
          user_id: user.userId,
          username: user.username,
          action: 'line_balance_plan_item_remove',
          entity: 'line_balance_plan_item',
          entity_id: planId,
          task_id: taskId,
          before_json: JSON.stringify({ item: {
            item_id: row.item_id,
            source_element_id: row.source_element_id,
            source_segment_id: row.source_segment_id,
            source_seq: row.source_seq,
            description: row.description,
            station_id: row.station_id,
            station_code_snapshot: row.station_code_snapshot,
            station_name_snapshot: row.station_name_snapshot,
            op_code: row.op_code,
            time_category: row.time_category,
            standard_time_s: Number(row.standard_time_s),
          } }),
          after_json: JSON.stringify({ reason: '来源动作已不在任务当前锁定版本，保存时随方案更新移除' }),
          ip: null,
        }));
      if (auditEntries.length + staleSourceEntries.length > 0) {
        const auditRepo = manager.getRepository(AuditLog);
        for (const batch of splitIntoBatches([...auditEntries, ...staleSourceEntries], ENTITY_WRITE_BATCH_SIZE)) {
          await auditRepo.save(batch);
        }
      }
    });
    const after = await this.detail(taskId, planId, user);
    await this.writePlanAudit({
      user,
      taskId,
      planId,
      action: 'line_balance_plan_save',
      before: this.planAuditSnapshot(before),
      after: {
        ...this.planAuditSnapshot(after),
        removed_item_count: requestedRemovals.length,
        stale_removed_item_count: automaticallyRemoved.length,
      },
    });
    return after;
  }

  async clone(taskId: string, planId: string, user: AuthUser) {
    const task = await this.assertPlanEditor(taskId, user);
    const source = await this.findPlan(taskId, planId, user.tenantId);
    const snapshot = await this.loadSourceSnapshot(task, user);
    const bundle = await this.detail(taskId, planId, user, snapshot);
    const newPlanId = randomUUID();
    const resolveBucket = makeBucketResolver(this.rules.getActive('motion_standard').json);
    const seed = this.seedSourcePlan(snapshot, user.tenantId, newPlanId, resolveBucket);
    const currentElementIds = new Set(snapshot.elements.map((element) => element.element_id));
    const retainedRows = bundle.items.filter((row) =>
      !row.source_element_id || currentElementIds.has(row.source_element_id));
    const existingSourceKeys = new Set(retainedRows
      .filter((row) => Boolean(row.source_element_id))
      .map((row) => `${row.source_element_id}\u0000${row.time_category ?? ''}`));
    const currentStations = new Map(snapshot.stations.map((station) => [station.station_id, station]));
    const latestSourceItems = new Map<string, LineBalancePlanItem[]>();
    for (const seedItem of seed.items) {
      if (!seedItem.source_element_id) continue;
      const list = latestSourceItems.get(seedItem.source_element_id) ?? [];
      list.push(seedItem);
      latestSourceItems.set(seedItem.source_element_id, list);
    }
    const plan = this.makePlan({
      planId: newPlanId,
      taskId,
      tenantId: user.tenantId,
      planName: `${source.plan_name}（副本）`,
      versionNo: 0,
      parentPlanId: source.plan_id,
      sourceFingerprint: snapshot.fingerprint,
      taktS: snapshot.commonTakt,
      createdBy: user.userId,
    });
    const operators = bundle.operators.map((row) =>
      this.makeOperator(user.tenantId, newPlanId, row.op_code, row.seq_no, row.label));
    const items = retainedRows.map((row) => {
      const sourceItem = row.source_element_id
        ? pickSourceItem(latestSourceItems.get(row.source_element_id) ?? [], row.time_category)
        : undefined;
      const station = sourceItem
        ? currentStations.get(sourceItem.station_id)
        : bundle.stations.find((candidate) => candidate.station_id === row.station_id);
      if (!station) throw new ConflictException(`来源方案工位 ${row.station_id} 已不在任务中`);
      const sourceStandardTime = Number(sourceItem?.source_std_time_s ?? row.source_std_time_s);
      const existingStandardTime = Number(row.standard_time_s);
      const keepPlanTime = !sourceItem
        || Math.abs(existingStandardTime - sourceStandardTime) > 0.005;
      return this.makeItem({
        tenantId: user.tenantId,
        planId: newPlanId,
        station: {
          station_id: station.station_id,
          station_code_snapshot: 'station_code_snapshot' in station
            ? station.station_code_snapshot : station.station_code,
          station_name_snapshot: 'station_name_snapshot' in station
            ? station.station_name_snapshot : station.station_name,
        } as TaskStation,
        opCode: row.op_code,
        stationOrder: row.station_order,
        opOrder: row.op_order,
        sourceElementId: sourceItem?.source_element_id ?? row.source_element_id,
        sourceSegmentId: sourceItem?.source_segment_id ?? row.source_segment_id,
        sourceSeq: sourceItem?.source_seq ?? row.source_seq,
        description: sourceItem?.description ?? row.description,
        sourceStdTime: Number(sourceItem?.source_std_time_s ?? row.source_std_time_s),
        standardTime: keepPlanTime ? existingStandardTime : Number(sourceItem!.standard_time_s),
        activityKind: sourceItem?.activity_kind ?? row.activity_kind,
        frequencyQty: Number(sourceItem?.frequency_qty ?? row.frequency_qty),
        frequencyUnit: sourceItem?.frequency_unit ?? row.frequency_unit,
        timeCategory: sourceItem?.time_category ?? row.time_category,
        parallelGroup: row.parallel_group,
        waitMode: row.wait_mode ?? sourceItem?.wait_mode,
        walkFrom: row.walk_from_station_id,
        walkTo: row.walk_to_station_id,
        operatorRequired: Number(row.operator_required) === 1,
      });
    });

    const stationOperator = new Map<string, string>();
    const stationRows = [...items].sort((a, b) =>
      Number(a.station_order) - Number(b.station_order) || Number(a.op_order) - Number(b.op_order));
    for (const row of stationRows) {
      if (currentStations.get(row.station_id)?.operation_mode === 'machine_only' || !row.op_code) continue;
      if (!stationOperator.has(row.station_id)) stationOperator.set(row.station_id, row.op_code);
    }

    const usedOpCodes = new Set(operators.map((operator) => operator.op_code));
    let nextOperatorSeq = Math.max(0, ...operators.map((operator) => Number(operator.seq_no))) + 1;
    const allocateOperator = (station: TaskStation) => {
      while (usedOpCodes.has(`OP${String(nextOperatorSeq).padStart(2, '0')}`)) nextOperatorSeq += 1;
      if (nextOperatorSeq > 999) throw new ConflictException('方案 OP 角色已达到上限');
      const opCode = `OP${String(nextOperatorSeq).padStart(2, '0')}`;
      operators.push(this.makeOperator(
        user.tenantId, newPlanId, opCode, nextOperatorSeq, station.station_name_snapshot ?? null,
      ));
      usedOpCodes.add(opCode);
      nextOperatorSeq += 1;
      return opCode;
    };

    const stationOrder = new Map<string, number>();
    const operatorOrder = new Map<string, number>();
    for (const row of items) {
      stationOrder.set(row.station_id, Math.max(
        stationOrder.get(row.station_id) ?? 0,
        Number(row.station_order) || 0,
      ));
      if (row.op_code) {
        operatorOrder.set(row.op_code, Math.max(
          operatorOrder.get(row.op_code) ?? 0,
          Number(row.op_order) || 0,
        ));
      }
    }
    for (const [stationId, order] of stationOrder) stationOrder.set(stationId, order + 1);
    for (const [opCode, order] of operatorOrder) operatorOrder.set(opCode, order + 1);

    const sourceStep = new Map<string, { stationOrder: number; opOrder: number }>();
    for (const row of seed.items) {
      if (!row.source_element_id || existingSourceKeys.has(
        `${row.source_element_id}\u0000${row.time_category ?? ''}`,
      )) continue;
      const station = currentStations.get(row.station_id);
      if (!station) throw new ConflictException(`最新任务数据中的工位 ${row.station_id} 不存在`);
      const machineOnly = station.operation_mode === 'machine_only';
      let opCode = machineOnly ? '' : stationOperator.get(row.station_id) ?? '';
      if (!machineOnly && !opCode) {
        opCode = allocateOperator(station);
        stationOperator.set(row.station_id, opCode);
      }
      const stepKey = `${row.station_id}\u0000${row.source_element_id}`;
      let step = sourceStep.get(stepKey);
      if (!step) {
        step = {
          stationOrder: stationOrder.get(row.station_id) ?? 1,
          opOrder: machineOnly ? stationOrder.get(row.station_id) ?? 1 : operatorOrder.get(opCode) ?? 1,
        };
        sourceStep.set(stepKey, step);
        stationOrder.set(row.station_id, step.stationOrder + 1);
        if (opCode) operatorOrder.set(opCode, step.opOrder + 1);
      }
      items.push(this.makeItem({
        tenantId: user.tenantId,
        planId: newPlanId,
        station,
        opCode,
        stationOrder: step.stationOrder,
        opOrder: step.opOrder,
        sourceElementId: row.source_element_id,
        sourceSegmentId: row.source_segment_id,
        sourceSeq: row.source_seq,
        description: row.description,
        sourceStdTime: Number(row.source_std_time_s),
        standardTime: Number(row.standard_time_s),
        activityKind: row.activity_kind,
        frequencyQty: Number(row.frequency_qty),
        frequencyUnit: row.frequency_unit,
        timeCategory: row.time_category,
        parallelGroup: row.parallel_group,
        waitMode: row.wait_mode,
        walkFrom: row.walk_from_station_id,
        walkTo: row.walk_to_station_id,
        operatorRequired: Number(row.operator_required) === 1,
      }));
    }
    const dependencies = this.buildDependencies(user.tenantId, newPlanId, items);
    await this.ds.transaction(async (manager) => {
      plan.version_no = await this.nextPlanVersion(manager, user.tenantId, taskId);
      await manager.getRepository(LineBalancePlan).save(plan);
      for (const batch of splitIntoBatches(operators, ENTITY_WRITE_BATCH_SIZE)) {
        await manager.getRepository(LineBalancePlanOp).save(batch);
      }
      for (const batch of splitIntoBatches(items, ENTITY_WRITE_BATCH_SIZE)) {
        await manager.getRepository(LineBalancePlanItem).save(batch);
      }
      for (const batch of splitIntoBatches(dependencies, ENTITY_WRITE_BATCH_SIZE)) {
        await manager.getRepository(LineBalancePlanDependency).save(batch);
      }
    });
    const cloned = await this.detail(taskId, newPlanId, user);
    await this.writePlanAudit({
      user,
      taskId,
      planId: newPlanId,
      action: 'line_balance_plan_clone',
      before: { ...this.planAuditSnapshot(bundle), parent_plan_id: bundle.plan?.plan_id ?? source.plan_id ?? null },
      after: this.planAuditSnapshot(cloned),
    });
    return cloned;
  }

  async deleteDraft(taskId: string, planId: string, user: AuthUser) {
    await this.assertPlanEditor(taskId, user);
    await this.ds.transaction(async (manager) => {
      const planRepo = manager.getRepository(LineBalancePlan);
      const plan = await planRepo.findOne({
        where: { plan_id: planId, task_id: taskId, tenant_id: user.tenantId } as any,
      });
      if (!plan) throw new NotFoundException('产线平衡方案不存在');
      if (plan.status !== 'draft') throw new ConflictException('只有草稿方案可以删除');
      const childCount = await planRepo.count({
        where: { parent_plan_id: planId, task_id: taskId, tenant_id: user.tenantId } as any,
      });
      if (childCount > 0) {
        throw new ConflictException('该方案已有后续副本引用，不能删除；请保留版本链');
      }

      await manager.getRepository(LineBalancePlanDependency).delete({
        tenant_id: user.tenantId, plan_id: planId,
      } as any);
      await manager.getRepository(LineBalancePlanItem).delete({
        tenant_id: user.tenantId, plan_id: planId,
      } as any);
      await manager.getRepository(LineBalancePlanOp).delete({
        tenant_id: user.tenantId, plan_id: planId,
      } as any);
      const result = await planRepo.delete({
        plan_id: planId, task_id: taskId, tenant_id: user.tenantId, status: 'draft',
      } as any);
      if (result.affected !== 1) throw new ConflictException('方案状态已变更，请刷新后重试');
    });
    return { plan_id: planId, deleted: true };
  }

  async submit(taskId: string, planId: string, user: AuthUser) {
    await this.assertPlanEditor(taskId, user);
    const bundle = await this.detail(taskId, planId, user);
    if (bundle.plan.status !== 'draft') throw new ConflictException('只有草稿方案可以送审');
    this.assertPublishable(bundle);
    const result = await this.ds.getRepository(LineBalancePlan).update(
      { plan_id: planId, task_id: taskId, tenant_id: user.tenantId, status: 'draft' } as any,
      { status: 'in_review', submitted_by_user_id: user.userId, submitted_at: new Date(), review_note: null },
    );
    if (!result.affected) throw new ConflictException('方案状态已变更，请刷新后重试');
    const submitted = await this.detail(taskId, planId, user);
    await this.writePlanAudit({
      user,
      taskId,
      planId,
      action: 'line_balance_plan_submit',
      before: this.planAuditSnapshot(bundle),
      after: this.planAuditSnapshot(submitted),
    });
    return submitted;
  }

  async publish(taskId: string, planId: string, user: AuthUser) {
    const task = await findReadableTask(this.ds, taskId, user);
    if (task.owner_user_id !== user.userId) throw new ForbiddenException('只有任务负责人可以批准并发布方案');
    const bundle = await this.detail(taskId, planId, user);
    if (bundle.plan.status !== 'in_review') throw new ConflictException('只有待审批方案可以批准');
    this.assertPublishable(bundle);
    const superseded = await this.ds.getRepository(LineBalancePlan).findOne({
      where: { tenant_id: user.tenantId, task_id: taskId, status: 'published' } as any,
    });
    await this.ds.transaction('SERIALIZABLE', async (manager) => {
      await manager.getRepository(LineBalancePlan).update(
        { tenant_id: user.tenantId, task_id: taskId, status: 'published' } as any,
        { status: 'superseded' },
      );
      const result = await manager.getRepository(LineBalancePlan).update(
        { plan_id: planId, tenant_id: user.tenantId, task_id: taskId, status: 'in_review' } as any,
        {
          status: 'published',
          published_by_user_id: user.userId,
          published_at: new Date(),
          review_note: null,
        },
      );
      if (!result.affected) throw new ConflictException('方案状态已变更，请刷新后重试');
    });
    const published = await this.detail(taskId, planId, user);
    await this.writePlanAudit({
      user,
      taskId,
      planId,
      action: 'line_balance_plan_publish',
      before: {
        ...this.planAuditSnapshot(bundle),
        superseded_plan_id: superseded?.plan_id ?? null,
        superseded_version_no: superseded?.version_no ?? null,
      },
      after: this.planAuditSnapshot(published),
    });
    return published;
  }

  async reject(taskId: string, planId: string, dto: RejectLineBalancePlanDto, user: AuthUser) {
    const task = await findReadableTask(this.ds, taskId, user);
    if (task.owner_user_id !== user.userId) throw new ForbiddenException('只有任务负责人可以退回方案');
    const note = dto.review_note.trim();
    if (!note) throw new BadRequestException('退回原因不能为空');
    const before = await this.detail(taskId, planId, user);
    const result = await this.ds.getRepository(LineBalancePlan).update(
      { plan_id: planId, task_id: taskId, tenant_id: user.tenantId, status: 'in_review' } as any,
      { status: 'draft', review_note: note },
    );
    if (!result.affected) throw new ConflictException('方案不在待审批状态');
    const rejected = await this.detail(taskId, planId, user);
    await this.writePlanAudit({
      user,
      taskId,
      planId,
      action: 'line_balance_plan_reject',
      before: this.planAuditSnapshot(before),
      after: { ...this.planAuditSnapshot(rejected), review_note: note },
    });
    return rejected;
  }

  private async assertPlanEditor(taskId: string, user: AuthUser): Promise<DecompositionTask> {
    const task = await assertTaskOperable(this.ds, taskId, user);
    if (task.round_type === 'legacy' || task.status === 'archived') {
      throw new ConflictException('历史归集或已归档任务不能创建或修改规划方案');
    }
    return task;
  }

  private async canEditTask(task: DecompositionTask, user: AuthUser): Promise<boolean> {
    if (hasFullAccess(user.roles) || task.owner_user_id === user.userId) return true;
    const member = await this.ds.getRepository(TaskMember).findOne({
      where: { task_id: task.task_id, user_id: user.userId, tenant_id: user.tenantId, status: 'active' } as any,
    });
    return member?.member_role === 'operator';
  }

  private async findPlan(taskId: string, planId: string, tenantId: string): Promise<LineBalancePlan> {
    const plan = await this.ds.getRepository(LineBalancePlan).findOne({
      where: { plan_id: planId, task_id: taskId, tenant_id: tenantId } as any,
    });
    if (!plan) throw new NotFoundException('产线平衡方案不存在');
    return plan;
  }

  private async loadSourceSnapshot(task: DecompositionTask, user: AuthUser): Promise<SourceSnapshot> {
    const stations = await this.ds.getRepository(TaskStation).find({
      where: { task_id: task.task_id, tenant_id: user.tenantId, membership_status: 'active' } as any,
      order: { seq_no: 'ASC' },
    });
    if (stations.length === 0) throw new ConflictException('任务没有有效工位，无法创建产线平衡方案');
    const elementScopes = stations.map((station) => ({
      task_id: task.task_id,
      tenant_id: user.tenantId,
      station_id: station.station_id,
      bol_version: station.bol_version,
    }));
    const elementRepo = this.ds.getRepository(Element);
    const cycleRepo = this.ds.getRepository(CycleObservation);
    const segmentRepo = this.ds.getRepository(DecompositionSegment);
    const allElements: Element[] = [];
    const allCycles: CycleObservation[] = [];
    const allSegments: DecompositionSegment[] = [];
    for (const scopeBatch of splitIntoBatches(elementScopes, SOURCE_SCOPE_BATCH_SIZE)) {
      const [elementBatch, cycleBatch] = await Promise.all([
        elementRepo.find({ where: scopeBatch as any, order: { station_id: 'ASC', seq: 'ASC' } }),
        cycleRepo.find({ where: scopeBatch as any, order: { station_id: 'ASC', cycle_no: 'ASC' } }),
      ]);
      allElements.push(...elementBatch);
      allCycles.push(...cycleBatch);
    }
    allSegments.push(...await segmentRepo.find({
      where: { task_id: task.task_id, tenant_id: user.tenantId } as any,
      order: { station_id: 'ASC', segment_no: 'ASC' },
    }));
    const versionByStation = new Map(stations.map((row) => [row.station_id, row.bol_version]));
    const sourceElements = allElements.filter((row) => versionByStation.get(row.station_id) === row.bol_version);
    const cycles = allCycles.filter((row) => versionByStation.get(row.station_id) === row.bol_version);
    const segments = allSegments.filter((row) =>
      versionByStation.get(row.station_id) === Number(row.bol_version));
    const planningSegments: PlanningSourceSegment[] = segments.map((row) => ({
      segment_id: row.segment_id,
      station_id: row.station_id,
      bol_version: Number(row.bol_version),
      segment_no: Number(row.segment_no),
      include_in_ct: row.include_in_ct,
      is_active: row.is_active,
    }));
    const elements = selectPlanningSourceElements(
      sourceElements.filter((row) => Number(row.outlier_flag) === 0),
      cycles,
      planningSegments,
    );
    const commonTakt = this.commonTakt(stations);
    const fingerprint = createHash('sha256').update(JSON.stringify({
      task_id: task.task_id,
      stations: stations.map((row) => ({
        station_id: row.station_id,
        station_code_snapshot: row.station_code_snapshot,
        station_name_snapshot: row.station_name_snapshot,
        bol_version: row.bol_version,
        operation_mode: row.operation_mode,
        seq_no: row.seq_no,
        tt_snapshot: row.tt_snapshot == null ? null : Number(row.tt_snapshot),
      })),
      elements: sourceElements.map((row) => ({
        element_id: row.element_id,
        station_id: row.station_id,
        bol_version: row.bol_version,
        seq: row.seq,
        start_ms: row.start_ms,
        dur_s: Number(row.dur_s),
        hand: row.hand,
        segment_id: row.segment_id,
        cycle_id: row.cycle_id,
        cycle_action_key: row.cycle_action_key,
        template_element_id: row.template_element_id,
        desc: row.desc,
        type: row.type,
        va_class: row.va_class,
        outlier_flag: Number(row.outlier_flag),
        outlier_reason: row.outlier_reason,
        video_id: row.video_id,
        source: row.source,
        rating: Number(row.rating),
        allowance: Number(row.allowance),
        std_time: Number(row.std_time),
        wait_mode: row.wait_mode,
        activity_kind: row.activity_kind,
        frequency_qty: Number(row.frequency_qty),
        frequency_unit: row.frequency_unit,
        machine_desc: row.machine_desc,
        machine_start_ms: row.machine_start_ms,
        machine_end_ms: row.machine_end_ms,
      })),
      cycles: cycles.map((row) => ({
        cycle_id: row.cycle_id,
        station_id: row.station_id,
        bol_version: row.bol_version,
        segment_id: row.segment_id,
        cycle_no: row.cycle_no,
        good_qty: row.good_qty,
        start_ms: row.start_ms,
        end_ms: row.end_ms,
        status: row.status,
        include_in_stats: row.include_in_stats,
        reason: row.reason,
        composite_sample_id: row.composite_sample_id,
        cycle_template_id: row.cycle_template_id,
      })),
      segments: segments.map((row) => ({
        segment_id: row.segment_id,
        station_id: row.station_id,
        bol_version: row.bol_version,
        segment_no: row.segment_no,
        segment_kind: row.segment_kind,
        is_active: row.is_active,
        include_in_ct: row.include_in_ct,
        is_required: row.is_required,
      })),
    })).digest('hex');
    return { stations, elements, cycles, segments, fingerprint, commonTakt };
  }

  private commonTakt(stations: TaskStation[]): number | null {
    const values = stations.map((row) => Number(row.tt_snapshot));
    if (values.length === 0 || values.some((value) => !Number.isFinite(value) || value <= 0)) return null;
    const first = values[0];
    return values.every((value) => Math.abs(value - first) < 0.01) ? Math.round(first * 100) / 100 : null;
  }

  /** 方案审计快照：版本、状态、来源指纹与关键指标；指标来自同一份分析结果。 */
  private planAuditSnapshot(bundle: {
    plan?: {
      plan_id?: string; version_no?: number | string; status?: string; source_fingerprint?: string | null;
    } | null;
    items?: readonly unknown[] | null;
    operators?: readonly unknown[] | null;
    analysis?: PlanningAnalysis | null;
    source_is_current?: boolean | null;
  } | null | undefined) {
    const analysis = bundle?.analysis ?? null;
    return {
      plan_id: bundle?.plan?.plan_id ?? null,
      version_no: bundle?.plan?.version_no ?? null,
      status: bundle?.plan?.status ?? null,
      source_fingerprint: bundle?.plan?.source_fingerprint ?? null,
      source_is_current: bundle?.source_is_current ?? null,
      item_count: Array.isArray(bundle?.items) ? bundle.items.length : null,
      operator_count: Array.isArray(bundle?.operators) ? bundle.operators.length : null,
      metrics: analysis ? {
        line_bottleneck_s: analysis.line_bottleneck_s,
        takt_s: analysis.takt_s,
        takt_load_pct: analysis.takt_load_pct,
        station_balance_rate: analysis.station_balance_rate,
        operator_balance_rate: analysis.operator_balance_rate,
        smoothness_index: analysis.smoothness_index,
        elapsed_s: analysis.elapsed_s,
        issue_count: analysis.issues?.length ?? 0,
      } : null,
    };
  }

  /** 写方案审计（复用 t_audit_log，不新建表）。 */
  private async writePlanAudit(input: {
    user: AuthUser; taskId: string; planId: string; action: string; before: unknown; after: unknown;
  }): Promise<void> {
    const repo = this.ds.getRepository(AuditLog);
    await repo.save(repo.create({
      log_id: randomUUID(),
      tenant_id: input.user.tenantId,
      user_id: input.user.userId,
      username: input.user.username,
      action: input.action,
      entity: 'line_balance_plan',
      entity_id: input.planId,
      task_id: input.taskId,
      before_json: JSON.stringify(input.before ?? null),
      after_json: JSON.stringify(input.after ?? null),
      ip: null,
    }));
  }

  /** 两个方案版本的只读对比：新增/移除/移动/改时/重组 + 指标 Δ + 工艺路线违规。 */
  async diff(taskId: string, planId: string, baselinePlanId: string, user: AuthUser) {
    const baselineId = String(baselinePlanId ?? '').trim();
    if (!baselineId) throw new BadRequestException('缺少基线方案参数 baseline');
    if (baselineId === planId) throw new BadRequestException('基线方案不能与当前方案相同');
    await findReadableTask(this.ds, taskId, user);
    const [baseline, candidate] = await Promise.all([
      this.detail(taskId, baselineId, user),
      this.detail(taskId, planId, user),
    ]);
    const toSide = (bundle: Awaited<ReturnType<LineBalancePlanningService['detail']>>): PlanDiffSide => ({
      plan: {
        plan_id: bundle.plan.plan_id,
        plan_name: bundle.plan.plan_name,
        version_no: Number(bundle.plan.version_no),
        status: bundle.plan.status,
        source_fingerprint: bundle.plan.source_fingerprint ?? null,
        source_is_current: bundle.source_is_current,
      },
      items: bundle.items.map((row) => ({
        item_id: row.item_id,
        source_element_id: row.source_element_id ?? null,
        description: row.description,
        station_id: row.station_id,
        station_code: bundle.stations.find((station) => station.station_id === row.station_id)?.station_code ?? null,
        op_code: row.op_code,
        station_order: Number(row.station_order),
        op_order: Number(row.op_order),
        parallel_group: row.parallel_group ?? null,
        time_category: row.time_category ?? null,
        standard_time_s: Number(row.standard_time_s),
      })),
      analysis: bundle.analysis,
    });
    return diffLineBalancePlans(toSide(baseline), toSide(candidate));
  }

  /**
   * AI 提案完整链路：取提案（调用方传入或 LLM）→ 校验 → 评分 → 落草稿/拒绝 → 审计。
   * LLM 开关默认关闭；关闭且未传入提案时不发起任何外部请求。
   */
  async handleAiProposal(taskId: string, planId: string, dto: AiProposalRequestDto, user: AuthUser) {
    const task = await this.assertPlanEditor(taskId, user);
    const plan = await this.findPlan(taskId, planId, user.tenantId);
    if (plan.status !== 'draft') throw new ConflictException('只有草稿方案可以应用 AI 提案');
    const snapshot = await this.loadSourceSnapshot(task, user);
    const bundle = await this.detail(taskId, planId, user, snapshot);
    const resolveBucket = makeBucketResolver(this.rules.getActive('motion_standard').json);
    const routeRule = await this.routeRuleFor(taskId, user);
    const context: ProposalValidationContext = {
      plan_id: planId,
      baseline_version_no: Number(plan.version_no),
      stations: bundle.stations as ProposalValidationContext['stations'],
      operators: bundle.operators as ProposalValidationContext['operators'],
      items: bundle.items as unknown as ProposalItem[],
      takt_s: plan.takt_s == null ? null : Number(plan.takt_s),
      elements: snapshot.elements.map((element) => ({
        element_id: element.element_id,
        station_id: element.station_id,
        type: element.type,
      })),
      expectations: this.sourceTimeExpectations(snapshot, resolveBucket),
      rule: routeRule,
      graph: routeRule.graph,
      windows: Object.keys(routeRule.window).length > 0 ? routeRule.window : undefined,
      baseline_analysis: bundle.analysis,
    };

    let model = dto.model ?? null;
    const promptVersion = dto.prompt_version ?? PROPOSAL_PROMPT_VERSION;
    let raw: unknown = dto.proposal ?? null;
    let source: 'provided' | 'llm' = 'provided';
    if (!raw) {
      if (!this.cfg?.aiLineBalanceEnabled || !this.llm) {
        throw new ServiceUnavailableException('线平衡 AI 提案未启用（AI_LINE_BALANCE_ENABLED=false）');
      }
      raw = await this.requestProposal(context);
      source = 'llm';
      model = model ?? this.cfg.aiModel;
    }
    const proposal = this.normalizeProposal(raw, plan, dto, model, promptVersion);
    const result = validateLineBalanceProposal(proposal, context);
    const proposalHash = dto.proposal_hash
      ?? createHash('sha256').update(JSON.stringify(proposal)).digest('hex');
    const proposalDocument = this.proposalDocument(proposal);
    const base = {
      source,
      model,
      prompt_version: promptVersion,
      proposal_hash: proposalHash,
      scorecard: result.scorecard,
      violations: result.violations,
    };

    if (dto.discard) {
      await this.writePlanAudit({
        user,
        taskId,
        planId,
        action: 'line_balance_plan_ai_discard',
        before: this.planAuditSnapshot(bundle),
        after: {
          ...base,
          outcome: 'discarded',
          reason: dto.discard_reason?.trim() || null,
          operations: result.normalized_operations.length,
        },
      });
      return {
        accepted: false,
        applied: false,
        discarded: true,
        plan_id: null,
        source,
        violations: result.violations,
        scorecard: result.scorecard,
        proposal_hash: proposalHash,
        proposal: proposalDocument,
      };
    }

    if (!result.ok) {
      await this.writePlanAudit({
        user,
        taskId,
        planId,
        action: 'line_balance_plan_ai_discard',
        before: this.planAuditSnapshot(bundle),
        after: { ...base, outcome: 'rejected' },
      });
      return {
        accepted: false,
        applied: false,
        plan_id: null,
        source,
        violations: result.violations,
        scorecard: result.scorecard,
        proposal_hash: proposalHash,
        proposal: proposalDocument,
      };
    }

    if (!dto.apply) {
      await this.writePlanAudit({
        user,
        taskId,
        planId,
        action: 'line_balance_plan_ai_propose',
        before: this.planAuditSnapshot(bundle),
        after: { ...base, outcome: 'proposed', operations: result.normalized_operations.length },
      });
      return {
        accepted: true,
        applied: false,
        plan_id: null,
        source,
        violations: result.violations,
        scorecard: result.scorecard,
        proposal_hash: proposalHash,
        proposal: proposalDocument,
      };
    }

    const cloned = await this.clone(taskId, planId, user);
    const saved = await this.save(
      taskId,
      cloned.plan.plan_id,
      this.proposalSaveDto(bundle, result.resulting_items),
      user,
    );
    await this.writePlanAudit({
      user,
      taskId,
      planId: cloned.plan.plan_id,
      action: 'line_balance_plan_ai_accept',
      before: this.planAuditSnapshot(bundle),
      after: {
        ...base,
        outcome: 'accepted',
        ...this.planAuditSnapshot(saved),
        operations: result.normalized_operations.length,
        dropped_operations: result.dropped_operations,
      },
    });
    return {
      accepted: true,
      applied: true,
      plan_id: cloned.plan.plan_id,
      source,
      violations: result.violations,
      scorecard: result.scorecard,
      proposal_hash: proposalHash,
      proposal: proposalDocument,
    };
  }

  private async requestProposal(context: ProposalValidationContext): Promise<unknown> {
    const messages: LlmMessage[] = [
      {
        role: 'system',
        content: '你是线平衡规划助手。只输出符合 JSON Schema 的提案；禁止输出工时数字、金额、数据库实体字段与 SQL；工艺路线顺序不可违背。',
      },
      {
        role: 'user',
        content: JSON.stringify({
          prompt_version: PROPOSAL_PROMPT_VERSION,
          stations: context.stations.map((row) => ({
            station_id: row.station_id, station_code: row.station_code, seq_no: row.seq_no,
          })),
          operators: context.operators.map((row) => ({ op_code: row.op_code, seq_no: row.seq_no })),
          items: context.items.map((row) => ({
            item_key: row.source_element_id
              ? `src:${row.source_element_id}:${row.time_category ?? ''}`
              : `id:${row.item_id}`,
            description: row.description ?? null,
            station_id: row.station_id,
            op_code: row.op_code,
            time_category: row.time_category ?? null,
            standard_time_s: Number(row.standard_time_s),
            station_order: row.station_order,
            op_order: row.op_order,
            parallel_group: row.parallel_group ?? null,
          })),
          takt_s: context.takt_s,
        }),
      },
    ];
    const response = await this.llm!.chat(messages, {
      maxTokens: 4096,
      temperature: 0,
      responseFormat: {
        type: 'json_schema',
        json_schema: { name: 'line_balance_proposal', strict: true, schema: LINE_BALANCE_PROPOSAL_SCHEMA },
      },
      disableThinking: true,
    });
    return this.parseProposalJson(response.text);
  }

  private parseProposalJson(text: string): unknown {
    const trimmed = String(text ?? '').trim();
    const unfenced = trimmed.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    const candidates = [unfenced];
    const start = unfenced.indexOf('{');
    const end = unfenced.lastIndexOf('}');
    if (start >= 0 && end > start) candidates.push(unfenced.slice(start, end + 1));
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      } catch {
        // 尝试下一个候选片段
      }
    }
    throw new BadRequestException('LLM 输出不是合法 JSON 对象');
  }

  private normalizeProposal(
    raw: unknown,
    plan: LineBalancePlan,
    dto: AiProposalRequestDto,
    model: string | null,
    promptVersion: string,
  ) {
    const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    return {
      ...base,
      proposal_id: typeof base.proposal_id === 'string' ? base.proposal_id : randomUUID(),
      plan_id: plan.plan_id,
      baseline_version_no: typeof base.baseline_version_no === 'number'
        ? base.baseline_version_no
        : Number(plan.version_no),
      prompt_version: typeof base.prompt_version === 'string' ? base.prompt_version : promptVersion,
      model: typeof base.model === 'string' ? base.model : model ?? undefined,
      intent: typeof base.intent === 'string' ? base.intent : dto.intent ?? 'reduce_bottleneck',
      operations: Array.isArray(base.operations) ? base.operations : [],
    };
  }

  /** 回传给前端评审面板的提案正文（只含协议字段，可直接原样回传用于采纳/丢弃）。 */
  private proposalDocument(proposal: unknown) {
    const doc = (proposal && typeof proposal === 'object' && !Array.isArray(proposal))
      ? proposal as Record<string, unknown>
      : {};
    return {
      proposal_id: typeof doc.proposal_id === 'string' ? doc.proposal_id : '',
      plan_id: typeof doc.plan_id === 'string' ? doc.plan_id : '',
      baseline_version_no: typeof doc.baseline_version_no === 'number' ? doc.baseline_version_no : 0,
      intent: typeof doc.intent === 'string' ? doc.intent : 'reduce_bottleneck',
      summary: typeof doc.summary === 'string' ? doc.summary : null,
      model: typeof doc.model === 'string' ? doc.model : null,
      prompt_version: typeof doc.prompt_version === 'string' ? doc.prompt_version : null,
      operations: Array.isArray(doc.operations) ? doc.operations : [],
      ecrs_notes: Array.isArray(doc.ecrs_notes) ? doc.ecrs_notes : [],
      risks: Array.isArray(doc.risks) ? doc.risks : [],
    };
  }

  private proposalSaveDto(
    bundle: Awaited<ReturnType<LineBalancePlanningService['detail']>>,
    items: ProposalItem[],
  ): SaveLineBalancePlanDto {
    const baseName = bundle.plan.plan_name;
    return {
      plan_name: baseName.endsWith('· AI 提案') ? baseName : `${baseName} · AI 提案`,
      takt_s: bundle.plan.takt_s == null ? null : Number(bundle.plan.takt_s),
      operators: bundle.operators.map((row) => ({
        op_code: row.op_code,
        seq_no: Number(row.seq_no),
        label: row.label ?? null,
      })),
      items: items.map((row) => ({
        source_element_id: row.source_element_id ?? null,
        source_segment_id: row.source_segment_id ?? null,
        source_seq: row.source_seq ?? null,
        description: row.description ?? row.op_code,
        station_id: row.station_id,
        op_code: row.op_code,
        time_category: row.time_category ?? null,
        standard_time_s: Number(row.standard_time_s),
        activity_kind: row.activity_kind ?? 'cycle',
        frequency_qty: Number(row.frequency_qty ?? 1),
        frequency_unit: row.frequency_unit ?? 'cycle',
        station_order: Number(row.station_order),
        op_order: Number(row.op_order),
        parallel_group: row.parallel_group ?? null,
        wait_mode: row.wait_mode ?? null,
        walk_from_station_id: row.walk_from_station_id ?? null,
        walk_to_station_id: row.walk_to_station_id ?? null,
        operator_required: Boolean(row.operator_required),
      })),
    };
  }

  /**
   * 任务内方案版本号：必须在写入事务内以键范围锁读取 MAX(version_no)+1。
   * 这样并发复制不会撞号；也避免删除草稿后 count+1 复用仍在使用的版本号。
   * 锁依赖 idx_line_balance_plan_task_status(tenant_id, task_id, status) 的前缀键范围。
   */
  private async nextPlanVersion(manager: EntityManager, tenantId: string, taskId: string): Promise<number> {
    const rows = await manager.query(
      `SELECT COALESCE(MAX(version_no), 0) + 1 AS next_version
         FROM t_line_balance_plan WITH (UPDLOCK, HOLDLOCK)
        WHERE tenant_id = @0 AND task_id = @1`,
      [tenantId, taskId],
    );
    const next = Number(Array.isArray(rows) ? rows[0]?.next_version : undefined);
    return Number.isFinite(next) && next > 0 ? next : 1;
  }

  private makePlan(input: {
    planId: string; taskId: string; tenantId: string; planName: string; versionNo: number;
    parentPlanId: string | null; sourceFingerprint: string; taktS: number | null; createdBy: string;
  }): LineBalancePlan {
    return Object.assign(new LineBalancePlan(), {
      plan_id: input.planId,
      tenant_id: input.tenantId,
      task_id: input.taskId,
      plan_name: input.planName.slice(0, 128),
      status: 'draft' as const,
      version_no: input.versionNo,
      parent_plan_id: input.parentPlanId,
      source_fingerprint: input.sourceFingerprint,
      takt_s: input.taktS,
      created_by_user_id: input.createdBy,
      submitted_by_user_id: null,
      submitted_at: null,
      published_by_user_id: null,
      published_at: null,
      review_note: null,
    });
  }

  private makeOperator(
    tenantId: string, planId: string, opCode: string, seqNo: number, label: string | null, opId: string = randomUUID(),
  ): LineBalancePlanOp {
    return Object.assign(new LineBalancePlanOp(), {
      op_id: opId,
      tenant_id: tenantId,
      plan_id: planId,
      op_code: opCode,
      seq_no: seqNo,
      label: label?.slice(0, 64) || null,
    });
  }

  private makeItem(input: {
    tenantId: string; planId: string; station: Pick<TaskStation, 'station_id' | 'station_code_snapshot' | 'station_name_snapshot'>;
    opCode: string; stationOrder: number; opOrder: number; sourceElementId: string | null;
    sourceSegmentId: string | null; sourceSeq: number | null; description: string; sourceStdTime: number;
    standardTime: number; activityKind: 'cycle' | 'periodic'; frequencyQty: number; frequencyUnit: 'piece' | 'cycle';
    itemId?: string; timeCategory?: PlanTimeCategory | null; parallelGroup?: string | null;
    waitMode?: LineBalancePlanItem['wait_mode']; walkFrom?: string | null; walkTo?: string | null; operatorRequired?: boolean;
  }): LineBalancePlanItem {
    return Object.assign(new LineBalancePlanItem(), {
      item_id: input.itemId || randomUUID(),
      tenant_id: input.tenantId,
      plan_id: input.planId,
      source_element_id: input.sourceElementId,
      source_segment_id: input.sourceSegmentId,
      source_seq: input.sourceSeq,
      description: input.description.trim().slice(0, 160) || '未命名计划作业',
      station_id: input.station.station_id,
      station_code_snapshot: input.station.station_code_snapshot || input.station.station_id,
      station_name_snapshot: input.station.station_name_snapshot || input.station.station_id,
      op_code: input.opCode,
      time_category: input.timeCategory ?? null,
      source_std_time_s: Number.isFinite(input.sourceStdTime) ? Math.max(0, input.sourceStdTime) : 0,
      standard_time_s: Number.isFinite(input.standardTime) ? Math.max(0, input.standardTime) : 0,
      activity_kind: input.activityKind,
      frequency_qty: input.frequencyQty,
      frequency_unit: input.frequencyUnit,
      station_order: input.stationOrder,
      op_order: input.opOrder,
      parallel_group: input.parallelGroup ?? null,
      wait_mode: input.waitMode ?? null,
      walk_from_station_id: input.walkFrom ?? null,
      walk_to_station_id: input.walkTo ?? null,
      operator_required: input.operatorRequired ? 1 : 0,
    });
  }

  private buildDependencies(tenantId: string, planId: string, items: LineBalancePlanItem[]) {
    return buildPlanningDependencies(items).map(({ predecessor_item_id, successor_item_id }) => {
      return Object.assign(new LineBalancePlanDependency(), {
        dependency_id: randomUUID(), tenant_id: tenantId, plan_id: planId, predecessor_item_id, successor_item_id,
      });
    });
  }

  private findDependencyCycle(items: LineBalancePlanItem[], dependencies: LineBalancePlanDependency[]): string | null {
    const next = new Map<string, string[]>();
    const indegree = new Map(items.map((item) => [item.item_id, 0]));
    for (const edge of dependencies) {
      next.set(edge.predecessor_item_id, [...(next.get(edge.predecessor_item_id) ?? []), edge.successor_item_id]);
      indegree.set(edge.successor_item_id, (indegree.get(edge.successor_item_id) ?? 0) + 1);
    }
    const ready = [...indegree.entries()].filter(([, count]) => count === 0).map(([id]) => id);
    let visited = 0;
    while (ready.length) {
      const current = ready.pop()!;
      visited += 1;
      for (const successor of next.get(current) ?? []) {
        const count = (indegree.get(successor) ?? 0) - 1;
        indegree.set(successor, count);
        if (count === 0) ready.push(successor);
      }
    }
    return visited === items.length ? null : '工位顺序与 OP 顺序形成循环依赖，请调整顺序后再保存。';
  }

  /** 工艺路线规则：DB/文件均无该键时回落默认值（默认只锚定纯设备工位），不阻断方案读写。 */
  private routeRule(): RouteRuleConfig {
    try {
      return normalizeRouteRule(this.rules.getActive('line_balance_route').json);
    } catch {
      return DEFAULT_ROUTE_RULE;
    }
  }

  /**
   * 规则 + 落库优先图：本任务存在 `t_line_balance_route_node` 节点时用库里的节点与边，
   * 否则沿用规则 JSON 的图（再没有则回落阶段序），既有方案行为不变。
   * 来源动作窗口仍取规则 `line_balance_route.window`（节点/边表无窗口列）。
   */
  private async routeRuleFor(taskId: string, user: AuthUser): Promise<RouteRuleConfig> {
    const rule = this.routeRule();
    return this.routeGraph ? this.routeGraph.applyToRule(taskId, user.tenantId, rule) : rule;
  }

  /** 来源动作的每件标准时间（人员侧 / 设备侧），用于工时守恒校验；折算口径与种子方案一致。 */
  private sourceTimeExpectations(
    snapshot: SourceSnapshot,
    resolveBucket: ReturnType<typeof makeBucketResolver>,
  ): SourceTimeExpectation[] {
    const cyclesByKey = new Map<string, CycleObservation[]>();
    for (const cycle of snapshot.cycles) {
      const key = `${cycle.station_id}\u0000${cycle.bol_version}\u0000${cycle.segment_id ?? ''}`;
      cyclesByKey.set(key, [...(cyclesByKey.get(key) ?? []), cycle]);
    }
    return snapshot.elements.map((element) => {
      const key = `${element.station_id}\u0000${element.bol_version}\u0000${element.segment_id ?? ''}`;
      const activities = derivePlanSourceActivities(
        element,
        periodicUnitStandardTime(element, cyclesByKey.get(key) ?? []),
        resolveBucket,
      );
      const person = activities.find((activity) => activity.timeCategory !== 'machine');
      const machine = activities.find((activity) => activity.timeCategory === 'machine');
      return {
        element_id: element.element_id,
        description: String(element.desc ?? '').trim(),
        station_id: element.station_id,
        person_s: person ? Number(person.standardTime) : 0,
        machine_s: machine ? Number(machine.standardTime) : 0,
      };
    });
  }

  private withEmptyPlanIssue(
    analysis: PlanningAnalysis,
    opCount: number,
    itemCount: number,
    hasOperatorWork: boolean,
    constraintIssues: PlanningConstraintIssue[] = [],
  ): PlanningAnalysis {
    const issues = [...analysis.issues, ...constraintIssues];
    if (opCount === 0 && hasOperatorWork) {
      issues.unshift({ code: 'no-operators', item_ids: [], message: '含人员作业的方案至少需要一个 OP 角色。' });
    }
    if (itemCount === 0) issues.unshift({ code: 'no-items', item_ids: [], message: '方案尚无计划作业。' });
    if (!analysis.takt_s) issues.unshift({ code: 'missing-takt', item_ids: [], message: '请确认任务统一客户 takt 后再送审。' });
    return { ...analysis, issues };
  }

  private assertPublishable(bundle: Awaited<ReturnType<LineBalancePlanningService['detail']>>) {
    if (!bundle.source_is_current) throw new ConflictException('来源任务版本已变化；请复制新方案后再送审或发布');
    if (bundle.analysis.issues.length > 0) {
      throw new BadRequestException({ message: '方案尚未满足送审条件', errors: bundle.analysis.issues });
    }
    if (bundle.analysis.line_bottleneck_s <= 0) throw new BadRequestException('没有可计算的有效瓶颈工时');
  }
}
