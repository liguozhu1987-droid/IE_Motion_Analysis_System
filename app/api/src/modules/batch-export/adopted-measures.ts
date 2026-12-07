import { DataSource, In, IsNull } from 'typeorm';
import { AiSuggestion } from '../ai-suggest/entities/ai-suggestion.entity';
import { AiSuggestionBatch } from '../ai-suggest/entities/ai-suggestion-batch.entity';
import { AiWasteBatch } from '../ai-waste/entities/ai-waste-batch.entity';
import { AiWasteIssue } from '../ai-waste/entities/ai-waste-issue.entity';
import { TaskStation } from '../../entities/task-station.entity';
import type { TimeBucket } from './time-buckets';

export interface ExportAction {
  stationId: string;
  stationCode: string;
  stationName: string;
  seq: number;
  desc: string;
  durS: number;
  timeBucket: TimeBucket;
  vaClass: string;
  hand: string;
  type: string;
}

export interface AdoptedMeasureRecord {
  stationId: string;
  stationCode: string;
  stationName: string;
  measure: string;
  /** ECRSA 字母；自动化措施记为 A */
  ecrs: string;
  estSaveS: number;
  /** 命中的动作；为空表示该措施未能绑定到当前任务的锁定版本动作 */
  actions: ExportAction[];
}

export interface AdoptedMeasureCollection {
  records: AdoptedMeasureRecord[];
  unlinkedCount: number;
}

const splitRefs = (value: string | null | undefined): string[] =>
  String(value ?? '').split(',').map((part) => part.trim()).filter(Boolean);

const normalizeMeasure = (value: string | null | undefined): string =>
  String(value ?? '').replace(/\s+/g, ' ').trim();

const ACTION_CLASS_TO_ECRS: Record<string, string> = {
  取消: 'E',
  合并: 'C',
  压缩: 'S',
  重排: 'R',
  简化: 'S',
  自动化: 'A',
};

/** AI 建议 method 为 E|C|R|S；action_class=自动化 按公司模板记作 A */
export function ecrsaLetter(method: string | null | undefined, actionClass: string | null | undefined): string {
  if (String(actionClass ?? '') === '自动化') return 'A';
  const raw = String(method ?? '').trim();
  const upper = raw.toUpperCase();
  if (['E', 'C', 'R', 'S', 'A'].includes(upper)) return upper;
  return ACTION_CLASS_TO_ECRS[raw] ?? '';
}

/**
 * 收集任务锁定版本下已采纳的 AI 建议措施、已确认转入改善的浪费问题措施。
 * 未绑定当前任务的已采纳措施只计数，不写入输出；无法匹配动作的措施也保留，
 * 由调用方决定以说明行或其他形式呈现。
 */
export async function collectAdoptedMeasures(
  ds: DataSource,
  taskId: string,
  tenantId: string,
  links: TaskStation[],
  versionByStation: Map<string, number>,
  actionByElementId: Map<string, ExportAction>,
  actionBySeq: Map<string, ExportAction>,
): Promise<AdoptedMeasureCollection> {
  const records: AdoptedMeasureRecord[] = [];
  const linkByStation = new Map(links.map((link) => [String(link.station_id), link]));
  const stationIds = links.map((link) => String(link.station_id));

  const suggestions = await collectSuggestionMeasures(
    ds, taskId, tenantId, stationIds, versionByStation, linkByStation, actionByElementId,
  );
  records.push(...suggestions.records);

  const waste = await collectWasteMeasures(
    ds, taskId, tenantId, stationIds, versionByStation, linkByStation, actionBySeq,
  );
  records.push(...waste.records);

  return { records, unlinkedCount: suggestions.unlinkedCount + waste.unlinkedCount };
}

async function collectSuggestionMeasures(
  ds: DataSource,
  taskId: string,
  tenantId: string,
  stationIds: string[],
  versionByStation: Map<string, number>,
  linkByStation: Map<string, TaskStation>,
  actionByElementId: Map<string, ExportAction>,
): Promise<AdoptedMeasureCollection> {
  const batches = await ds.getRepository(AiSuggestionBatch).find({
    where: [
      { tenant_id: tenantId, task_id: taskId, element_source: 'manual', station_id: In(stationIds) },
      { tenant_id: tenantId, task_id: IsNull(), element_source: 'manual', station_id: In(stationIds) },
    ],
    order: { created_at: 'ASC' },
  });
  const scopedBatches = batches.filter((batch) =>
    Number(batch.version) === versionByStation.get(String(batch.station_id)));
  const batchById = new Map(scopedBatches.map((batch) => [String(batch.batch_id), batch]));
  const batchIds = [...batchById.keys()];
  if (!batchIds.length) return { records: [], unlinkedCount: 0 };

  const suggestions = await ds.getRepository(AiSuggestion).find({
    where: { tenant_id: tenantId, batch_id: In(batchIds) },
    order: { created_at: 'ASC' },
  });

  const records: AdoptedMeasureRecord[] = [];
  let unlinkedCount = 0;
  for (const suggestion of suggestions) {
    const batch = batchById.get(String(suggestion.batch_id));
    if (!batch || String(suggestion.station_id) !== String(batch.station_id) ||
      Number(suggestion.version) !== Number(batch.version)) continue;
    const belongsToTask = String(batch.task_id ?? '') === String(taskId);
    const measure = normalizeMeasure(suggestion.measure);
    if (suggestion.status !== '已采纳' || !measure) continue;
    if (!belongsToTask) {
      unlinkedCount += 1;
      continue;
    }
    const ecrs = ecrsaLetter(suggestion.method, suggestion.action_class);
    const refs = splitRefs(suggestion.element_ids);
    const matched = [...new Set(refs
      .map((id) => actionByElementId.get(id))
      .filter((action): action is ExportAction =>
        Boolean(action) && action.stationId === String(batch.station_id)))];
    const link = linkByStation.get(String(batch.station_id));
    records.push({
      stationId: String(batch.station_id),
      stationCode: String(link?.station_code_snapshot ?? matched[0]?.stationCode ?? ''),
      stationName: String(link?.station_name_snapshot ?? matched[0]?.stationName ?? ''),
      measure,
      ecrs,
      estSaveS: Number(suggestion.est_save_s) || 0,
      actions: matched,
    });
  }
  return { records, unlinkedCount };
}

