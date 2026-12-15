import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { AuthUser } from '../../auth/auth-user.interface';
import { Element } from '../../entities/element.entity';
import { Line } from '../../entities/line.entity';
import { Station } from '../../entities/station.entity';
import { TaskStation } from '../../entities/task-station.entity';
import { CycleObservation } from '../../entities/cycle-observation.entity';
import { DecompositionSegment } from '../../entities/decomposition-segment.entity';
import { computeStd } from '../elements/validation';
import {
  aggregateCycleElements,
  computeCycleMetrics,
  elementsWithPeriodicUnitTime,
} from '../elements/cycle-metrics';
import { aggregateStationSegments } from '../elements/segment-metrics';
import { loadCycleTemplateActions } from '../elements/cycle-template-actions';
import { TasksService } from '../decomposition-tasks/tasks.service';
import { resolveTaskProjectNumber } from '../decomposition-tasks/task-project-number';
import { RulesService } from '../../core/rules/rules.service';
import { buildBolWorkbook, type BolAction, type BolStation } from './bol-template-workbook';
import { makeBucketResolver } from './time-buckets';
import {
  machineActorDetailFromElement,
  machineDetailFromElement,
  machineTimeBySampleElementId,
  machineTimeForAction,
  type MachineDetailRow,
} from './machine-details';
import { selectPlanningSourceElements } from '../line-balance-planning/planning-source-elements';

const MAX_STATIONS = 200;
const MAX_ACTIONS = 496;
const TEMPLATE_NAME = 'BOL Template v01 20201015.xlsx';

export interface BolCurrentExportResult {
  buffer: Buffer;
  taskNo: string;
  stationCount: number;
  actionCount: number;
  projectInfoFound: boolean;
}

