import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { Element } from '../../entities/element.entity';
import { Station } from '../../entities/station.entity';
import { CycleObservation } from '../../entities/cycle-observation.entity';
import { CycleTemplate } from '../../entities/cycle-template.entity';
import { CycleTemplateElement } from '../../entities/cycle-template-element.entity';
import { DecompositionTask } from '../../entities/decomposition-task.entity';
import { DecompositionSegment } from '../../entities/decomposition-segment.entity';
import { TaskStation } from '../../entities/task-station.entity';
import { AuditService } from '../../audit/audit.service';
import { RulesService } from '../../core/rules/rules.service';
import { StationsService } from '../stations/stations.service';
import { ElementRepository } from './element.repository';
import { computeStd, validateElementsForOperationMode, validateSubmission, ValidateInput } from './validation';
import { CycleObservationDto, ElementItemDto, SubmitElementsDto, WorkSegmentDto } from './dto';
import { assertTaskRevisionUnsubmitted } from './task-revision-guard';
import { ELEMENT_TYPES, HANDS, VA_CLASSES, elementId, taskElementId, round2, round3, stripVaMarker, today } from '../../core/shared/util';
import { parseCsv, toCsv } from '../../core/shared/csv';
import { currentTenantId } from '../../tenant/tenant-context';
import { AuthUser } from '../../auth/auth-user.interface';
import { hasFullAccess } from '../../rbac/full-access';
import { TaskScopeService } from '../../core/task-scope/task-scope.service';
import { scopeMarker, withTask } from '../../core/task-scope/task-scope';
import {
  aggregateCycleElements,
  computeCycleMetrics,
  requiredCycleSamples,
  type CycleMetrics,
  type CycleSamplePolicy,
  type StationOperationMode,
} from './cycle-metrics';
import { loadCycleTemplateActions } from './cycle-template-actions';
import { aggregateWorkSegments, type WorkSegmentAggregation } from './segment-metrics';
import { makeBucketResolver } from '../batch-export/time-buckets';

/**
 * 要素分解服务（MVP elements/service.js 1:1 平移）。
 * 平移纪律：只换 I/O 层（SQLite→TypeORM），计算与校验口径零变化；
 * 三条铁律落地：写守卫（bol_version=当前版本才可写）/ VA 改判留痕 / 事务原子提交。
 */
