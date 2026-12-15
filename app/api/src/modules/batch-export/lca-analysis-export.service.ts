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
import { RulesService } from '../../core/rules/rules.service';
import { TasksService } from '../decomposition-tasks/tasks.service';
import { resolveTaskProjectNumber } from '../decomposition-tasks/task-project-number';
import {
  aggregateCycleElements,
  elementsWithPeriodicUnitTime,
  type CycleActionSampleStats,
} from '../elements/cycle-metrics';
import { aggregateStationSegments } from '../elements/segment-metrics';
import { loadCycleTemplateActions } from '../elements/cycle-template-actions';
import { collectAdoptedMeasures, type AdoptedMeasureRecord, type ExportAction } from './adopted-measures';
import { buildLcaWorkbook, type LcaAction, type LcaNote, type LcaStationModel } from './lca-template-workbook';
import { makeBucketResolver } from './time-buckets';

const MAX_STATIONS = 200;
const MAX_ELEMENTS = 9_996;
const TEMPLATE_NAME = '动作分析表(LCA).xlsx';

export interface LcaAnalysisExportResult {
  buffer: Buffer;
  taskNo: string;
  stationCount: number;
  actionCount: number;
  measureCount: number;
  unlinkedMeasureCount: number;
  sheetCount: number;
}

interface WorkingAction extends ExportAction {
  measures: string[];
  ecrsLetters: string[];
  savingS: number;
  eliminated: boolean;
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
  if (!found) throw new NotFoundException('找不到公司动作分析表(LCA)模板，请确认 standard_format 模板已随程序部署');
  return found;
}

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function allocateSavings(actions: ExportAction[], estSaveS: number): Map<ExportAction, number> {
  const shares = new Map<ExportAction, number>();
  const total = actions.reduce((sum, action) => sum + Math.max(0, Number(action.durS) || 0), 0);
  for (const action of actions) {
    if (total > 0) {
      shares.set(action, estSaveS * Math.max(0, Number(action.durS) || 0) / total);
    } else {
      shares.set(action, estSaveS / actions.length);
    }
  }
  return shares;
}

function attachMeasure(target: WorkingAction, record: AdoptedMeasureRecord, share: number) {
  if (record.ecrs && !target.ecrsLetters.includes(record.ecrs)) {
    target.ecrsLetters.push(record.ecrs);
  }
  if (record.ecrs === 'E') target.eliminated = true;
  // 同一动作上重复的措施文本不重复扣减预计节省，避免同一改善被双计
  if (target.measures.includes(record.measure)) return;
  target.measures.push(record.measure);
  target.savingS += Math.max(0, share);
}

