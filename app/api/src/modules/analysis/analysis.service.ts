import { InjectDataSource } from '@nestjs/typeorm';
import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RulesService } from '../../core/rules/rules.service';
import { StationRepository } from '../stations/stations.service';
import { ElementRepository } from '../elements/element.repository';
import { analyzeStation, buildLineAnalysis } from './engine';
import { TaskScopeService } from '../../core/task-scope/task-scope.service';
import { scopeMarker, withTask } from '../../core/task-scope/task-scope';
import { TaskStation } from '../../entities/task-station.entity';
import { DecompositionTask } from '../../entities/decomposition-task.entity';
import { currentTenantId } from '../../tenant/tenant-context';
import { CycleObservation } from '../../entities/cycle-observation.entity';
import { DecompositionSegment } from '../../entities/decomposition-segment.entity';
import {
  aggregateCycleElements,
  computeCycleMetrics,
  elementsWithPeriodicUnitTime,
  type CycleActionSampleStats,
  type CycleElementTime,
  type CycleSample,
} from '../elements/cycle-metrics';
import { loadCycleTemplateActions } from '../elements/cycle-template-actions';
import { aggregateStationSegments, type StationSegmentAggregation } from '../elements/segment-metrics';
import { makeBucketResolver } from '../batch-export/time-buckets';
import { round2 } from '../../core/shared/util';

export type AnalysisSource = 'manual' | 'ai_assisted';

/**
 * 来源线过滤：manual 兼容历史 null/空来源（按手工处理），ai_assisted 精确匹配。
 * 与 source_counts 的口径保持一致。
 */
export function filterBySource<T extends { source?: string | null }>(elements: T[], source?: AnalysisSource): T[] {
  if (!source) return elements;
  if (source === 'manual') return elements.filter((el) => el.source !== 'ai_assisted');
  return elements.filter((el) => el.source === 'ai_assisted');
}

function cycleActionOutliers(actions: Array<CycleElementTime & CycleActionSampleStats>) {
  return actions
    .filter((action) => action.statistical_outlier_cycle_numbers.length > 0)
    .map((action) => ({
      element_id: String(action.element_id ?? ''),
      seq: Number(action.seq ?? 0),
      type: String(action.type ?? ''),
      desc: String(action.desc ?? ''),
      statistical_outlier_cycle_numbers: action.statistical_outlier_cycle_numbers,
      effective_sample_count: action.effective_sample_count,
      eligible_cycle_count: action.eligible_cycle_count,
    }));
}

type MachineCtBreakdown = { va: number; rnva: number; nva: number };
type MachineVaClass = keyof MachineCtBreakdown;

