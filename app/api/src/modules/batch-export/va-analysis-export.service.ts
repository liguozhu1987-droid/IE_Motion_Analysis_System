import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { AuthUser } from '../../auth/auth-user.interface';
import { Element } from '../../entities/element.entity';
import { Line } from '../../entities/line.entity';
import { Station } from '../../entities/station.entity';
import { TaskStation } from '../../entities/task-station.entity';
import { CycleObservation } from '../../entities/cycle-observation.entity';
import { DecompositionSegment } from '../../entities/decomposition-segment.entity';
import { TasksService } from '../decomposition-tasks/tasks.service';
import { resolveTaskProjectNumber } from '../decomposition-tasks/task-project-number';
import { RulesService } from '../../core/rules/rules.service';
import {
  aggregateCycleElements,
  elementsWithPeriodicUnitTime,
  type CycleActionSampleStats,
} from '../elements/cycle-metrics';
import { aggregateStationSegments } from '../elements/segment-metrics';
import { loadCycleTemplateActions } from '../elements/cycle-template-actions';
import { makeBucketResolver } from './time-buckets';
import { collectAdoptedMeasures } from './adopted-measures';
import {
  buildVaTemplateWorkbook,
  type VaTemplateAction,
  type VaTemplateNote,
} from './va-template-workbook';
import {
  machineActorDetailFromElement,
  machineDetailFromElement,
  machineTimeBySampleElementId,
  machineTimeForAction,
  type MachineDetailRow,
} from './machine-details';
import { selectPlanningSourceElements } from '../line-balance-planning/planning-source-elements';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const MAX_STATIONS = 200;
const MAX_ELEMENTS = 9_996;
const TEMPLATE_NAME = '增值非增值分析表.xlsx';

export interface VaAnalysisExportResult {
  buffer: Buffer;
  taskNo: string;
  stationCount: number;
  actionCount: number;
  measureCount: number;
  unlinkedMeasureCount: number;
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
  if (!found) throw new NotFoundException('找不到公司增值/非增值分析表模板，请确认 standard_format 模板已随程序部署');
  return found;
}