@Injectable()
export class LcaAnalysisExportService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly tasks: TasksService,
    private readonly rules: RulesService,
  ) {}

  async export(taskId: string, stationFilter: string | undefined, user: AuthUser): Promise<LcaAnalysisExportResult> {
    if (!taskId?.trim()) throw new BadRequestException('导出动作分析表必须指定当前任务');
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
    if (stationById.size !== selectedLinks.length) throw new NotFoundException('当前任务中有工位主数据缺失，无法生成动作分析表');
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

    const actionByElementId = new Map<string, WorkingAction>();
    const actionBySeq = new Map<string, WorkingAction>();
    const actionBySampleId = new Map<string, WorkingAction>();
    const actions: WorkingAction[] = [];
    for (const link of selectedLinks) {
      const stationId = String(link.station_id);
      const station = stationById.get(stationId)!;
      const stationElements = manualElements.filter((element) => String(element.station_id) === stationId);
      const stationCycles = cyclesByStation.get(stationId) ?? [];
      const stationSegments = segmentsByStation.get(stationId) ?? [];
      const segmented = aggregateStationSegments(
        stationCycles, stationElements, templateActions, stationSegments, link.operation_mode ?? 'person_only',
      );
      const analyzedElements: (Element & Partial<CycleActionSampleStats & { analysis_dur_s: number }>)[] = stationCycles.length
        ? segmented?.actions ?? aggregateCycleElements(stationElements, stationCycles, templateActions).actions
        : segmented?.actions
          ?? elementsWithPeriodicUnitTime(stationElements, stationCycles);
      for (const element of analyzedElements) {
        const action: WorkingAction = {
          stationId,
          stationCode: String(link.station_code_snapshot || station.station_code),
          stationName: String(link.station_name_snapshot || station.name),
          seq: Number(element.seq),
          desc: `${element.is_cycle_variation ? '【循环变体】' : ''}${String(element.desc ?? '')}`,
          durS: element.counts_toward_standard_ct === false ? 0 : Number(element.analysis_dur_s ?? element.dur_s) || 0,
          timeBucket: resolveBucket(element.type),
          vaClass: String(element.va_class ?? ''),
          hand: String(element.hand ?? ''),
          type: String(element.type ?? ''),
          measures: [],
          ecrsLetters: [],
          savingS: 0,
          eliminated: false,
        };
        actions.push(action);
        actionByElementId.set(String(element.element_id), action);
        for (const sampleId of element.sample_element_ids ?? [String(element.element_id)]) {
          actionBySampleId.set(String(sampleId), action);
        }
        actionBySeq.set(`${stationId}:${Number(element.bol_version)}:${action.seq}`, action);
      }
    }
    for (const [sampleId, action] of actionBySampleId) actionByElementId.set(sampleId, action);

    const collected = await collectAdoptedMeasures(
      this.ds, task.task_id, user.tenantId, selectedLinks, versionByStation, actionByElementId, actionBySeq,
    );
    const notesByStation = new Map<string, LcaNote[]>();
    for (const record of collected.records) {
      if (record.actions.length) {
        const shares = allocateSavings(record.actions, record.estSaveS);
        for (const action of record.actions) {
          attachMeasure(action as WorkingAction, record, shares.get(action) ?? 0);
        }
      } else {
        const notes = notesByStation.get(record.stationId) ?? [];
        notes.push({ measures: record.measure, ecrs: record.ecrs });
        notesByStation.set(record.stationId, notes);
      }
    }

    const line = await this.ds.getRepository(Line).findOne({
      where: { tenant_id: user.tenantId, line_id: task.line_id },
    });
    const program = resolveTaskProjectNumber(task.project_no_snapshot, line?.product_project) ?? task.name;
    const preparedBy = String(user.displayName || user.username);
    const exportedAt = new Date();
    const lineName = String(line?.name || task.line_id);

    const stations: LcaStationModel[] = selectedLinks.map((link) => {
      const stationId = String(link.station_id);
      const station = stationById.get(stationId)!;
      const stationActions = actions.filter((action) => action.stationId === stationId);
      const lcaActions: LcaAction[] = stationActions.map((action) => ({
        seq: action.seq,
        desc: action.desc,
        durS: action.durS,
        timeBucket: action.timeBucket,
        hand: action.hand,
        type: action.type,
        measures: action.measures,
        ecrs: action.ecrsLetters.join(''),
        eliminated: action.eliminated,
        afterDurS: round2(Math.max(0, action.durS - action.savingS)),
      }));
      return {
        sheetName: [link.station_code_snapshot || station.station_code, link.station_name_snapshot || station.name]
          .filter(Boolean).join(' '),
        stationCode: String(link.station_code_snapshot || station.station_code),
        stationName: String(link.station_name_snapshot || station.name),
        program,
        lineName,
        preparedBy,
        exportedAt,
        actions: lcaActions,
        notes: notesByStation.get(stationId) ?? [],
      };
    });

    const workbook = await buildLcaWorkbook(findTemplatePath(), { stations });
    return {
      buffer: workbook,
      taskNo: String(task.task_no),
      stationCount: stations.length,
      actionCount: actions.length,
      measureCount: collected.records.length,
      unlinkedMeasureCount: collected.unlinkedCount,
      sheetCount: stations.length,
    };
  }
}