async function collectWasteMeasures(
  ds: DataSource,
  taskId: string,
  tenantId: string,
  stationIds: string[],
  versionByStation: Map<string, number>,
  linkByStation: Map<string, TaskStation>,
  actionBySeq: Map<string, ExportAction>,
): Promise<AdoptedMeasureCollection> {
  const batchRepo = ds.getRepository(AiWasteBatch);
  const issueRepo = ds.getRepository(AiWasteIssue);
  const batches = await batchRepo.find({
    where: { tenant_id: tenantId, task_id: taskId, station_id: In(stationIds), element_source: 'manual' },
    order: { created_at: 'ASC' },
  });
  const scopedBatches = batches.filter((batch) =>
    Number(batch.version) === versionByStation.get(String(batch.station_id)));
  const batchById = new Map(scopedBatches.map((batch) => [String(batch.batch_id), batch]));
  const batchIds = [...batchById.keys()];
  const issues = batchIds.length ? await issueRepo.find({
    where: { tenant_id: tenantId, batch_id: In(batchIds) },
    order: { created_at: 'ASC' },
  }) : [];

  const records: AdoptedMeasureRecord[] = [];
  let unlinkedCount = 0;
  for (const issue of issues) {
    const batch = batchById.get(String(issue.batch_id));
    if (!batch || String(issue.station_id) !== String(batch.station_id) ||
      Number(issue.version) !== Number(batch.version)) continue;
    const measure = normalizeMeasure(issue.suggestion);
    if (issue.status !== '已确认' || !measure) continue;
    const seqs = splitRefs(issue.element_refs)
      .map(Number).filter((seq) => Number.isInteger(seq) && seq > 0);
    const matched = [...new Set(seqs
      .map((seq) => actionBySeq.get(`${issue.station_id}:${issue.version}:${seq}`))
      .filter(Boolean))] as ExportAction[];
    const link = linkByStation.get(String(batch.station_id));
    records.push({
      stationId: String(batch.station_id),
      stationCode: String(link?.station_code_snapshot ?? matched[0]?.stationCode ?? ''),
      stationName: String(link?.station_name_snapshot ?? matched[0]?.stationName ?? ''),
      measure,
      ecrs: ecrsaLetter(issue.ecrs, null),
      estSaveS: Number(issue.est_save_s) || 0,
      actions: matched,
    });
  }

  const versions = [...new Set(versionByStation.values())];
  if (stationIds.length && versions.length) {
    const [unlinkedIssues, unlinkedBatches] = await Promise.all([
      issueRepo.find({
        where: { tenant_id: tenantId, station_id: In(stationIds), version: In(versions), batch_id: IsNull() },
      }),
      batchRepo.find({
        where: { tenant_id: tenantId, task_id: IsNull(), station_id: In(stationIds), version: In(versions), element_source: 'manual' },
      }),
    ]);
    unlinkedCount += unlinkedIssues.filter((issue) =>
      Number(issue.version) === versionByStation.get(String(issue.station_id))
      && issue.status === '已确认' && !!normalizeMeasure(issue.suggestion)).length;

    const unlinkedBatchIds = unlinkedBatches
      .filter((batch) => Number(batch.version) === versionByStation.get(String(batch.station_id)))
      .map((batch) => String(batch.batch_id));
    if (unlinkedBatchIds.length) {
      const unlinkedBatchById = new Map(unlinkedBatches.map((batch) => [String(batch.batch_id), batch]));
      const unlinkedBatchIssues = await issueRepo.find({
        where: { tenant_id: tenantId, batch_id: In(unlinkedBatchIds) },
      });
      unlinkedCount += unlinkedBatchIssues.filter((issue) => {
        const batch = unlinkedBatchById.get(String(issue.batch_id));
        return !!batch
          && String(issue.station_id) === String(batch.station_id)
          && Number(issue.version) === Number(batch.version)
          && issue.status === '已确认'
          && !!normalizeMeasure(issue.suggestion);
      }).length;
    }
  }
  return { records, unlinkedCount };
}