function findTemplatePath(): string {
  const candidates = [
    resolve(process.cwd(), 'standard_format', TEMPLATE_NAME),
    resolve(process.cwd(), '..', 'standard_format', TEMPLATE_NAME),
    resolve(process.cwd(), '..', '..', 'standard_format', TEMPLATE_NAME),
    resolve(__dirname, '../../../../../../standard_format', TEMPLATE_NAME),
    resolve(__dirname, '../../../../../standard_format', TEMPLATE_NAME),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new NotFoundException('找不到公司 BOL 模板，请确认 standard_format 模板已随程序部署');
  return found;
}

function standardTime(element: Element): number {
  const stored = element.std_time;
  const value = stored === null || stored === undefined ? Number.NaN : Number(stored);
  if (Number.isFinite(value)) return Math.round(value * 100) / 100;
  return computeStd(
    Number(element.dur_s),
    Number(element.rating ?? 1),
    Number(element.allowance ?? 0.15),
  );
}

@Injectable()
export class BolCurrentExportService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly tasks: TasksService,
    private readonly rules: RulesService,
  ) {}

  async export(taskId: string, stationFilter: string | undefined, user: AuthUser): Promise<BolCurrentExportResult> {
    if (!taskId?.trim()) throw new BadRequestException('导出 BOL 汇总表必须指定当前任务');
    const task = await this.tasks.assertTaskReadable(taskId, user);
    const links = await this.ds.getRepository(TaskStation).find({
      where: { tenant_id: user.tenantId, task_id: task.task_id },
      order: { seq_no: 'ASC' },
    });
    const includeWithdrawn = ['closed', 'archived'].includes(task.status);
    const eligibleLinks = links.filter((link) =>
      link.membership_status !== 'withdrawn' || includeWithdrawn);
    if (!eligibleLinks.length) throw new BadRequestException(`任务 ${task.task_no} 没有关联可导出的工位`);

    const requestedIds = stationFilter?.split(',').map((value) => value.trim()).filter(Boolean);
    const requested = requestedIds?.length ? new Set(requestedIds) : null;
    if (requested && requested.size !== requestedIds?.length) throw new BadRequestException('工位选择包含重复项');
    const linkByStation = new Map(eligibleLinks.map((link) => [String(link.station_id), link]));
    if (requested) {
      const unknown = [...requested].filter((stationId) => !linkByStation.has(stationId));
      if (unknown.length) throw new BadRequestException('所选工位不属于当前任务或已退出任务');
    }
    const selectedLinks = requested
      ? eligibleLinks.filter((link) => requested.has(String(link.station_id)))
      : eligibleLinks;
    if (!selectedLinks.length) throw new BadRequestException('请至少选择一个工位');
    if (selectedLinks.length > MAX_STATIONS) throw new BadRequestException(`最多可一次导出 ${MAX_STATIONS} 个工位`);

    const stationIds = selectedLinks.map((link) => String(link.station_id));
    const stationRows = await this.ds.getRepository(Station).find({
      where: { tenant_id: user.tenantId, station_id: In(stationIds) },
    });
    const stationById = new Map(stationRows.map((station) => [String(station.station_id), station]));
    if (stationById.size !== selectedLinks.length) {
      throw new NotFoundException('当前任务中有工位主数据缺失，无法生成公司 BOL 模板');
    }

    const versionByStation = new Map(selectedLinks.map((link) =>
      [String(link.station_id), Number(link.bol_version)]));
    const resolveBucket = makeBucketResolver(this.rules.getActive('motion_standard').json);
    const elements = await this.ds.getRepository(Element).find({
      where: { tenant_id: user.tenantId, task_id: task.task_id, station_id: In(stationIds) },
      order: { seq: 'ASC' },
    });
    const cycleRows = await this.ds.getRepository(CycleObservation).find({
      where: { tenant_id: user.tenantId, task_id: task.task_id, station_id: In(stationIds) },
      order: { cycle_no: 'ASC' },
    });
    const segmentRows = await this.ds.getRepository(DecompositionSegment).find({
      where: {
        tenant_id: user.tenantId,
        task_id: task.task_id,
        station_id: In(stationIds),
        is_active: 1,
      },
      order: { segment_no: 'ASC' },
    });
    const templateActions = await loadCycleTemplateActions(this.ds, cycleRows);
    const stationOrder = new Map(selectedLinks.map((link, index) => [String(link.station_id), index]));
    const currentManualElements = elements
      .filter((element) =>
        element.source === 'manual' &&
        Number(element.bol_version) === versionByStation.get(String(element.station_id)))
      .sort((a, b) =>
        (stationOrder.get(String(a.station_id)) ?? Number.MAX_SAFE_INTEGER)
          - (stationOrder.get(String(b.station_id)) ?? Number.MAX_SAFE_INTEGER)
        || Number(a.seq) - Number(b.seq));
    const cyclesByStation = new Map<string, CycleObservation[]>();
    for (const cycle of cycleRows) {
      const stationId = String(cycle.station_id);
      if (Number(cycle.bol_version) !== versionByStation.get(stationId)) continue;
      const stationCycles = cyclesByStation.get(stationId) ?? [];
      stationCycles.push(cycle);
      cyclesByStation.set(stationId, stationCycles);
    }
    const segmentsByStation = new Map<string, DecompositionSegment[]>();
    for (const segment of segmentRows) {
      const stationId = String(segment.station_id);
      if (Number(segment.bol_version) !== versionByStation.get(stationId)) continue;
      const stationSegments = segmentsByStation.get(stationId) ?? [];
      stationSegments.push(segment);
      segmentsByStation.set(stationId, stationSegments);
    }

    const actionsByStation = new Map<string, BolAction[]>();
    const machineCtByStation = new Map<string, number>();
    const machineDetails: MachineDetailRow[] = [];
    for (const stationId of stationIds) {
      const stationElements = currentManualElements.filter((element) =>
        String(element.station_id) === stationId);
      const stationCycles = cyclesByStation.get(stationId) ?? [];
      const stationSegments = segmentsByStation.get(stationId) ?? [];
      const link = linkByStation.get(stationId)!;
      const station = stationById.get(stationId)!;
      const operationMode = link.operation_mode ?? 'person_only';
      const cycleNoById = new Map(stationCycles.map((cycle) => [String(cycle.cycle_id), Number(cycle.cycle_no)]));
      const planningSources = selectPlanningSourceElements(stationElements, stationCycles);
      const machineTimeBySampleId = machineTimeBySampleElementId(planningSources);
      for (const element of stationElements) {
        const detail = machineDetailFromElement({
          stationCode: String(link.station_code_snapshot || station.station_code),
          stationName: String(link.station_name_snapshot || station.name),
          cycleNo: cycleNoById.get(String(element.cycle_id)) ?? null,
          element,
        });
        if (detail) machineDetails.push(detail);
      }
      for (const element of planningSources) {
        const detail = machineActorDetailFromElement({
          stationCode: String(link.station_code_snapshot || station.station_code),
          stationName: String(link.station_name_snapshot || station.name),
          element,
        });
        if (detail) machineDetails.push(detail);
      }
      const actions: BolAction[] = [];
      const metricElements = stationElements.map((element) => ({
        ...element,
        std_time: standardTime(element),
      }));
      const segmented = aggregateStationSegments(
        stationCycles, metricElements, templateActions, stationSegments, operationMode,
      );
      if (segmented) {
        for (const element of segmented.actions) {
          actions.push({
            description: `${element.is_cycle_variation ? '【循环变体】' : ''}${String(element.desc ?? '')}`,
            timeBucket: resolveBucket(String(element.type ?? '')),
            standardTime: Number(element.std_time),
            machineTime: machineTimeForAction(element, machineTimeBySampleId),
            sequence: Number(element.seq),
          });
        }
      } else if (stationCycles.length) {
        const aggregation = aggregateCycleElements(metricElements, stationCycles, templateActions);
        for (const element of aggregation.actions) {
          actions.push({
            description: `${element.is_cycle_variation ? '【循环变体】' : ''}${String(element.desc ?? '')}`,
            timeBucket: resolveBucket(String(element.type ?? '')),
            standardTime: Number(element.std_time),
            machineTime: machineTimeForAction(element, machineTimeBySampleId),
            sequence: Number(element.seq),
          });
        }
      } else {
        for (const element of elementsWithPeriodicUnitTime(metricElements, stationCycles)) {
          actions.push({
            description: String(element.desc ?? ''),
            timeBucket: resolveBucket(String(element.type ?? '')),
            standardTime: standardTime(element),
            machineTime: machineTimeForAction(element, machineTimeBySampleId),
            sequence: Number(element.seq),
          });
        }
      }
      for (const element of planningSources) {
        if (element.actor_kind !== 'machine') continue;
        const machineTime = machineTimeForAction(element, machineTimeBySampleId);
        if (machineTime === undefined) continue;
        actions.push({
          description: String(element.desc ?? ''),
          timeBucket: 'machine',
          standardTime: machineTime,
          sequence: Number(element.seq),
        });
      }
      actions.sort((left, right) => Number(left.sequence) - Number(right.sequence));
      if (actions.length) actionsByStation.set(stationId, actions);
      if (operationMode === 'machine_only') {
        const machineCt = segmented?.standard_ct_average
          ?? computeCycleMetrics(stationCycles, metricElements, templateActions, operationMode).standard_ct_average;
        machineCtByStation.set(stationId, Number(machineCt));
      }
    }
    const populatedStationCount = actionsByStation.size;
    const actionCount = [...actionsByStation.values()].reduce((sum, actions) => sum + actions.length, 0);
    const wctRowsUsed = actionCount + Math.max(0, populatedStationCount - 1);
    if (wctRowsUsed > MAX_ACTIONS) {
      throw new BadRequestException(`当前导出需要 ${wctRowsUsed} 个 BOL 模板动作行，超过模板容量 ${MAX_ACTIONS}`);
    }

    const line = await this.ds.getRepository(Line).findOne({
      where: { tenant_id: user.tenantId, line_id: task.line_id },
    });
    const projectNumber = resolveTaskProjectNumber(task.project_no_snapshot, line?.product_project) ?? '';
    const cmcRows = projectNumber && !['待补充', '-'].includes(projectNumber)
      ? await this.ds.query(
        `SELECT TOP 1 program_number, program_description, customer, topline_status, irs_location
         FROM CMC.dbo.cbco_records
         WHERE program_number = @0
         ORDER BY year DESC, id DESC`,
        [projectNumber],
      ) as Array<{
        program_number: string | null;
        program_description: string | null;
        customer: string | null;
        topline_status: string | null;
        irs_location: string | null;
      }>
      : [];
    const cmcProject = cmcRows[0];
    const stations: BolStation[] = selectedLinks.map((link) => {
      const stationId = String(link.station_id);
      const station = stationById.get(stationId)!;
      return {
        code: String(link.station_code_snapshot || station.station_code),
        name: String(link.station_name_snapshot || station.name),
        actions: actionsByStation.get(stationId) ?? [],
        operationMode: link.operation_mode ?? 'person_only',
        machineCt: machineCtByStation.get(stationId) ?? null,
      };
    });
    const buffer = await buildBolWorkbook(findTemplatePath(), {
      programName: String(cmcProject?.program_description ?? ''),
      programType: String(cmcProject?.topline_status ?? ''),
      customer: String(cmcProject?.customer ?? ''),
      programId: String(cmcProject?.program_number ?? ''),
      status: String(cmcProject?.topline_status ?? ''),
      customerLocation: String(cmcProject?.irs_location ?? ''),
      stations,
      machineDetails,
    });
    return {
      buffer,
      taskNo: String(task.task_no),
      stationCount: stations.length,
      actionCount,
      projectInfoFound: !!cmcProject,
    };
  }
}