@Injectable()
export class ElementsService {
  private readonly repo: ElementRepository;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly stations: StationsService,
    private readonly rules: RulesService,
    private readonly scope: TaskScopeService,
    private readonly audit: AuditService,
  ) {
    this.repo = new ElementRepository(ds);
  }

  /** 类型→默认 VA 映射（单一来源：va_rules 规则集，含 DB/文件双源与版本号） */
  private defaultVaMap(): Record<string, string> {
    const entry = this.rules.getActive('va_rules');
    const map: Record<string, string> = {};
    for (const t of entry.json?.types ?? []) map[t.type] = t.default;
    return map;
  }

  /** 类型 → 描述格式模板（单一来源：motion_standard 规则集）。用于 V1「描述完整性」校验——
   *  判定某类型是否要求「对象」字段（拿取/放置/移物/装配/粘贴/按/压/插/拔/目检… 等）。
   *  一级分组 + 二级子类型都展开进映射；无 format 的类型值为 null。 */
  private typeFormats(): Record<string, string | null> {
    const entry = this.rules.getActive('motion_standard');
    const map: Record<string, string | null> = {};
    for (const g of entry.json?.groups ?? []) {
      if (g?.level1) map[g.level1] = g.format ?? null;
      for (const s of g?.subs ?? []) {
        if (s?.level2) map[s.level2] = s.format ?? null;
      }
    }
    return map;
  }

  private typeBucketResolver() {
    return makeBucketResolver(this.rules.getActive('motion_standard').json);
  }

  private async assertTaskRevisionUnsubmittedInManager(
    manager: EntityManager,
    tenantId: string,
    taskId: string,
    stationId: string,
    version: number,
  ): Promise<void> {
    const revisionWhere = { tenant_id: tenantId, task_id: taskId, station_id: stationId, bol_version: version };
    const [elementCount, cycleCount, activeSegmentCount] = await Promise.all([
      manager.getRepository(Element).count({ where: revisionWhere as any }),
      manager.getRepository(CycleObservation).count({ where: revisionWhere as any }),
      manager.getRepository(DecompositionSegment).count({
        where: { ...revisionWhere, is_active: 1 } as any,
      }),
    ]);
    assertTaskRevisionUnsubmitted(version, {
      elements: elementCount,
      cycles: cycleCount,
      active_segments: activeSegmentCount,
    });
  }

  /** 当前版本要素列表（按 seq 升序；工位不存在 → 404） */
  /** 取要素：默认当前版本；version 指定时取历史版本（跨循环/上一版复用要素的数据源） */
  async list(stationId: string, version?: number, taskId?: string | null) {
    const station = await this.stations.get(stationId);
    const scope = await this.scope.resolveCurrent(stationId, taskId);
    let target = Number.isFinite(version) && (version as number) > 0 ? (version as number) : station.version;
    if (scope.task_id) {
      const member = await this.ds.getRepository('t_task_station').findOne({
        where: { tenant_id: currentTenantId() ?? 'DEFAULT', task_id: scope.task_id, station_id: stationId },
      } as any);
      if (!member) throw new NotFoundException(`工位 ${stationId} 不属于任务 ${scope.task_no ?? scope.task_id}`);
      if (!version) target = Number(member.bol_version) || station.version;
    }
    const elements = await this.repo.find(
      withTask({ station_id: stationId, bol_version: target }, scope),
      { order: { seq: 'ASC' } },
    );
    const cycles = scope.task_id
      ? await this.ds.getRepository(CycleObservation).find({
        where: { tenant_id: currentTenantId() ?? 'DEFAULT', task_id: scope.task_id, station_id: stationId, bol_version: target },
        order: { cycle_no: 'ASC' },
      })
      : [];
    const segments = scope.task_id
      ? await this.ds.getRepository(DecompositionSegment).find({
        where: {
          tenant_id: currentTenantId() ?? 'DEFAULT',
          task_id: scope.task_id,
          station_id: stationId,
          bol_version: target,
          is_active: 1,
        },
        order: { segment_no: 'ASC' },
      })
      : [];
    /* 版本线（2026-11-22）：当前版本属于 AI 线还是人工线，以及线内编号。
       前端据此显示 M-01 / A-01，并在 AI 版本上禁用「提交」（防人工内容写进 AI 版本）。 */
    const versions = await this.stations.versions(stationId, scope.task_id ?? undefined);
    const cur = versions.find((v) => v.version === target);
    return {
      station_id: stationId, version: target, current_version: station.version, elements,
      version_line: cur?.line ?? 'manual',
      line_version: cur?.line_no ?? 1,
      cycles,
      segments: segments.map((segment) => ({
        ...segment,
        cycles: cycles.filter((cycle) => cycle.segment_id === segment.segment_id),
        elements: elements.filter((element) => element.segment_id === segment.segment_id),
      })),
      versions,
      task_scope: scopeMarker(scope),
    };
  }

  private normalizeSegments(payload: SubmitElementsDto): WorkSegmentDto[] | null {
    if (!payload.segments?.length) return null;
    if ((payload.elements?.length ?? 0) > 0 || (payload.cycles?.length ?? 0) > 0) {
      throw new BadRequestException('多作业段提交请将 cycles/elements 放在各段内，不要同时提交根级 cycles/elements');
    }
    const ids = new Set<string>();
    const numbers = new Set<number>();
    const cycleIds = new Set<string>();
    return payload.segments.map((segment, index) => {
      const segmentId = String(segment.segment_id ?? randomUUID());
      const segmentNo = Number(segment.segment_no);
      if (ids.has(segmentId) || !Number.isInteger(segmentNo) || segmentNo < 1 || numbers.has(segmentNo)) {
        throw new BadRequestException(`作业段 ${index + 1} 的 ID 和序号必须唯一，序号须为正整数`);
      }
      if (!String(segment.segment_name ?? '').trim()) {
        throw new BadRequestException(`作业段 ${segmentNo} 名称不能为空`);
      }
      ids.add(segmentId);
      numbers.add(segmentNo);
      for (const cycle of segment.cycles ?? []) {
        if (cycleIds.has(cycle.cycle_id)) {
          throw new BadRequestException(`循环 ID ${cycle.cycle_id} 在多个作业段中重复`);
        }
        cycleIds.add(cycle.cycle_id);
      }
      return {
        ...segment,
        segment_id: segmentId,
        segment_no: segmentNo,
        segment_name: segment.segment_name.trim(),
        is_required: segment.is_required ?? true,
        include_in_ct: segment.include_in_ct ?? true,
        cycles: segment.cycles ?? [],
        elements: segment.elements ?? [],
      };
    });
  }

  private async validateSegments(
    payload: SubmitElementsDto,
    segments: WorkSegmentDto[],
    taskId: string | null | undefined,
    user?: AuthUser,
    stationId?: string,
    operationMode: StationOperationMode | null = null,
  ): Promise<{
    errors: { code: string; message: string; element_seq?: number | null }[];
    warnings: { code: string; message: string }[];
    metrics: null;
    segment_metrics: WorkSegmentAggregation;
  }> {
    const errors: { code: string; message: string; element_seq?: number | null }[] = [];
    const warnings: { code: string; message: string }[] = [];
    const inputs = [];
    const policy = this.samplePolicy();
    const typeBucketOf = this.typeBucketResolver();
    for (const segment of segments) {
      if (!segment.is_required && segment.elements.length === 0 && segment.cycles.length === 0) continue;
      const segmentPayload = {
        ...payload,
        elements: segment.elements,
        cycles: segment.cycles,
      } as SubmitElementsDto;
      const base = validateSubmission({
        elements: segment.elements as any[],
        cycles: segment.cycles,
        cycle_count: segment.cycles.length ? policy.min_cycles : payload.cycle_count,
        cv: segment.cycles.length ? 0 : payload.cv,
        ...policy,
      }, this.defaultVaMap(), this.typeFormats(), typeBucketOf);
      const cycle = await this.validateCyclePayload(segmentPayload, taskId, user, stationId, operationMode);
      errors.push(...base.errors.map((error) => ({ ...error, message: `作业段「${segment.segment_name}」：${error.message}` })));
      errors.push(...cycle.errors.map((error) => ({ ...error, message: `作业段「${segment.segment_name}」：${error.message}` })));
      warnings.push(...base.warnings.map((warning) => ({ ...warning, message: `作业段「${segment.segment_name}」：${warning.message}` })));
      warnings.push(...cycle.warnings.map((warning) => ({ ...warning, message: `作业段「${segment.segment_name}」：${warning.message}` })));
      const templateActions = await loadCycleTemplateActions(this.ds, segment.cycles as any[]);
      inputs.push({
        segment_id: segment.segment_id!,
        segment_no: segment.segment_no,
        segment_name: segment.segment_name,
        segment_kind: segment.segment_kind,
        include_in_ct: segment.include_in_ct !== false,
        cycles: segment.cycles,
        operation_mode: operationMode ?? 'person_only',
        elements: segment.elements.map((element) => ({
          ...element,
          std_time: computeStd(
            Number(element.dur_s),
            Number(element.rating ?? 1),
            Number(element.allowance ?? 0.15),
          ),
        })) as any[],
        template_actions: templateActions,
      });
    }
    return {
      errors,
      warnings,
      metrics: null,
      segment_metrics: aggregateWorkSegments(inputs),
    };
  }

  private samplePolicy(): CycleSamplePolicy {
    const policy = this.rules.getActive('cycle_sample_policy').json;
    return {
      min_cycles: Number(policy.min_cycles),
      cv_threshold: Number(policy.cv_threshold),
      high_cv_min_cycles: Number(policy.high_cv_min_cycles),
    };
  }

  private async canOverrideSamples(user: AuthUser | undefined, taskId?: string | null): Promise<boolean> {
    if (!user) return false;
    if (hasFullAccess(user.roles)) return true;
    if (!taskId) return false;
    const task = await this.ds.getRepository(DecompositionTask).findOne({
      where: { tenant_id: currentTenantId() ?? 'DEFAULT', task_id: taskId },
    } as any);
    return task?.owner_user_id === user.userId;
  }

  private async taskStationOperationMode(
    taskId: string,
    stationId: string,
  ): Promise<StationOperationMode | null> {
    const link = await this.ds.getRepository(TaskStation).findOne({
      where: {
        tenant_id: currentTenantId() ?? 'DEFAULT',
        task_id: taskId,
        station_id: stationId,
      },
    } as any);
    if (!link) return null;
    return link.operation_mode ?? 'person_only';
  }

  private async validateCyclePayload(
    payload: SubmitElementsDto,
    taskId: string | null | undefined,
    user?: AuthUser,
    stationId?: string,
    operationModeOverride?: StationOperationMode | null,
  ): Promise<{ errors: { code: string; message: string; element_seq?: number | null }[]; warnings: { code: string; message: string }[]; metrics: CycleMetrics | null }> {
    const cycles = payload.cycles ?? [];
    const elements = payload.elements ?? [];
    const errors: { code: string; message: string; element_seq?: number | null }[] = [];
    const warnings: { code: string; message: string }[] = [];
    const operationMode = operationModeOverride !== undefined ? operationModeOverride : (taskId && stationId
      ? await this.taskStationOperationMode(taskId, stationId)
      : null);
    if (operationMode) {
      errors.push(...validateElementsForOperationMode(elements, operationMode));
    }
    for (const element of elements) {
      if (element.activity_kind !== 'periodic') continue;
      const frequencyQty = Number(element.frequency_qty ?? 1);
      const frequencyUnit = element.frequency_unit ?? 'piece';
      if (!Number.isFinite(frequencyQty) || frequencyQty <= 0) {
        errors.push({ code: 'PERIODIC', element_seq: element.seq ?? null, message: `周期作业 #${element.seq ?? '?'} 的频次必须大于 0` });
      }
      if (!['piece', 'cycle'].includes(frequencyUnit)) {
        errors.push({ code: 'PERIODIC', element_seq: element.seq ?? null, message: `周期作业 #${element.seq ?? '?'} 的频次单位无效` });
      }
      if (element.cycle_id) {
        errors.push({ code: 'PERIODIC', element_seq: element.seq ?? null, message: `周期作业 #${element.seq ?? '?'} 必须独立于观察循环` });
      }
      if (frequencyUnit === 'cycle' && !cycles.some((cycle) =>
        ['normal', 'variant'].includes(String(cycle.status))
        && cycle.include_in_stats
        && Number(cycle.good_qty ?? 1) > 0)) {
        errors.push({ code: 'PERIODIC', element_seq: element.seq ?? null, message: `周期作业 #${element.seq ?? '?'} 按循环计频时，至少需要一个纳入统计的正常/变体循环` });
      }
    }
    if (cycles.length === 0) return { errors, warnings, metrics: null };

    const ids = new Set<string>();
    const numbers = new Set<number>();
    const ordered = [...cycles].sort((a, b) => Number(a.start_ms) - Number(b.start_ms));
    for (let index = 0; index < ordered.length; index += 1) {
      const cycle = ordered[index];
      if (!cycle.cycle_id.trim() || ids.has(cycle.cycle_id)) {
        errors.push({ code: 'CYCLE', message: `第 ${index + 1} 个循环缺少唯一编号` });
      }
      ids.add(cycle.cycle_id);
      if (!Number.isInteger(cycle.cycle_no) || cycle.cycle_no < 1 || numbers.has(cycle.cycle_no)) {
        errors.push({ code: 'CYCLE', message: `循环序号 ${cycle.cycle_no} 必须是唯一正整数` });
      }
      numbers.add(cycle.cycle_no);
      const goodQty = Number(cycle.good_qty ?? 1);
      if (!Number.isInteger(goodQty) || goodQty < 0
        || (cycle.include_in_stats && goodQty === 0)) {
        errors.push({ code: 'CYCLE', message: `循环 ${cycle.cycle_no} 纳入统计时，合格件数必须是正整数；排除统计的循环可填写 0` });
      }
      if (!Number.isInteger(cycle.start_ms) || cycle.start_ms < 0
        || !Number.isInteger(cycle.end_ms) || cycle.end_ms <= cycle.start_ms) {
        errors.push({ code: 'CYCLE', message: `循环 ${cycle.cycle_no} 的起止时间无效` });
      }
      if (index > 0 && Number(ordered[index - 1].end_ms) > Number(cycle.start_ms)) {
        errors.push({ code: 'CYCLE', message: `循环 ${cycle.cycle_no} 与前一循环时间重叠` });
      }
      if (cycle.status !== 'normal' && !String(cycle.reason ?? '').trim()) {
        const statusLabel = cycle.status === 'variant' ? '变体' : cycle.status === 'abnormal' ? '异常' : '未完成';
        errors.push({ code: 'CYCLE', message: `循环 ${cycle.cycle_no} 标记为${statusLabel}时必须填写原因` });
      }
      if (cycle.template_name && !elements.some((el) => el.cycle_id === cycle.cycle_id)) {
        errors.push({ code: 'CYCLE', message: `循环 ${cycle.cycle_no} 没有要素，不能保存为空模板` });
      }
    }

    const byId = new Map(cycles.map((cycle) => [cycle.cycle_id, cycle]));
    for (const element of elements) {
      if (element.activity_kind === 'periodic') continue;
      const cycle = element.cycle_id ? byId.get(element.cycle_id) : undefined;
      if (!cycle) {
        errors.push({ code: 'CYCLE', element_seq: element.seq ?? null, message: `要素 #${element.seq ?? '?'} 未归属到任何循环` });
        continue;
      }
      const start = Number(element.start_ms);
      const end = start + Math.round(Number(element.dur_s) * 1000);
      if (start < Number(cycle.start_ms) || end > Number(cycle.end_ms)) {
        errors.push({ code: 'CYCLE', element_seq: element.seq ?? null, message: `要素 #${element.seq ?? '?'} 超出循环 ${cycle.cycle_no} 的时间范围` });
      }
    }

    const station = stationId ? await this.stations.get(stationId) : null;
    const visibleStations = station && user && !taskId
      ? await this.stations.listVisible(station.line_id, user.userId, user.roles, user.dataScope)
      : [];
    const visibleStationIds = new Set(
      taskId && station && user
        ? [stationId]
        : (visibleStations ?? []).map((item: any) => item.station_id),
    );
    for (const cycle of cycles) {
      if (!cycle.cycle_template_id) continue;
      const template = await this.ds.getRepository(CycleTemplate).findOne({
        where: {
          tenant_id: currentTenantId() ?? 'DEFAULT',
          cycle_template_id: cycle.cycle_template_id,
          is_active: 1,
        },
      });
      if (!template || !visibleStationIds.has(template.station_id)) {
        errors.push({ code: 'CYCLE', message: `循环 ${cycle.cycle_no} 使用的模板不存在或不在当前用户可见范围` });
      }
    }

    if (!taskId) {
      errors.push({ code: 'CYCLE', message: '循环观察必须归属到一个分解任务，当前任务上下文缺失' });
    }
    if (cycles.some((cycle) => cycle.template_name && cycle.cycle_template_id)) {
      errors.push({ code: 'CYCLE', message: '保存新模板与选择已有模板不能同时用于同一循环' });
    }
    const metricElements = elements.map((element) => ({
      ...element,
      std_time: computeStd(
        Number(element.dur_s),
        Number(element.rating ?? 1),
        Number(element.allowance ?? 0.15),
      ),
    }));
    const templateActions = await loadCycleTemplateActions(this.ds, cycles as any[]);
    const metrics = computeCycleMetrics(cycles, metricElements as any[], templateActions, operationMode ?? 'person_only');
    const actionAggregation = aggregateCycleElements(metricElements as any[], cycles as any[], templateActions);
    for (const action of actionAggregation.actions) {
      if (action.activity_kind === 'periodic') continue;
      if (action.effective_sample_count < 2 || action.coverage_pct < 0.5) {
        warnings.push({
          code: 'W_ACTION_SAMPLE_LOW',
          message: `${action.is_cycle_variation ? '变体' : '基准'}动作「${String(action.desc ?? '')}」有效样本 ${action.effective_sample_count} 个，正常循环覆盖率 ${(action.coverage_pct * 100).toFixed(0)}%；请核查是否需要模板或补充观测`,
        });
      }
    }
    for (const action of actionAggregation.unobserved_template_actions) {
      warnings.push({
        code: 'W_TEMPLATE_ACTION_UNOBSERVED',
        message: `模板基准动作「${String(action.desc ?? '')}」没有有效观测，不计入标准 CT；请补充观测或确认模板内容`,
      });
    }
    for (const cycle of cycles) {
      if (['abnormal', 'incomplete'].includes(String(cycle.status))
        && (cycle.include_in_stats === true || Number(cycle.include_in_stats) === 1)) {
        warnings.push({
          code: 'W_EXCEPTIONAL_CYCLE_OBSERVATION_ONLY',
          message: `循环 ${cycle.cycle_no} 已纳入实测 CT/CV 样本，但不会参与标准 CT 计算`,
        });
      }
    }
    if (metrics.sample_count === 0) {
      errors.push({ code: 'V3', message: '没有纳入统计的有效循环；请至少保留一个有效循环。异常/未完成循环重新纳入后只参与实测 CT/CV，不参与标准 CT' });
      return { errors, warnings, metrics };
    }
    const representative = cycles
      .filter((cycle) => cycle.status === 'normal'
        && cycle.include_in_stats
        && Number(cycle.good_qty ?? 1) > 0)
      .sort((a, b) => Number(a.cycle_no) - Number(b.cycle_no)
        || Number(a.start_ms) - Number(b.start_ms))[0];
    if (!representative) {
      errors.push({ code: 'CYCLE', message: '至少需要一个纳入统计、合格产量大于 0 的正常循环作为动作描述基准' });
    } else if (!elements.some((element) => element.cycle_id === representative.cycle_id)
      && !templateActions.some((action) => action.cycle_template_id === representative.cycle_template_id)) {
      errors.push({ code: 'CYCLE', message: `正常循环 ${representative.cycle_no} 没有动作要素，无法作为动作描述基准` });
    }
    const policy = this.samplePolicy();
    const required = requiredCycleSamples(metrics, policy);
    if (metrics.sample_count < required) {
      const reason = String(payload.sample_override_reason ?? '').trim();
      if (!reason) {
        errors.push({
          code: 'V3',
          message: `有效循环 ${metrics.sample_count} 个，${metrics.cv !== null && metrics.cv > policy.cv_threshold
            ? `CV=${metrics.cv} 高于 ${policy.cv_threshold}，建议至少 ${required} 个`
            : `样本不足 ${required} 个`}；负责人/管理员可填写原因后覆盖，草稿不会丢失`,
        });
      } else if (!(await this.canOverrideSamples(user, taskId))) {
        errors.push({ code: 'V3', message: '样本不足覆盖仅允许任务负责人或系统管理员操作' });
      } else {
        warnings.push({ code: 'W_SAMPLE_OVERRIDE', message: `样本不足已由授权人员说明原因并覆盖：${reason}` });
      }
    } else if (payload.sample_override_reason?.trim()) {
      warnings.push({ code: 'W_SAMPLE_OVERRIDE', message: '样本已达标，本次无需使用覆盖理由' });
    }
    return { errors, warnings, metrics };
  }

  async listTemplates(stationId: string, user: AuthUser, taskId?: string | null) {
    const station = await this.stations.get(stationId);
    const taskScope = taskId
      ? await this.scope.resolve(user, stationId, taskId)
      : await this.scope.resolveCurrent(stationId);
    const visibleIds = taskId
      ? [stationId]
      : (await this.stations.listVisible(station.line_id, user.userId, user.roles, user.dataScope))
        .map((item: any) => item.station_id).filter(Boolean);
    if (!visibleIds.includes(stationId)) throw new NotFoundException(`工位 ${stationId} 不在当前用户可见范围`);
    const templates = await this.ds.getRepository(CycleTemplate).find({
      where: {
        tenant_id: currentTenantId() ?? 'DEFAULT',
        station_id: In(visibleIds),
        is_active: 1,
      } as any,
      order: { created_at: 'DESC' },
    });
    const ids = templates.map((template) => template.cycle_template_id);
    const elements = ids.length
      ? await this.ds.getRepository(CycleTemplateElement).find({
        where: { cycle_template_id: In(ids) },
        order: { step_no: 'ASC' },
      })
      : [];
    const elementsByTemplate = new Map<string, CycleTemplateElement[]>();
    for (const element of elements) {
      const rows = elementsByTemplate.get(element.cycle_template_id) ?? [];
      rows.push(element);
      elementsByTemplate.set(element.cycle_template_id, rows);
    }
    return templates.map((template) => ({
      ...template,
      same_task: template.task_id === taskScope.task_id,
      same_station: template.station_id === stationId,
      elements: elementsByTemplate.get(template.cycle_template_id) ?? [],
    }));
  }

  /** 干跑校验（不落库）：前端"提交前预检"用 */
  async validate(stationId: string, payload: SubmitElementsDto, user?: AuthUser) {
    await this.stations.get(stationId); // 工位不存在 → 404
    const taskScope = await this.scope.resolveCurrent(stationId, payload.task_id);
    const operationMode = taskScope.task_id
      ? await this.taskStationOperationMode(taskScope.task_id, stationId)
      : null;
    const segments = this.normalizeSegments(payload);
    if (segments) {
      if (!taskScope.task_id) throw new BadRequestException('多作业段分解必须归属到分解任务');
      const result = await this.validateSegments(
        payload, segments, taskScope.task_id, user, stationId, operationMode,
      );
      return {
        ok: result.errors.length === 0,
        errors: result.errors,
        warnings: result.warnings,
        cycle_metrics: null,
        segment_metrics: result.segment_metrics,
      };
    }
    const policy = this.samplePolicy();
    const input: ValidateInput = {
      elements: (payload.elements ?? []) as any[],
      cycles: payload.cycles,
      cycle_count: payload.cycles?.length ? policy.min_cycles : payload.cycle_count,
      cv: payload.cycles?.length ? 0 : payload.cv,
      min_cycles: policy.min_cycles,
      cv_threshold: policy.cv_threshold,
      high_cv_min_cycles: policy.high_cv_min_cycles,
    };
    const result = validateSubmission(input, this.defaultVaMap(), this.typeFormats(), this.typeBucketResolver());
    const cycleResult = await this.validateCyclePayload(
      payload, taskScope.task_id, user, stationId, operationMode,
    );
    const errors = [...result.errors, ...cycleResult.errors];
    const warnings = [...result.warnings, ...cycleResult.warnings];
    return { ok: errors.length === 0, errors, warnings, cycle_metrics: cycleResult.metrics };
  }

  /**
   * v3.47 资源级写权校验转发（P0-B6）。
   * elements 端点此前只有 RBAC 全局守卫，导致同租户内任意 IE 工程师都能对别人名下
   * （且未共享给他的）工位写要素/导入 CSV。此处透传给 StationsService 统一的
   * owner / admin / editor 协作者 / 产线级授权判定，与 stations.patch/remove 同口径。
   */
  async assertWritable(stationId: string, user: AuthUser, taskId?: string | null) {
    return this.stations.assertWritableInTask(stationId, user, taskId);
  }

  /**
   * v3.55 对象级写守卫（VA 改判 / VA 确认）。
   * 这两个端点的路径参数是 elementId（不是 stationId），此前完全没有资源级校验 →
   * 任何持有 element:va-override 的用户都能改判**他人工位**的 VA 分类，
   * 且会连带触发该工位 CT 重算（recalcCt）——等于间接改写他人工位的分析结论。
   * 现按 element_id 反查所属工位 → 走 assertWritable（owner / editor 协作者 / admin）。
   */
  async assertElementWritable(elementId: string, user: AuthUser, taskId?: string | null) {
    const element = await this.repo.findOne({ element_id: elementId });
    if (!element) throw new NotFoundException(`要素 ${elementId} 不存在`);
    const scope = await this.scope.assertWritable(element.station_id, taskId, user);
    if (element.task_id !== scope.task_id) {
      throw new NotFoundException(`要素 ${elementId} 不属于当前任务`);
    }
    if (scope.task_id) {
      assertTaskRevisionUnsubmitted(Number(element.bol_version), {
        elements: 1,
        cycles: 0,
        active_segments: 0,
      });
    }
    return element;
  }

  /**
   * v3.55 资源级读权校验转发。
   * 要素明细/导出此前只受 RBAC「element:read」保护 → 同租户任意用户可按 id 拉取他人工位要素。
   * 透传给 StationsService 的可见范围判定（owner / 协作者 / 产线共享 / data_scope）。
   */
  async assertReadable(stationId: string, user: AuthUser, taskId?: string | null) {
    return this.stations.assertReadableInTask(stationId, user, taskId);
  }

  /**
   * 提交分解（事务：清当前版本 → 写入 → 重算 CT → 回写工位；文档01 §10）。
   * 写守卫：bol_version 必须等于工位当前 version（封存版本只读）。
   */
  async submit(
    stationId: string,
    payload: SubmitElementsDto,
    user: string,
    taskId?: string | null,
    actor?: AuthUser,
  ) {
    const station = await this.stations.get(stationId);
    const segments = this.normalizeSegments(payload);
    // Phase 3 / D1：显式任务优先（body.task_id / 参数），否则自动继承 / legacy 回落
    const scope = await this.scope.assertWritable(stationId, taskId ?? payload.task_id, actor);
    if (segments && !scope.task_id) throw new BadRequestException('多作业段分解必须归属到分解任务');
    let version = station.version;
    let taskOperationMode: StationOperationMode | null = null;
    if (scope.task_id) {
      const member = await this.ds.getRepository('t_task_station').findOne({
        where: { tenant_id: currentTenantId() ?? 'DEFAULT', task_id: scope.task_id, station_id: stationId },
      } as any);
      if (!member) throw new ConflictException(`工位 ${stationId} 不属于任务 ${scope.task_no ?? scope.task_id}`);
      version = payload.bol_version !== undefined
        ? Number(payload.bol_version)
        : Number(member.bol_version) || station.version;
      const selected = Number(member.bol_version) || station.version;
      // 作业模式属于任务-工位本身：复测修订同样按工位性质校验，不因版本未成为分析依据而放开
      taskOperationMode = (member as any).operation_mode ?? 'person_only';
      if (version !== selected) {
        const taskVersions = await this.ds.getRepository(Element).find({
          where: { tenant_id: currentTenantId() ?? 'DEFAULT', task_id: scope.task_id, station_id: stationId } as any,
        });
        const max = taskVersions.reduce((m, row) => Math.max(m, Number(row.bol_version) || 0), 0);
        const existingCandidate = taskVersions.some((row) => Number(row.bol_version) === version);
        if (!existingCandidate && version !== Math.max(selected, max) + 1) {
          throw new ConflictException(`只能提交已选分析依据 v${selected} 或新建下一修订 v${Math.max(selected, max) + 1}`);
        }
      }
    } else if (payload.bol_version !== undefined && Number(payload.bol_version) !== version) {
      throw new ConflictException(`只能提交当前版本 v${version}（封存版本只读）`);
    }
    if (scope.task_id) {
      await this.assertTaskRevisionUnsubmittedInManager(
        this.ds.manager,
        currentTenantId() ?? 'DEFAULT',
        scope.task_id,
        stationId,
        version,
      );
    }
    if (segments?.length) {
      const submittedIds = segments.map((segment) => segment.segment_id!);
      const persistedSegments = await this.ds.getRepository(DecompositionSegment).find({
        where: { segment_id: In(submittedIds) },
      });
      const tenantId = currentTenantId() ?? 'DEFAULT';
      /* 跨租户/跨任务/跨工位：真正的 ID 误用，直接拒绝 */
      if (persistedSegments.some((segment) => segment.tenant_id !== tenantId
        || segment.task_id !== scope.task_id
        || segment.station_id !== stationId)) {
        throw new ConflictException('作业段 ID 已属于其他任务、工位或版本，请刷新后重试');
      }
      /* 同任务同工位但属于其他版本（复测）：客户端本地段清单会残留上一版 ID，
         若直接落库会按主键覆盖旧段行。这里按目标版本重建段 ID，旧段行原样保留（历史只读）。 */
      const staleIds = new Set(persistedSegments
        .filter((segment) => Number(segment.bol_version) !== version)
        .map((segment) => segment.segment_id));
      if (staleIds.size) {
        for (const segment of segments) {
          if (!staleIds.has(segment.segment_id!)) continue;
          segment.segment_id = randomUUID();
        }
      }
    }

    const segmentElementRows = segments?.flatMap((segment) => segment.elements.map((element) => ({
      ...element,
      segment_id: segment.segment_id,
      video_id: segment.video_id,
    })));
    const submittedElements = segmentElementRows ?? payload.elements ?? [];
    const submittedCycles = segments?.flatMap((segment) => segment.cycles.map((cycle) => ({
      ...cycle,
      segment_id: segment.segment_id,
    }))) ?? payload.cycles ?? [];
    let segmentMetrics: WorkSegmentAggregation | undefined;
    const cycleResult = segments
      ? await this.validateSegments(payload, segments, scope.task_id, actor, stationId, taskOperationMode)
      : await this.validateCyclePayload(
        { ...payload, elements: submittedElements, cycles: submittedCycles },
        scope.task_id,
        actor,
        stationId,
        taskOperationMode,
      );
    if (segments) {
      segmentMetrics = (cycleResult as Awaited<ReturnType<ElementsService['validateSegments']>>).segment_metrics;
    }
    const baseResult = segments
      ? { errors: [], warnings: [] }
      : validateSubmission(
        {
          elements: submittedElements as any[],
          cycles: submittedCycles,
          cycle_count: submittedCycles.length ? this.samplePolicy().min_cycles : payload.cycle_count,
          cv: submittedCycles.length ? 0 : payload.cv,
          ...this.samplePolicy(),
        },
        this.defaultVaMap(),
        this.typeFormats(),
        this.typeBucketResolver(),
      );
    const errors = [...baseResult.errors, ...cycleResult.errors];
    const warnings = [...baseResult.warnings, ...cycleResult.warnings];
    if (errors.length) {
      // 业务校验失败：携带 V 编码错误清单（前端逐条定位），与 MVP 契约一致
      throw new BadRequestException({ message: '提交被拦截：请修正以下问题后重新提交', errors, warnings });
    }

    const segmentOrder = new Map((segments ?? []).map((segment) => [segment.segment_id!, segment.segment_no]));
    const sorted = [...(submittedElements as ElementItemDto[])].sort((a, b) =>
      (segmentOrder.get(a.segment_id ?? '') ?? 0) - (segmentOrder.get(b.segment_id ?? '') ?? 0)
      || Number(a.start_ms) - Number(b.start_ms));
    const defaults = this.defaultVaMap();
    const tenantId = currentTenantId() ?? 'DEFAULT';

    /* v3.47 双线隔离守卫（P0-B1/B5）：当前版本若含 AI 自动分解写入的要素（source='ai_assisted'），
       本次提交必须原样带回全部 AI 要素，否则判为跨线覆盖/销毁并直接拒绝。
       一次性封死三条销毁路径：
         ① 手工线打开 AI 版本后回写且丢失来源（缺 source 会被下方三元式兜底成 manual）
         ② CSV 导入整版覆盖 AI 版本（importCsv 构造的载荷不带 source）
         ③ 任何绕过 UI 直接打接口的无来源标记整版提交
       放行条件：AI 要素条数不减少——AI 成果可被手工线引用/精修，但不得被吞掉。 */
    const aiExisting = await this.ds.getRepository(Element).countBy(withTask({
      station_id: stationId, bol_version: version, tenant_id: tenantId, source: 'ai_assisted',
    }, scope));
    if (aiExisting > 0) {
      const aiSubmitted = sorted.filter((el) => el.source === 'ai_assisted').length;
      if (aiSubmitted < aiExisting) {
        throw new ConflictException(
          `当前版本 v${version} 含 ${aiExisting} 条 AI 自动分解要素，本次提交仅带回 ${aiSubmitted} 条。` +
          `为保护 AI 成果不被覆盖或删除，请保留全部 AI 要素后重新提交；` +
          `若确需以手工分解接管本版本，请先「复测」开新版本，或先作废复测回到上一版本再操作。`,
        );
      }
    }

    const result = await this.repo.transaction(async (mgr) => {
      if (scope.task_id) {
        await this.assertTaskRevisionUnsubmittedInManager(
          mgr,
          tenantId,
          scope.task_id,
          stationId,
          version,
        );
      }
      // A-103-1：delete 必须带 task_id —— 否则提交 T1 会连坐删掉同工位同版本的 T2 要素
      await mgr.delete(Element, withTask({ station_id: stationId, bol_version: version, tenant_id: tenantId }, scope));
      if (scope.task_id) {
        await mgr.delete(CycleObservation, {
          tenant_id: tenantId, task_id: scope.task_id, station_id: stationId, bol_version: version,
        });
        await mgr.update(DecompositionSegment, {
          tenant_id: tenantId, task_id: scope.task_id, station_id: stationId, bol_version: version,
        }, { is_active: 0 });
        for (const segment of segments ?? []) {
          await mgr.save(mgr.create(DecompositionSegment, {
            segment_id: segment.segment_id,
            tenant_id: tenantId,
            task_id: scope.task_id,
            station_id: stationId,
            bol_version: version,
            segment_no: segment.segment_no,
            segment_name: segment.segment_name,
            segment_kind: segment.segment_kind,
            video_id: segment.video_id ?? null,
            is_required: segment.is_required === false ? 0 : 1,
            include_in_ct: segment.include_in_ct === false ? 0 : 1,
            is_active: 1,
            created_by: actor?.userId ?? user,
          }));
        }
      }

      const templateIdByCycle = new Map<string, string>();
      const templateElementIdByItem = new Map<ElementItemDto, string>();
      const cycleActionKeyByItem = new Map<ElementItemDto, string>();
      if (submittedCycles.length && scope.task_id) {
        for (const cycle of submittedCycles) {
          let templateId = cycle.cycle_template_id ?? null;
          if (cycle.template_name?.trim()) {
            const existing = await mgr.find(CycleTemplate, {
              where: {
                tenant_id: tenantId,
                task_id: scope.task_id,
                station_id: stationId,
                segment_id: cycle.segment_id ?? IsNull(),
                template_name: cycle.template_name.trim(),
              },
            } as any);
            const revision = existing.reduce((max, row) => Math.max(max, Number(row.revision) || 0), 0) + 1;
            if (existing.length) {
              await mgr.update(CycleTemplate, { cycle_template_id: In(existing.map((row) => row.cycle_template_id)) } as any, { is_active: 0 });
            }
            templateId = randomUUID();
            await mgr.save(mgr.create(CycleTemplate, {
              cycle_template_id: templateId,
              tenant_id: tenantId,
              task_id: scope.task_id,
              station_id: stationId,
              source_bol_version: version,
              segment_id: cycle.segment_id ?? null,
              template_name: cycle.template_name.trim(),
              template_kind: cycle.template_kind ?? 'normal',
              revision,
              is_active: 1,
              created_by: actor?.userId ?? user,
            }));
            const cycleElements = sorted.filter((element) => element.cycle_id === cycle.cycle_id);
            for (let step = 0; step < cycleElements.length; step += 1) {
              const element = cycleElements[step];
              const templateElementId = randomUUID();
              const cycleActionKey = String(element.cycle_action_key ?? '').trim() || randomUUID();
              templateElementIdByItem.set(element, templateElementId);
              cycleActionKeyByItem.set(element, cycleActionKey);
              await mgr.save(mgr.create(CycleTemplateElement, {
                template_element_id: templateElementId,
                cycle_template_id: templateId,
                cycle_action_key: cycleActionKey,
                step_no: step + 1,
                offset_ms: Math.round(Number(element.start_ms) - Number(cycle.start_ms)),
                dur_s: round2(Number(element.dur_s)),
                hand: element.hand,
                type: element.type,
                desc: String(element.desc ?? '').trim().slice(0, 120),
                va_class: element.va_class ?? defaults[element.type] ?? 'RNVA',
                rating: round3(Number(element.rating ?? 1)),
                allowance: round3(Number(element.allowance ?? 0.15)),
              }));
            }
          }
          if (templateId) templateIdByCycle.set(cycle.cycle_id, templateId);
        }

        for (const cycle of submittedCycles) {
          await mgr.save(mgr.create(CycleObservation, {
            cycle_id: cycle.cycle_id,
            tenant_id: tenantId,
            task_id: scope.task_id,
            station_id: stationId,
            bol_version: version,
            segment_id: cycle.segment_id ?? null,
            cycle_no: cycle.cycle_no,
            good_qty: cycle.good_qty ?? 1,
            start_ms: Math.round(cycle.start_ms),
            end_ms: Math.round(cycle.end_ms),
            status: cycle.status,
            include_in_stats: cycle.include_in_stats ? 1 : 0,
            reason: cycle.reason?.trim().slice(0, 256) || null,
            cycle_template_id: templateIdByCycle.get(cycle.cycle_id) ?? cycle.cycle_template_id ?? null,
            created_by: actor?.userId ?? user,
          }));
        }
      }

      for (let i = 0; i < sorted.length; i += 1) {
        const el = sorted[i];
        const seq = i + 1;
        const rating = round3(Number(el.rating ?? 1));
        const allowance = round3(Number(el.allowance ?? 0.15));
        // A-103-3 / D3：带任务上下文的新写入才用带任务号编码；存量 element_id 零改写
        const newElementId = scope.task_no
          ? taskElementId(scope.task_no, stationId, version, seq)
          : elementId(stationId, version, seq);
        if (newElementId.length > 96) throw new BadRequestException(`要素编码超长（96）：${newElementId}`);
        const row = mgr.create(Element, {
          element_id: newElementId,
          ...(scope.task_id ? { task_id: scope.task_id } : {}),
          tenant_id: tenantId,
          station_id: stationId,
          seq,
          start_ms: Math.round(Number(el.start_ms)),
          dur_s: round2(Number(el.dur_s)),
          actor_kind: el.actor_kind === 'machine' ? 'machine' : 'person',
          hand: el.actor_kind === 'machine' ? 'B' : el.hand,
          type: el.type,
          desc: String(el.desc ?? '').trim().slice(0, 120),
          va_class: el.va_class ?? defaults[el.type] ?? 'RNVA',
          outlier_flag: Number(el.outlier_flag) === 1 ? 1 : 0,
          outlier_reason: Number(el.outlier_flag) === 1 ? String(el.outlier_reason ?? '').slice(0, 100) : null,
          video_id: el.video_id !== undefined
            ? el.video_id
            : payload.video_id !== undefined ? payload.video_id : 'manual',
          segment_id: el.segment_id ?? null,
          source: (el.source === 'ai_assisted' ? 'ai_assisted' : 'manual'),
          rating,
          allowance,
          std_time: el.actor_kind === 'machine'
            ? 0
            : computeStd(el.dur_s as number, rating, allowance),
          bol_version: version,
          cycle_id: el.cycle_id ?? null,
          cycle_action_key: cycleActionKeyByItem.get(el) ?? el.cycle_action_key ?? null,
          template_element_id: templateElementIdByItem.get(el) ?? el.template_element_id ?? null,
          activity_kind: el.activity_kind === 'periodic' ? 'periodic' : 'cycle',
          frequency_qty: el.activity_kind === 'periodic' ? Number(el.frequency_qty ?? 1) : 1,
          frequency_unit: el.activity_kind === 'periodic' ? (el.frequency_unit ?? 'piece') : 'piece',
          machine_desc: el.actor_kind !== 'machine' && el.machine_enabled
            ? String(el.machine_desc ?? '').trim().slice(0, 120)
            : null,
          machine_start_ms: el.actor_kind !== 'machine' && el.machine_enabled
            ? Math.round(Number(el.machine_start_ms))
            : null,
          machine_end_ms: el.actor_kind !== 'machine' && el.machine_enabled
            ? Math.round(Number(el.machine_end_ms))
            : null,
          wait_mode: el.wait_mode ?? null,
        });
        await mgr.save(row);
      }
      const legacyAgg = submittedCycles.length ? null : await mgr.createQueryBuilder(Element, 'e')
        .select("COALESCE(SUM(CASE WHEN e.activity_kind = 'periodic' AND e.frequency_unit = 'piece' THEN e.std_time / NULLIF(e.frequency_qty, 0) WHEN e.activity_kind = 'periodic' THEN 0 ELSE e.std_time END), 0)", 'ct')
        .where('e.station_id = :sid AND e.bol_version = :ver AND e.outlier_flag = 0 AND e.tenant_id = :tid',
          { sid: stationId, ver: version, tid: tenantId })
        .getRawOne();
      const machineOnlyCt = taskOperationMode === 'machine_only'
        ? computeCycleMetrics([], await mgr.getRepository(Element).find({
          where: withTask({
            tenant_id: tenantId,
            station_id: stationId,
            bol_version: version,
            outlier_flag: 0,
          }, scope),
        }) as any[], [], taskOperationMode).standard_ct_average
        : null;
      const ct = submittedCycles.length
        ? Number(segmentMetrics?.standard_ct_average ?? cycleResult.metrics?.standard_ct_average ?? 0)
        : taskOperationMode === 'machine_only'
          ? Number(machineOnlyCt ?? 0)
          : round2(Number(legacyAgg?.ct ?? 0));
      await mgr.update(Station, { station_id: stationId, tenant_id: tenantId }, { ct, updated_by: user, updated_at: new Date() });
      if (scope.task_id) {
        await mgr.update('t_task_station',
          { tenant_id: tenantId, task_id: scope.task_id, station_id: stationId } as any,
          { ct_snapshot: ct } as any);
      }
      return {
        ct,
        count: sorted.length,
        cycle_metrics: cycleResult.metrics,
        segment_metrics: segmentMetrics,
      };
    });

    if (!segments && payload.sample_override_reason?.trim() && cycleResult.metrics
      && cycleResult.metrics.sample_count < requiredCycleSamples(cycleResult.metrics, this.samplePolicy())
      && actor) {
      this.audit.record(
        actor,
        'cycle.sample_override',
        'cycle_analysis',
        `${stationId}:v${version}`,
        null,
        {
          reason: payload.sample_override_reason.trim(),
          sample_count: cycleResult.metrics.sample_count,
          required_count: requiredCycleSamples(cycleResult.metrics, this.samplePolicy()),
          cv: cycleResult.metrics.cv,
        },
        '-',
        scope.task_id,
      );
    }
    if (segments && payload.sample_override_reason?.trim() && segmentMetrics && actor) {
      for (const segment of segmentMetrics.segments) {
        const required = requiredCycleSamples(segment.metrics, this.samplePolicy());
        if (segment.metrics.sample_count >= required) continue;
        this.audit.record(
          actor,
          'cycle.sample_override',
          'cycle_analysis',
          `${stationId}:v${version}:segment:${segment.segment_id}`,
          null,
          {
            reason: payload.sample_override_reason.trim(),
            sample_count: segment.metrics.sample_count,
            required_count: required,
            cv: segment.metrics.cv,
          },
          '-',
          scope.task_id,
        );
      }
    }

    return {
      station_id: stationId, version, ct: result.ct, element_count: result.count,
      cycle_metrics: result.cycle_metrics,
      ...(result.segment_metrics ? { segment_metrics: result.segment_metrics } : {}),
      warnings: warnings ?? [], task_scope: scopeMarker(scope),
    };
  }

  /**
   * Excel/CSV 导入：任一行失败整批不入库（文档01 §9.3）。
   * 表头中文/英文均可；无起点列，按顺序累加时长生成时间轴；循环数按 15 计。
   */
  async importCsv(stationId: string, csvText: string, user: string, taskId?: string | null) {
    const station = await this.stations.get(stationId);
    const rows = parseCsv(csvText);
    if (rows.length < 2) {
      throw new BadRequestException({ message: 'CSV 为空或缺少表头', errors: [{ code: 'IMPORT', message: '至少需要表头+1行数据' }] });
    }
    const header = rows[0].map((h) => String(h).trim().toLowerCase());
    const find = (names: string[]) => header.findIndex((h) => names.some((n) => h === n.toLowerCase()));
    const iSeq = find(['序号', 'seq']);
    const iHand = find(['手别', 'hand']);
    const iType = find(['类型', 'type']);
    const iDesc = find(['描述', 'desc']);
    const iDur = find(['时长s', '时长(秒)', '时长', 'dur_s']);
    if ([iSeq, iHand, iType, iDesc, iDur].some((i) => i < 0)) {
      throw new BadRequestException({
        message: 'CSV 缺少必需列：序号 / 手别 / 类型 / 描述 / 时长s',
        errors: [{ code: 'IMPORT', message: `实际表头：${rows[0].join(', ')}` }],
      });
    }
    const iVa = find(['va类别', 'va_class']);
    const iOut = find(['异常标记', 'outlier_flag']);
    const iReason = find(['异常原因', 'outlier_reason']);
    const iRating = find(['评比', 'rating']);
    const iAllowance = find(['宽放', 'allowance']);
    const iActivityKind = find(['作业类别', 'activity_kind']);
    const iFrequency = find(['周期频次', 'frequency']);

    const defaults = this.defaultVaMap();
    const errors: { code: string; line: number; message: string }[] = [];
    const parsed: any[] = [];
    for (let r = 1; r < rows.length; r += 1) {
      const cells = rows[r];
      const line = r + 1;
      const dur = Number(cells[iDur]);
      const type = String(cells[iType] ?? '').trim();
      const hand = String(cells[iHand] ?? 'R').trim().toUpperCase();
      if (!Number.isFinite(dur) || dur <= 0) { errors.push({ code: 'IMPORT', line, message: `第${line}行：时长必须是>0的数字` }); continue; }
      if (!ELEMENT_TYPES.includes(type)) { errors.push({ code: 'IMPORT', line, message: `第${line}行：类型「${type}」不在动作词表（经典动素+公司动作标准）` }); continue; }
      if (!HANDS.includes(hand)) { errors.push({ code: 'IMPORT', line, message: `第${line}行：手别必须是 L/R/B` }); continue; }
      let va = iVa >= 0 ? String(cells[iVa] ?? '').trim() : '';
      if (!VA_CLASSES.includes(va)) va = defaults[type];
      const periodic = iActivityKind >= 0 && String(cells[iActivityKind] ?? '').trim() === '周期作业';
      const frequencyText = iFrequency >= 0 ? String(cells[iFrequency] ?? '').trim() : '';
      const frequencyMatch = /^每\s*([\d.]+)\s*(件|循环)$/.exec(frequencyText);
      if (periodic && (!frequencyMatch || !(Number(frequencyMatch[1]) > 0))) {
        errors.push({ code: 'IMPORT', line, message: `第${line}行：周期作业频次格式应为「每 N 件」或「每 N 循环」` });
        continue;
      }
      parsed.push({
        seq: Number(cells[iSeq]) || parsed.length + 1,
        hand,
        type,
        desc: String(cells[iDesc] ?? '').trim(),
        dur_s: dur,
        va_class: va,
        outlier_flag: iOut >= 0 && ['1', '是', 'y', 'yes'].includes(String(cells[iOut]).trim().toLowerCase()) ? 1 : 0,
        outlier_reason: iReason >= 0 ? String(cells[iReason] ?? '').trim() : '',
        rating: iRating >= 0 && Number(cells[iRating]) ? Number(cells[iRating]) : 1.0,
        allowance: iAllowance >= 0 && Number(cells[iAllowance]) ? Number(cells[iAllowance]) : 0.15,
        activity_kind: periodic ? 'periodic' : 'cycle',
        frequency_qty: periodic ? Number(frequencyMatch?.[1]) : 1,
        frequency_unit: periodic && frequencyMatch?.[2] === '循环' ? 'cycle' : 'piece',
      });
    }
    if (errors.length) {
      throw new BadRequestException({ message: 'CSV 导入整批失败（任一行不合法则整批不入库）', errors });
    }

    parsed.sort((a, b) => a.seq - b.seq);
    let cursor = 0;
    const elements = parsed.map((row, index) => {
      /* v3.29：时长先量化到 10ms 网格（与落库 round2 一致），链接累加按量化后的值——
         旧实现按原始值累加（如 1.996s→1996ms）而落库 round2→2.0s（2000ms），
         重载后与下一行起点错位产生幻影"时间重叠"（端到端复现实锤，见 deliverables/v329） */
      const dur = round2(row.dur_s);
      const el = {
        seq: index + 1,
        start_ms: cursor,
        dur_s: dur,
        hand: row.hand,
        type: row.type,
        desc: row.desc,
        va_class: row.va_class,
        outlier_flag: row.outlier_flag,
        outlier_reason: row.outlier_reason,
        rating: row.rating,
        allowance: row.allowance,
        activity_kind: row.activity_kind,
        frequency_qty: row.frequency_qty,
        frequency_unit: row.frequency_unit,
      };
      cursor += Math.round(dur * 1000);
      return el;
    });

    // A-103-4：CSV 模板列逐字不变，任务号由请求上下文注入（不新增列、不破坏回导闭环）
    return this.submit(
      stationId,
      { cycle_count: 15, cv: 0, video_id: 'excel-import', elements, task_id: taskId ?? undefined } as SubmitElementsDto,
      user,
      taskId,
    );
  }

  /** 导出当前版本要素为 CSV（Excel 可直接打开）；A-103-7：按任务上下文过滤 */
  async exportCsv(stationId: string, taskId?: string | null): Promise<string> {
    const station = await this.stations.get(stationId);
    const scope = await this.scope.resolveCurrent(stationId, taskId);
    const elements = await this.repo.find(
      withTask({ station_id: stationId, bol_version: station.version }, scope),
      { order: { seq: 'ASC' } },
    );
    const header = ['工位编码', '版本', '序号', '手别', '类型', '描述', '时长s', 'VA类别', '异常标记', '异常原因', '评比', '宽放', '标准工时', '起点ms'];
    const rows = [header, ...elements.map((el) => [
      station.station_code, station.version, el.seq, el.hand, el.type, el.desc, el.dur_s, el.va_class,
      el.outlier_flag, el.outlier_reason ?? '', el.rating, el.allowance, el.std_time, el.start_ms,
    ])];
    /* UTF-8 BOM：Excel 打开无 BOM 的 UTF-8 CSV 会按本机 ANSI（GBK）解码，
       中文表头/数据行变乱码；BOM 仅导出时加，解析侧 parseCsv 已兼容去除。 */
    return `\uFEFF${toCsv(rows)}`;
  }

  /** 人工改判：写 va_class + desc 结构化标记（文档02 §2.2 同格式），封存版本拒绝写入 */
  async updateVAClass(elementIdValue: string, payload: { va_class: string; reason: string }, user: string, taskId?: string | null) {
    const element = await this.repo.findOne({ element_id: elementIdValue });
    if (!element) throw new NotFoundException(`要素 ${elementIdValue} 不存在`);
    const scope = await this.scope.assertWritable(element.station_id, taskId);
    if (element.task_id !== scope.task_id) {
      throw new NotFoundException(`要素 ${elementIdValue} 不属于当前任务`);
    }
    if (scope.task_id) {
      assertTaskRevisionUnsubmitted(Number(element.bol_version), {
        elements: 1,
        cycles: 0,
        active_segments: 0,
      });
    }
    const station = await this.stations.get(element.station_id);
    const selectedVersion = await this.scope.selectedStationVersion(element.station_id, scope.task_id, station.version);
    if (element.bol_version !== selectedVersion) {
      throw new ConflictException(`v${element.bol_version} 已封存只读，不能改判`);
    }
    const next = payload.va_class;
    if (!VA_CLASSES.includes(next)) throw new BadRequestException('VA类别必须是 VA/RNVA/NVA');
    const reason = String(payload.reason ?? '').trim();
    if (reason.length < 5) throw new BadRequestException('改判理由至少5个字');
    const who = user.slice(0, 20);
    const marker = `[VA改判|原:${element.va_class}|新:${next}|理由:${reason}|人:${who}|${today()}]`;
    const desc = `${stripVaMarker(element.desc)} ${marker}`.slice(0, 120);
    await this.repo.update({ element_id: elementIdValue }, { va_class: next, desc });
    const ct = await this.stations.recalcCt(station.station_id, user, taskId);
    return { element_id: elementIdValue, va_class: next, desc, ct };
  }

  /** 确认暂定归类（接受规则建议值并留痕），封存版本拒绝写入 */
  async confirmVAClass(elementIdValue: string, payload: { va_class?: string }, user: string, taskId?: string | null) {
    const element = await this.repo.findOne({ element_id: elementIdValue });
    if (!element) throw new NotFoundException(`要素 ${elementIdValue} 不存在`);
    const scope = await this.scope.assertWritable(element.station_id, taskId);
    if (element.task_id !== scope.task_id) {
      throw new NotFoundException(`要素 ${elementIdValue} 不属于当前任务`);
    }
    if (scope.task_id) {
      assertTaskRevisionUnsubmitted(Number(element.bol_version), {
        elements: 1,
        cycles: 0,
        active_segments: 0,
      });
    }
    const station = await this.stations.get(element.station_id);
    const selectedVersion = await this.scope.selectedStationVersion(element.station_id, scope.task_id, station.version);
    if (element.bol_version !== selectedVersion) {
      throw new ConflictException(`v${element.bol_version} 已封存只读，不能确认`);
    }
    const value = VA_CLASSES.includes(payload.va_class ?? '') ? (payload.va_class as string) : element.va_class;
    const who = user.slice(0, 20);
    const marker = `[VA确认|类:${value}|人:${who}|${today()}]`;
    const desc = `${stripVaMarker(element.desc)} ${marker}`.slice(0, 120);
    await this.repo.update({ element_id: elementIdValue }, { va_class: value, desc });
    const ct = await this.stations.recalcCt(station.station_id, user, taskId);
    return { element_id: elementIdValue, va_class: value, desc, ct };
  }
}
