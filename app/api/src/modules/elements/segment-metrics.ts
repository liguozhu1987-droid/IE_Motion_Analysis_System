import { round2 } from '../../core/shared/util';
import {
  aggregateCycleElements,
  computeCycleMetrics,
  type CycleActionSampleStats,
  type CycleActionAggregation,
  type CycleElementTime,
  type CycleMetrics,
  type CycleSample,
  type CycleTemplateAction,
  type StationOperationMode,
} from './cycle-metrics';

export interface WorkSegmentMetricsInput<T extends CycleElementTime = CycleElementTime> {
  segment_id: string;
  segment_no: number;
  segment_name: string;
  segment_kind: 'per_piece' | 'per_batch';
  include_in_ct: boolean;
  cycles: CycleSample[];
  elements: T[];
  template_actions?: CycleTemplateAction[];
  operation_mode?: StationOperationMode;
}

export type WorkSegmentAction<T extends CycleElementTime = CycleElementTime> = Omit<T, keyof CycleActionSampleStats>
  & CycleActionSampleStats
  & {
  segment_id: string;
  segment_no: number;
  segment_name: string;
  segment_kind: 'per_piece' | 'per_batch';
  segment_seq: number;
  counts_toward_station_ct: boolean;
};

export interface WorkSegmentSummary<T extends CycleElementTime = CycleElementTime> extends WorkSegmentMetricsInput<T> {
  metrics: CycleMetrics;
  actions: WorkSegmentAction<T>[];
  action_aggregation: CycleActionAggregation<T>;
}

export interface WorkSegmentAggregation<T extends CycleElementTime = CycleElementTime> {
  segments: WorkSegmentSummary<T>[];
  actions: WorkSegmentAction<T>[];
  standard_ct_average: number;
  composite_sample_count: null;
  cv: null;
}

export function aggregateWorkSegments<T extends CycleElementTime>(
  segments: WorkSegmentMetricsInput<T>[],
): WorkSegmentAggregation<T> {
  const ordered = [...segments].sort((a, b) => a.segment_no - b.segment_no);
  const ids = new Set<string>();
  const numbers = new Set<number>();
  for (const segment of ordered) {
    if (!segment.segment_id || ids.has(segment.segment_id)) {
      throw new Error('Work segment IDs must be non-empty and unique');
    }
    if (!Number.isInteger(segment.segment_no) || segment.segment_no < 1 || numbers.has(segment.segment_no)) {
      throw new Error('Work segment numbers must be unique positive integers');
    }
    ids.add(segment.segment_id);
    numbers.add(segment.segment_no);
  }

  const summaries = ordered.map((segment): WorkSegmentSummary<T> => {
    const metrics = computeCycleMetrics(
      segment.cycles,
      segment.elements,
      segment.template_actions ?? [],
      segment.operation_mode,
    );
    const actionAggregation = aggregateCycleElements(
      segment.elements,
      segment.cycles,
      segment.template_actions ?? [],
    );
    const actions = actionAggregation.actions.map((action) => ({
      ...action,
      segment_id: segment.segment_id,
      segment_no: segment.segment_no,
      segment_name: segment.segment_name,
      segment_kind: segment.segment_kind,
      segment_seq: Number(action.seq),
      counts_toward_standard_ct: segment.include_in_ct && action.counts_toward_standard_ct,
      counts_toward_station_ct: segment.include_in_ct && action.counts_toward_standard_ct,
    }));
    return { ...segment, metrics, actions, action_aggregation: actionAggregation };
  });

  return {
    segments: summaries,
    actions: summaries.flatMap((segment) => segment.actions),
    standard_ct_average: round2(summaries.reduce((sum, segment) =>
      sum + (segment.include_in_ct ? Number(segment.metrics.standard_ct_average ?? 0) : 0), 0)),
    composite_sample_count: null,
    cv: null,
  };
}

export interface WorkSegmentMetadata {
  segment_id: string;
  segment_no: number;
  segment_name: string;
  segment_kind: 'per_piece' | 'per_batch';
  include_in_ct: boolean | number;
}

export interface StationSegmentAggregation<T extends CycleElementTime = CycleElementTime> extends WorkSegmentAggregation<T> {
  variations: CycleActionAggregation<T>['variations'];
  unobserved_template_actions: CycleActionAggregation<T>['unobserved_template_actions'];
  template_coverage: null;
  template_coverage_by_segment: {
    segment_id: string;
    segment_no: number;
    segment_name: string;
    coverage: CycleActionAggregation<T>['template_coverage'];
  }[];
  outlier_element_ids: string[];
  statistical_outlier_element_ids: string[];
}