@Injectable()
export class VaAnalysisExportService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly tasks: TasksService,
    private readonly rules: RulesService,
  ) {}

  async export(taskId: string, stationFilter: string | undefined, user: AuthUser): Promise<VaAnalysisExportResult> {
    if (!taskId?.trim()) throw new BadRequestException('导出增值/非增值分析表必须指定当前任务');
    const task = await this.tasks.assertTaskReadable(taskId, user);
    const linkRepo = this.ds.getRepository(TaskStation);
    const links = await linkRepo.find({
      where: { tenant_id: user.tenantId, task_id: task.task_id },
      order: { seq_no: 'ASC' },
    });
    const includeWithdrawn = ['closed', 'archived'].includes(task.status);
    const eligibleLinks = links.filter((link) =>
      link.membership_status !== 'withdrawn' || includeWithdrawn);
    if (eligibleLinks.length === 0) throw new BadRequestException(`任务 ${task.task_no} 没有关联可导出的工位`);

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
    if (stationById.size !== selectedLinks.length) throw new NotFoundException('当前任务中有工位主数据缺失，无法生成公司模板');
    const versionByStation = new Map(selectedLinks.map((link) => [String(link.station_id), Number(link.bol_version)]));
    const resolveBucket = makeBucketResolver(this.rules.getActive('motion_standard').json);

    const elements = await this.ds.getRepository(Element).find({
      where: { tenant_id: user.tenantId, task_id: task.task_id, station_id: In(stationIds) },
      order: { seq: 'ASC' },
    });
    const stationOrder = new Map(selectedLinks.map((link, index) => [String(link.station_id), index]));
    const manualElements = elements.filter((element) =>
      element.source === 'manual' &&
      Number(element.bol_version) === versionByStation.get(String(element.station_id)))
      .sort((a, b) =>
        (stationOrder.get(String(a.station_id)) ?? Number.MAX_SAFE_INTEGER)
          - (stationOrder.get(String(b.station_id)) ?? Number.MAX_SAFE_INTEGER)
        || Number(a.seq) - Number(b.seq));
    if (manualElements.length > MAX_ELEMENTS) throw new BadRequestException(`当前导出包含 ${manualElements.length} 个动作，超过上限 ${MAX_ELEMENTS}`);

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

    const actionByElementId = new Map<string, VaTemplateAction & { stationId: string }>();
    const actionBySeq = new Map<string, VaTemplateAction & { stationId: string }>();
    const actionBySampleId = new Map<string, VaTemplateAction & { stationId: string }>();
    const actions: (VaTemplateAction & { stationId: string })[] = [];
    const machineDetails: MachineDetailRow[] = [];
    for (const link of selectedLinks) {
      const stationId = String(link.station_id);
      const station = stationById.get(stationId)!;
      const stationElements = manualElements.filter((element) => String(element.station_id) === stationId);
      const stationCycles = cyclesByStation.get(stationId) ?? [];
      const stationSegments = segmentsByStation.get(stationId) ?? [];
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
      const segmented = aggregateStationSegments(
        stationCycles, stationElements, templateActions, stationSegments, link.operation_mode ?? 'person_only',
      );
      const analyzedElements: (Element & Partial<CycleActionSampleStats & { analysis_dur_s: number }>)[] = stationCycles.length
        ? segmented?.actions ?? aggregateCycleElements(stationElements, stationCycles, templateActions).actions
        : segmented?.actions
          ?? elementsWithPeriodicUnitTime(stationElements, stationCycles);
      for (const element of analyzedElements) {
        const timeBucket = resolveBucket(element.type);
        const action: VaTemplateAction & { stationId: string } = {
          stationId,
          stationCode: String(link.station_code_snapshot || station.station_code),
          stationName: String(link.station_name_snapshot || station.name),
          seq: Number(element.seq),
          desc: `${element.is_cycle_variation ? '【循环变体】' : ''}${String(element.desc ?? '')}`,
          durS: element.counts_toward_standard_ct === false ? 0 : Number(element.analysis_dur_s ?? element.dur_s) || 0,
          timeBucket,
          machineDurationS: timeBucket === 'machine' ? undefined : machineTimeForAction(element, machineTimeBySampleId),
          vaClass: String(element.va_class ?? ''),
          hand: String(element.hand ?? ''),
          type: String(element.type ?? ''),
          measures: [],
        };
        actions.push(action);
        actionByElementId.set(String(element.element_id), action);
        for (const sampleId of element.sample_element_ids ?? [String(element.element_id)]) {
          actionBySampleId.set(String(sampleId), action);
        }
        actionBySeq.set(`${stationId}:${Number(element.bol_version)}:${action.seq}`, action);
      }
      for (const element of planningSources) {
        if (element.actor_kind !== 'machine') continue;
        const machineDuration = machineTimeForAction(element, machineTimeBySampleId);
        if (machineDuration === undefined) continue;
        const action: VaTemplateAction & { stationId: string } = {
          stationId,
          stationCode: String(link.station_code_snapshot || station.station_code),
          stationName: String(link.station_name_snapshot || station.name),
          seq: Number(element.seq),
          desc: String(element.desc ?? ''),
          durS: machineDuration,
          timeBucket: 'machine',
          vaClass: '',
          hand: '',
          type: String(element.type ?? '机器自动'),
          measures: [],
        };
        actions.push(action);
        actionByElementId.set(String(element.element_id), action);
        for (const sampleId of element.sample_element_ids ?? [String(element.element_id)]) {
          actionBySampleId.set(String(sampleId), action);
        }
      }
    }
    for (const [sampleId, action] of actionBySampleId) actionByElementId.set(sampleId, action);

    const notes: VaTemplateNote[] = [];
    const collected = await collectAdoptedMeasures(
      this.ds, task.task_id, user.tenantId, selectedLinks, versionByStation, actionByElementId, actionBySeq,
    );
    for (const record of collected.records) {
      const text = `已采纳措施：${record.measure}`;
      if (record.actions.length) {
        for (const action of new Set(record.actions)) {
          const target = action as VaTemplateAction;
          if (!target.measures.includes(text)) target.measures.push(text);
        }
      } else {
        notes.push({
          stationCode: record.stationCode,
          stationName: record.stationName,
          desc: '已采纳措施（未匹配动作）',
          text,
        });
      }
    }
    actions.sort((left, right) =>
      (stationOrder.get(left.stationId) ?? Number.MAX_SAFE_INTEGER)
        - (stationOrder.get(right.stationId) ?? Number.MAX_SAFE_INTEGER)
      || left.seq - right.seq);

    const line = await this.ds.getRepository(Line).findOne({
      where: { tenant_id: user.tenantId, line_id: task.line_id },
    });
    const program = resolveTaskProjectNumber(task.project_no_snapshot, line?.product_project) ?? task.name;
    const workbook = await buildVaTemplateWorkbook(findTemplatePath(), {
      program,
      lineName: String(line?.name || task.line_id),
      preparedBy: String(user.displayName || user.username),
      exportedAt: new Date(),
      actions,
      notes,
      machineDetails,
    });
    return {
      buffer: workbook,
      taskNo: String(task.task_no),
      stationCount: selectedLinks.length,
      actionCount: actions.length,
      measureCount: collected.records.length,
      unlinkedMeasureCount: collected.unlinkedCount,
    };
  }
}