function machineVaClass(element: CycleElementTime): MachineVaClass {
  const explicitClassification = /\[VA(?:改判|确认)\|/.test(String(element.desc ?? ''));
  if (element.va_class === 'NVA' && !explicitClassification) return 'rnva';
  if (element.va_class === 'VA') return 'va';
  if (element.va_class === 'NVA') return 'nva';
  return 'rnva';
}

function intervalUnionSeconds(intervals: Array<{ start: number; end: number }>) {
  const ordered = intervals.filter((interval) => interval.end > interval.start)
    .sort((left, right) => left.start - right.start || left.end - right.end);
  let totalMs = 0;
  let start: number | null = null;
  let end = 0;
  for (const interval of ordered) {
    if (start === null) {
      start = interval.start;
      end = interval.end;
    } else if (interval.start <= end) {
      end = Math.max(end, interval.end);
    } else {
      totalMs += end - start;
      start = interval.start;
      end = interval.end;
    }
  }
  if (start !== null) totalMs += end - start;
  return totalMs / 1000;
}

function machineOnlyCategoryBreakdown(
  elements: CycleElementTime[],
  cycles: CycleSample[],
  ct: number,
): MachineCtBreakdown {
  const classWeights: MachineCtBreakdown = { va: 0, rnva: 0, nva: 0 };
  const included = cycles.filter((cycle) =>
    (cycle.include_in_stats === true || Number(cycle.include_in_stats) === 1)
    && Number(cycle.good_qty ?? 1) > 0);
  if (included.length > 0) {
    const standardCycles = included.filter((cycle) =>
      ['normal', 'variant'].includes(String(cycle.status ?? 'normal').toLowerCase()));
    for (const cycle of standardCycles) {
      const quantity = Number(cycle.good_qty ?? 1);
      const byClass: Record<MachineVaClass, Array<{ start: number; end: number }>> = {
        va: [], rnva: [], nva: [],
      };
      for (const element of elements) {
        if (element.actor_kind !== 'machine' || element.cycle_id !== cycle.cycle_id
          || Number(element.outlier_flag) === 1) continue;
        const start = Math.max(Number(cycle.start_ms), Number(element.start_ms ?? 0));
        const end = Math.min(
          Number(cycle.end_ms),
          Number(element.start_ms ?? 0) + Math.round(Number(element.dur_s ?? 0) * 1000),
        );
        if (end > start) byClass[machineVaClass(element)].push({ start, end });
      }
      for (const key of Object.keys(byClass) as MachineVaClass[]) {
        classWeights[key] += intervalUnionSeconds(byClass[key]) / quantity;
      }
    }
  } else {
    const groups = new Map<string, CycleElementTime[]>();
    for (const element of elements) {
      if (element.actor_kind !== 'machine' || Number(element.outlier_flag) === 1) continue;
      const group = String(element.cycle_id ?? 'unassigned');
      groups.set(group, [...(groups.get(group) ?? []), element]);
    }
    for (const group of groups.values()) {
      const byClass: Record<MachineVaClass, Array<{ start: number; end: number }>> = {
        va: [], rnva: [], nva: [],
      };
      for (const element of group) {
        const start = Number(element.start_ms ?? 0);
        const end = start + Math.round(Number(element.dur_s ?? 0) * 1000);
        if (end > start) byClass[machineVaClass(element)].push({ start, end });
      }
      for (const key of Object.keys(byClass) as MachineVaClass[]) {
        classWeights[key] += intervalUnionSeconds(byClass[key]) / Math.max(1, groups.size);
      }
    }
  }

  const weightTotal = classWeights.va + classWeights.rnva + classWeights.nva;
  if (ct <= 0) return { va: 0, rnva: 0, nva: 0 };
  if (weightTotal <= 0) return { va: 0, rnva: ct, nva: 0 };

  const breakdown: MachineCtBreakdown = {
    va: round2(ct * classWeights.va / weightTotal),
    rnva: round2(ct * classWeights.rnva / weightTotal),
    nva: round2(ct * classWeights.nva / weightTotal),
  };
  const primary = (Object.keys(classWeights) as MachineVaClass[])
    .sort((left, right) => classWeights[right] - classWeights[left])[0];
  breakdown[primary] = round2(breakdown[primary] + ct
    - breakdown.va - breakdown.rnva - breakdown.nva);
  return breakdown;
}

function applyMachineOnlyStationMetrics(
  result: any,
  elements: CycleElementTime[],
  cycles: CycleSample[],
  standardCt: number,
  segmented?: StationSegmentAggregation,
) {
  const ct = round2(Number(standardCt) || 0);
  const breakdown = segmented
    ? segmented.segments.reduce<MachineCtBreakdown>((total, segment) => {
      if (!segment.include_in_ct) return total;
      const values = machineOnlyCategoryBreakdown(
        segment.elements,
        segment.cycles,
        Number(segment.metrics.standard_ct_average ?? 0),
      );
      return {
        va: round2(total.va + values.va),
        rnva: round2(total.rnva + values.rnva),
        nva: round2(total.nva + values.nva),
      };
    }, { va: 0, rnva: 0, nva: 0 })
    : machineOnlyCategoryBreakdown(elements, cycles, ct);
  const machineElementCount = elements.filter((element) =>
    element.actor_kind === 'machine' && Number(element.outlier_flag) !== 1).length;
  return {
    ...result,
    metrics: {
      ...result.metrics,
      ct,
      tt_gap: round2(ct - Number(result.metrics.tt ?? 0)),
      element_count: machineElementCount,
      va: breakdown.va,
      rnva: breakdown.rnva,
      nva: breakdown.nva,
      va_pct: ct > 0 ? round2(breakdown.va / ct * 100) : 0,
      rnva_pct: ct > 0 ? round2(breakdown.rnva / ct * 100) : 0,
      nva_pct: ct > 0 ? round2(breakdown.nva / ct * 100) : 0,
    },
  };
}

/**
 * 分析服务：加载（租户隔离）→ 引擎计算（纯函数）→ 组装响应。
 * 规则版本随响应带回（va_rules / waste_triggers 的 RV 号），保证结论可追溯。
 *
 * v3.67 来源线隔离：可选 source 过滤，AI 分解与手工分解分别分析、分别出结论；
 * 响应回带 element_source / source_counts，下游措施据此带上溯源依据。
 */
@Injectable()
export class AnalysisService {
  private readonly stationRepo: StationRepository;
  private readonly elementRepo: ElementRepository;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly rules: RulesService,
    private readonly scope: TaskScopeService,
  ) {
    this.stationRepo = new StationRepository(ds);
    this.elementRepo = new ElementRepository(ds);
  }

  /** 单工位分析（VA 归类 + 6 类浪费 + 双手图 + 待复核/异常清单） */
  async analyzeStation(stationId: string, taskId?: string | null, source?: AnalysisSource) {
    const station = await this.stationRepo.findOne({ station_id: stationId });
    if (!station) throw new NotFoundException(`工位 ${stationId} 不存在`);
    const scope = await this.scope.resolveCurrent(stationId, taskId);
    const taskLink = scope.task_id
      ? await this.ds.getRepository(TaskStation).findOne({
        where: { tenant_id: currentTenantId() ?? 'DEFAULT', task_id: scope.task_id, station_id: stationId },
      } as any)
      : null;
    if (scope.task_id && !taskLink) {
      throw new NotFoundException(`工位 ${stationId} 不属于任务 ${scope.task_no ?? scope.task_id}`);
    }
    const analysisStation = taskLink
      ? {
        ...station,
        station_code: taskLink.station_code_snapshot || station.station_code,
        version: Number(taskLink.bol_version) || station.version,
        tt: taskLink.tt_snapshot ?? station.tt,
      }
      : station;
    const rawElements = await this.elementRepo.find(
      withTask({ station_id: stationId, bol_version: analysisStation.version }, scope),
      { order: { seq: 'ASC' } },
    );
    const sourceCounts = {
      manual: rawElements.filter((el: any) => el.source !== 'ai_assisted').length,
      ai_assisted: rawElements.filter((el: any) => el.source === 'ai_assisted').length,
    };
    const cycles = scope.task_id
      ? await this.ds.getRepository(CycleObservation).find({
        where: {
          tenant_id: currentTenantId() ?? 'DEFAULT',
          task_id: scope.task_id,
          station_id: stationId,
          bol_version: analysisStation.version,
        },
        order: { cycle_no: 'ASC' },
      })
      : [];
    const templateActions = cycles.length ? await loadCycleTemplateActions(this.ds, cycles) : [];
    const segments = scope.task_id
      ? await this.ds.getRepository(DecompositionSegment).find({
        where: {
          tenant_id: currentTenantId() ?? 'DEFAULT',
          task_id: scope.task_id,
          station_id: stationId,
          bol_version: analysisStation.version,
          is_active: 1,
        },
        order: { segment_no: 'ASC' },
      })
      : [];
    const operationMode = taskLink?.operation_mode ?? 'person_only';
    const segmented = aggregateStationSegments(cycles, rawElements as any[], templateActions, segments, operationMode);
    const cycleActions = segmented ?? (cycles.length ? aggregateCycleElements(rawElements as any[], cycles, templateActions) : null);
    const allElements = cycleActions?.actions ?? elementsWithPeriodicUnitTime(rawElements as any[], cycles);
    const elements = filterBySource(allElements, source);
    const metricElements = filterBySource(rawElements, source);
    const sourceSegmented = source
      ? aggregateStationSegments(cycles, metricElements as any[], templateActions, segments, operationMode)
      : segmented;
    const sourceCycleActions = source
      ? sourceSegmented ?? aggregateCycleElements(metricElements as any[], cycles, templateActions)
      : cycleActions;
    const cycleMetrics = !segmented && (cycles.length > 0 || operationMode === 'machine_only')
      ? computeCycleMetrics(cycles, metricElements as any[], templateActions, operationMode)
      : null;
    const vaRules = this.rules.getActive('va_rules');
    const wasteRules = this.rules.getActive('waste_triggers');
    const baseResult = analyzeStation(analysisStation, elements, vaRules.json, wasteRules.json);
    const result = operationMode === 'machine_only'
      ? applyMachineOnlyStationMetrics(
        baseResult,
        metricElements,
        cycles,
        sourceSegmented?.standard_ct_average ?? cycleMetrics?.standard_ct_average ?? 0,
        sourceSegmented ?? undefined,
      )
      : baseResult;
    return {
      ...result,
      detail: this.buildMotionDetail(result.elements, result.wastes),
      element_source: source ?? 'all',
      source_counts: sourceCounts,
      cycle_metrics: cycleMetrics,
      segment_metrics: sourceSegmented,
      cycle_action_variations: (cycleActions?.variations ?? [])
        .filter((variation) => !source || variation.source === source),
      template_coverage: sourceCycleActions?.template_coverage ?? null,
      template_coverage_by_segment: sourceSegmented?.template_coverage_by_segment ?? [],
      cycle_action_outliers: cycleActionOutliers(sourceCycleActions?.actions ?? []),
      rule_versions: { va_rules: vaRules.version, waste_triggers: wasteRules.version },
      task_scope: scopeMarker(scope),
    };
  }

  /**
   * 动作分析明细（v3.48；与「Motion analysis_改善建议.xlsx · 动作分析-VA」同构）：
   * 每个生效要素一行——seq / ST / 作业内容 / VA 分类 / 浪费类型 / 改善方向。
   *
   * 口径（纯规则，零 LLM）：
   *  - 浪费类型 = waste_triggers 命中该要素的 waste 名（要素级 + 工位级聚合并集）；
   *  - 改善方向 = ecrsa_map 中该 waste 的 measure 模板（按 waste 去重、保序）。
   * LLM 生成的个性化浪费证据与问题清单在「浪费识别 / AI 建议」两个独立模块页呈现——
   * 本表不跨模块合并数据（双模块边界铁律），只做规则口径的全要素总览。
   */
  private buildMotionDetail(classified: any[], wastes: any[]) {
    const measuresByWaste = new Map<string, string[]>();
    try {
      const ecrsa = this.rules.getActive('ecrsa_map').json;
      for (const m of ecrsa?.mappings ?? []) {
        if (!m?.waste || !m?.measure) continue;
        const list = measuresByWaste.get(m.waste) ?? [];
        if (!list.includes(m.measure)) list.push(m.measure);
        measuresByWaste.set(m.waste, list);
      }
    } catch { /* 规则缺失时仅展示浪费类型，改善方向列留空——不阻断分析 */ }
    return classified
      .filter((el) => Number(el.outlier_flag) === 0)
      .sort((a: any, b: any) => Number(a.seq) - Number(b.seq))
      .map((el: any) => {
        const hits = wastes.filter((w: any) => w.element_ids.includes(el.element_id));
        // 同名浪费可能被多个触发器命中（如 WT13 要素级 + WT14 工位级）→ 去重保序
        const wasteTypes = [...new Set(hits.map((w: any) => w.waste as string))];
        const directions = [...new Set(hits.flatMap((w: any) => measuresByWaste.get(w.waste) ?? []))];
        return {
          element_id: el.element_id,
          seq: Number(el.seq),
          segment_id: el.segment_id,
          segment_no: el.segment_no,
          segment_name: el.segment_name,
          segment_seq: el.segment_seq,
          type: el.type,
          desc: el.desc,
          is_cycle_variation: el.is_cycle_variation === true,
          va_class: el.va_effective,
          std_time: Number(el.std_time),
          waste_types: wasteTypes,
          directions,
        };
      });
  }

  /** 指定版本工位分析（compare 模块用：对比任意两版；封存版本同样可分析——只读） */
  async analyzeStationAtVersion(
    station: any,
    version: number,
    taskId?: string | null,
    source?: AnalysisSource,
    operationModeOverride?: TaskStation['operation_mode'],
  ) {
    const scope = await this.scope.resolveCurrent(station.station_id, taskId);
    const taskLink = scope.task_id
      ? await this.ds.getRepository(TaskStation).findOne({
        where: {
          tenant_id: currentTenantId() ?? 'DEFAULT',
          task_id: scope.task_id,
          station_id: station.station_id,
        },
      } as any)
      : null;
    const operationMode = operationModeOverride ?? taskLink?.operation_mode ?? 'person_only';
    const rawElements = await this.elementRepo.find(
      withTask({ station_id: station.station_id, bol_version: version }, scope),
      { order: { seq: 'ASC' } },
    );
    const sourceCounts = {
      manual: rawElements.filter((el: any) => el.source !== 'ai_assisted').length,
      ai_assisted: rawElements.filter((el: any) => el.source === 'ai_assisted').length,
    };
    const cycles = scope.task_id
      ? await this.ds.getRepository(CycleObservation).find({
        where: {
          tenant_id: currentTenantId() ?? 'DEFAULT',
          task_id: scope.task_id,
          station_id: station.station_id,
          bol_version: version,
        },
        order: { cycle_no: 'ASC' },
      })
      : [];
    const templateActions = cycles.length ? await loadCycleTemplateActions(this.ds, cycles) : [];
    const segments = scope.task_id
      ? await this.ds.getRepository(DecompositionSegment).find({
        where: {
          tenant_id: currentTenantId() ?? 'DEFAULT',
          task_id: scope.task_id,
          station_id: station.station_id,
          bol_version: version,
          is_active: 1,
        },
        order: { segment_no: 'ASC' },
      })
      : [];
    const segmented = aggregateStationSegments(cycles, rawElements as any[], templateActions, segments, operationMode);
    const cycleActions = segmented ?? (cycles.length ? aggregateCycleElements(rawElements as any[], cycles, templateActions) : null);
    const allElements = cycleActions?.actions ?? elementsWithPeriodicUnitTime(rawElements as any[], cycles);
    const elements = filterBySource(allElements, source);
    const metricElements = filterBySource(rawElements, source);
    const sourceSegmented = source
      ? aggregateStationSegments(cycles, metricElements as any[], templateActions, segments, operationMode)
      : segmented;
    const sourceCycleActions = source
      ? sourceSegmented ?? aggregateCycleElements(metricElements as any[], cycles, templateActions)
      : cycleActions;
    const cycleMetrics = !segmented && (cycles.length > 0 || operationMode === 'machine_only')
      ? computeCycleMetrics(cycles, metricElements as any[], templateActions, operationMode)
      : null;
    const vaRules = this.rules.getActive('va_rules');
    const wasteRules = this.rules.getActive('waste_triggers');
    const baseResult = analyzeStation(station, elements, vaRules.json, wasteRules.json);
    const result = operationMode === 'machine_only'
      ? applyMachineOnlyStationMetrics(
        baseResult,
        metricElements,
        cycles,
        sourceSegmented?.standard_ct_average ?? cycleMetrics?.standard_ct_average ?? 0,
        sourceSegmented ?? undefined,
      )
      : baseResult;
    return {
      ...result,
      element_source: source ?? 'all',
      source_counts: sourceCounts,
      cycle_metrics: cycleMetrics,
      segment_metrics: sourceSegmented,
      cycle_action_variations: (cycleActions?.variations ?? [])
        .filter((variation) => !source || variation.source === source),
      template_coverage: sourceCycleActions?.template_coverage ?? null,
      template_coverage_by_segment: sourceSegmented?.template_coverage_by_segment ?? [],
      cycle_action_outliers: cycleActionOutliers(sourceCycleActions?.actions ?? []),
    };
  }

  /**
   * 产线分析（山积图行 + 平衡率 + 瓶颈榜 Top5）
   *
   * v3.55：visibleStationIds 收口——产线级分析会返回整条线所有工位的 CT/VA/浪费明细，
   * 这是「进示例装配线看别人结果」的主要入口。传入可见工位集合后，
   * **在引擎计算之前**过滤（不是计算完再筛行），否则 balance_rate/totals/bottleneck
   * 仍是全线的聚合值，等于换个姿势泄露。visibleStationIds=null/undefined → 不限制。
   */
  async analyzeLine(lineId: string, visibleStationIds?: string[] | null, taskId?: string | null, source?: AnalysisSource) {
    // 产线级聚合：按产线解析一次任务上下文，避免逐工位解析出现口径漂移
    const scope = await this.scope.resolveForLineCurrent(lineId, taskId);
    const allStations = await this.stationRepo.find({ line_id: lineId }, { order: { station_id: 'ASC' } });
    if (allStations.length === 0) throw new NotFoundException(`产线 ${lineId} 不存在或无工位`);
    let stations = allStations;
    if (scope.task_id) {
      const links = await this.ds.getRepository(TaskStation).find({
        where: {
          tenant_id: currentTenantId() ?? 'DEFAULT',
          task_id: scope.task_id,
          membership_status: 'active',
        } as any,
      });
      const allowedIds = new Set(links.map((link) => String(link.station_id)));
      stations = stations.filter((station) => allowedIds.has(String(station.station_id)));
    } else if (visibleStationIds) {
      const allow = new Set(visibleStationIds);
      stations = stations.filter((s) => allow.has(s.station_id));
      if (stations.length === 0) throw new NotFoundException(`产线 ${lineId} 不在你的可见范围`);
    }
    const stationById = new Map(stations.map((station) => [station.station_id, station]));
    const scopedTask = scope.task_id
      ? await this.ds.getRepository(DecompositionTask).findOne({
        where: { tenant_id: currentTenantId() ?? 'DEFAULT', task_id: scope.task_id },
      } as any)
      : null;
    const taskLinks = scope.task_id
      ? await this.ds.getRepository(TaskStation).find({
        where: {
          tenant_id: currentTenantId() ?? 'DEFAULT',
          task_id: scope.task_id,
          ...(!scopedTask || !['closed', 'archived'].includes(scopedTask.status) ? { membership_status: 'active' } : {}),
        } as any,
        order: { seq_no: 'ASC' },
      } as any)
      : [];
    if (scope.task_id && taskLinks.length === 0) {
      throw new NotFoundException(`任务 ${scope.task_no ?? scope.task_id} 没有关联工位，无法生成产线分析`);
    }

    const lineStations = taskLinks.length
      ? taskLinks.flatMap((link) => {
        const station = stationById.get(link.station_id);
        if (!station) return [];
        return [{
          station: {
            ...station,
             station_code: link.station_code_snapshot || station.station_code,
            name: link.station_name_snapshot || station.name,
            version: Number(link.bol_version) || station.version,
            tt: link.tt_snapshot ?? station.tt,
            task_seq_no: Number(link.seq_no) || 0,
          },
          seqNo: Number(link.seq_no) || 0,
        }];
      })
      : stations.map((station, index) => ({ station, seqNo: index + 1 }));

    if (lineStations.length === 0) throw new NotFoundException(`任务 ${scope.task_no ?? scope.task_id} 没有可见工位`);

    const rows: { station: any; elements: any[] }[] = [];
    const sourceStationCounts = { manual: 0, ai_assisted: 0 };
    const sourceMissingStationIds: Record<AnalysisSource, string[]> = { manual: [], ai_assisted: [] };
    const cycleActionVariations: { station_id: string; cycle_id: string; cycle_no: number; kind: string; representative_seq?: number; sample_seq?: number; analysis_seq?: number; representative_desc?: string; sample_desc?: string; segment_id?: string; segment_no?: number; segment_name?: string }[] = [];
    const cycleMetricsByStation: Record<string, ReturnType<typeof computeCycleMetrics>> = {};
    const segmentMetricsByStation: Record<string, StationSegmentAggregation> = {};
    const missingStationIds: string[] = [];
    for (const { station, seqNo } of lineStations) {
      const raw = await this.elementRepo.find(
        withTask({ station_id: station.station_id, bol_version: station.version }, scope),
        { order: { seq: 'ASC' } },
      );
      const cycles = scope.task_id
        ? await this.ds.getRepository(CycleObservation).find({
          where: {
            tenant_id: currentTenantId() ?? 'DEFAULT',
            task_id: scope.task_id,
            station_id: station.station_id,
            bol_version: station.version,
          },
          order: { cycle_no: 'ASC' },
        })
        : [];
      const templateActions = cycles.length ? await loadCycleTemplateActions(this.ds, cycles) : [];
      const segments = scope.task_id
        ? await this.ds.getRepository(DecompositionSegment).find({
          where: {
            tenant_id: currentTenantId() ?? 'DEFAULT',
            task_id: scope.task_id,
            station_id: station.station_id,
            bol_version: station.version,
            is_active: 1,
          },
          order: { segment_no: 'ASC' },
        })
        : [];
      const taskLink = taskLinks.find((link) => link.station_id === station.station_id);
      const operationMode = taskLink?.operation_mode ?? 'person_only';
      const segmented = aggregateStationSegments(cycles, raw as any[], templateActions, segments, operationMode);
      const cycleActions = segmented ?? (cycles.length ? aggregateCycleElements(raw as any[], cycles, templateActions) : null);
      const all = cycleActions?.actions ?? elementsWithPeriodicUnitTime(raw as any[], cycles);
      const metricElements = filterBySource(raw, source);
      const sourceSegmented = source
        ? aggregateStationSegments(cycles, metricElements as any[], templateActions, segments, operationMode)
        : segmented;
      if (sourceSegmented) segmentMetricsByStation[station.station_id] = sourceSegmented;
      else if (cycles.length) {
        cycleMetricsByStation[station.station_id] = computeCycleMetrics(cycles, metricElements as any[], templateActions, operationMode);
      }
      for (const variation of cycleActions?.variations ?? []) {
        if (source && variation.source !== source) continue;
        cycleActionVariations.push({ station_id: station.station_id, ...variation });
      }
      if (all.some((el) => el.source !== 'ai_assisted')) sourceStationCounts.manual += 1;
      if (all.some((el) => el.source === 'ai_assisted')) sourceStationCounts.ai_assisted += 1;
      if (!all.some((el) => el.source !== 'ai_assisted')) sourceMissingStationIds.manual.push(station.station_id);
      if (!all.some((el) => el.source === 'ai_assisted')) sourceMissingStationIds.ai_assisted.push(station.station_id);
      const elements = filterBySource(all, source);
      if (elements.length === 0) {
        missingStationIds.push(station.station_id);
        continue;
      }
      rows.push({ station: { ...station, task_seq_no: seqNo }, elements });
    }
    const vaRules = this.rules.getActive('va_rules');
    const wasteRules = this.rules.getActive('waste_triggers');
    const motionRules = this.rules.getActive('motion_standard');
    const resolveBucket = makeBucketResolver(motionRules.json);
    const result = rows.length > 0
      ? buildLineAnalysis(lineId, rows, vaRules.json, wasteRules.json, (type) => resolveBucket(type) === 'wait')
      : {
        line_id: lineId,
        tt_s: lineStations[0]?.station?.tt ?? 0,
        station_count: 0,
        balance_rate: 0,
        operator_balance_rate: 0,
        rows: [],
        bottleneck: [],
        totals: { ct_s: 0, va_s: 0, rnva_s: 0, nva_s: 0, outlier_count: 0 },
      };
    const seqByStation = new Map(lineStations.map(({ station, seqNo }) => [station.station_id, seqNo]));
    const orderedRows = result.rows.map((row: any, index: number) => ({
      ...row,
      station_code: stationById.get(row.station_id)?.station_code ?? row.station_id,
      seq_no: seqByStation.get(row.station_id) || index + 1,
    }));
    const bottleneck = result.bottleneck.map((row: any) => ({
      ...row,
      station_code: stationById.get(row.station_id)?.station_code ?? row.station_id,
    }));
    // v3.3 enrich：产线元数据（名称/工艺/产品/区域/公司）——驾驶舱页头与摘要面板展示
    const meta = await this.lineMeta(lineId, stations[0]?.tenant_id);
    return {
      ...result,
      rows: orderedRows,
      bottleneck,
      ...meta,
      element_source: source ?? 'all',
      task_scope: scopeMarker(scope),
      expected_station_count: lineStations.length,
      missing_station_ids: source ? sourceMissingStationIds[source] : missingStationIds,
      source_station_counts: sourceStationCounts,
      source_missing_station_ids: sourceMissingStationIds,
      cycle_action_variations: cycleActionVariations,
      cycle_metrics_by_station: cycleMetricsByStation,
      segment_metrics_by_station: segmentMetricsByStation,
      rule_versions: {
        va_rules: vaRules.version,
        waste_triggers: wasteRules.version,
        motion_standard: motionRules.version,
      },
    };
  }

  /** 产线元数据（t_line + t_tenant join；无记录时降级为 lineId 本身） */
  private async lineMeta(lineId: string, tenantId?: string) {
    const empty = { line_name: lineId, process_type: null, product_type: null, product_project: null, region: null, company: null };
    if (!tenantId) return empty;
    const line = (await this.ds.getRepository('t_line').findOneBy({ tenant_id: tenantId, line_id: lineId } as any)) as any;
    if (!line) return empty;
    const tenant = (await this.ds.getRepository('t_tenant').findOneBy({ tenant_id: tenantId } as any)) as any;
    return {
      line_name: line.name ?? lineId,
      process_type: line.process_type ?? null,
      product_type: line.product_type ?? null,
      product_project: line.product_project ?? null,
      region: tenant?.region ?? null,
      company: tenant?.name ?? null,
    };
  }
}