export function aggregateStationSegments<T extends CycleElementTime>(
  cycles: CycleSample[],
  elements: T[],
  templateActions: CycleTemplateAction[],
  segmentMetadata: WorkSegmentMetadata[],
  operationMode: StationOperationMode = 'person_only',
): StationSegmentAggregation<T> | null {
  const groupedIds = new Set([
    ...cycles.map((cycle) => cycle.segment_id).filter((id): id is string => Boolean(id)),
    ...elements.map((element) => (element as CycleElementTime & { segment_id?: string | null }).segment_id)
      .filter((id): id is string => Boolean(id)),
  ]);
  if (segmentMetadata.length === 0 && groupedIds.size === 0) return null;

  const metadataById = new Map(segmentMetadata.map((segment) => [segment.segment_id, segment]));
  for (const id of groupedIds) {
    if (!metadataById.has(id)) throw new Error(`Missing active metadata for work segment ${id}`);
  }
  const segments: WorkSegmentMetricsInput<T>[] = segmentMetadata.map((segment) => ({
    ...segment,
    include_in_ct: segment.include_in_ct === true || Number(segment.include_in_ct) === 1,
    cycles: cycles.filter((cycle) => cycle.segment_id === segment.segment_id),
    elements: elements.filter((element) =>
      (element as CycleElementTime & { segment_id?: string | null }).segment_id === segment.segment_id),
    template_actions: templateActions.filter((action) => cycles.some((cycle) =>
      cycle.segment_id === segment.segment_id && cycle.cycle_template_id === action.cycle_template_id)),
    operation_mode: operationMode,
  }));
  const hasLegacyRows = cycles.some((cycle) => !cycle.segment_id)
    || elements.some((element) => !(element as CycleElementTime & { segment_id?: string | null }).segment_id);
  if (hasLegacyRows) {
    const segmentNo = segments.reduce((max, segment) => Math.max(max, segment.segment_no), 0) + 1;
    const legacyCycles = cycles.filter((cycle) => !cycle.segment_id);
    segments.push({
      segment_id: '__legacy_unsegmented__',
      segment_no: segmentNo,
      segment_name: '未分段历史内容',
      segment_kind: 'per_piece',
      include_in_ct: true,
      cycles: legacyCycles,
      elements: elements.filter((element) =>
        !(element as CycleElementTime & { segment_id?: string | null }).segment_id),
      template_actions: templateActions.filter((action) => legacyCycles.some((cycle) =>
        cycle.cycle_template_id === action.cycle_template_id)),
      operation_mode: operationMode,
    });
  }
  const result = aggregateWorkSegments(segments);
  let stationSequence = 0;
  const summaries = result.segments.map((segment) => {
    const localToStation = new Map<number, number>();
    const actions = [...segment.actions]
      .sort((a, b) => Number(a.segment_seq) - Number(b.segment_seq)
        || Number(a.start_ms ?? 0) - Number(b.start_ms ?? 0)
        || String(a.element_id ?? '').localeCompare(String(b.element_id ?? '')))
      .map((action) => {
        const segmentSeq = Number(action.segment_seq);
        const seq = ++stationSequence;
        if (!localToStation.has(segmentSeq)) localToStation.set(segmentSeq, seq);
        return { ...action, seq, segment_seq: segmentSeq };
      });
    const stationSequenceFor = (localSeq: number | undefined) =>
      localSeq === undefined ? undefined : localToStation.get(Number(localSeq)) ?? localSeq;
    const actionAggregation = {
      ...segment.action_aggregation,
      actions: segment.action_aggregation.actions.map((action) => ({
        ...action,
        seq: stationSequenceFor(Number(action.seq)) ?? Number(action.seq),
        segment_seq: Number(action.seq),
      })),
      variations: segment.action_aggregation.variations.map((variation) => ({
        ...variation,
        representative_seq: stationSequenceFor(variation.representative_seq),
        analysis_seq: stationSequenceFor(variation.analysis_seq),
      })),
    };
    return { ...segment, actions, action_aggregation: actionAggregation };
  });
  return {
    ...result,
    segments: summaries,
    actions: summaries.flatMap((segment) => segment.actions),
    variations: summaries.flatMap((segment) => segment.action_aggregation.variations.map((variation) => ({
      ...variation,
      segment_id: segment.segment_id,
      segment_no: segment.segment_no,
      segment_name: segment.segment_name,
    }))),
    unobserved_template_actions: summaries.flatMap((segment) =>
      segment.action_aggregation.unobserved_template_actions.map((action) => ({
        ...action,
        segment_id: segment.segment_id,
        segment_no: segment.segment_no,
        segment_name: segment.segment_name,
      }))),
    template_coverage_by_segment: summaries.map((segment) => ({
      segment_id: segment.segment_id,
      segment_no: segment.segment_no,
      segment_name: segment.segment_name,
      coverage: segment.action_aggregation.template_coverage,
    })),
    template_coverage: null,
    outlier_element_ids: [...new Set(summaries.flatMap((segment) =>
      segment.action_aggregation.outlier_element_ids))],
    statistical_outlier_element_ids: [...new Set(summaries.flatMap((segment) =>
      segment.action_aggregation.statistical_outlier_element_ids))],
  };
}
