import { round2, normalizeDesc } from '../../core/shared/util';

export interface CycleSample {
  cycle_id: string;
  cycle_no?: number;
  segment_id?: string | null;
  start_ms: number;
  end_ms: number;
  status?: string;
  include_in_stats: number | boolean;
  good_qty?: number;
  cycle_template_id?: string | null;
}

export interface CycleTemplateAction {
  cycle_template_id: string;
  template_element_id: string;
  cycle_action_key?: string | null;
  step_no: number;
  offset_ms?: number;
  dur_s?: number;
  hand?: string;
  type?: string;
  desc?: string;
  va_class?: string;
  rating?: number;
  allowance?: number;
}

export interface CycleElementTime {
  actor_kind?: 'person' | 'machine';
  segment_id?: string | null;
  cycle_id?: string | null;
  activity_kind?: 'cycle' | 'periodic' | string;
  frequency_qty?: number;
  frequency_unit?: 'piece' | 'cycle' | string;
  cycle_action_key?: string | null;
  template_element_id?: string | null;
  element_id?: string;
  seq?: number;
  start_ms?: number;
  dur_s?: number;
  std_time: number;
  outlier_flag?: number;
  hand?: string;
  type?: string;
  desc?: string;
  va_class?: string;
  source?: string;
  is_cycle_variation?: boolean;
  rating?: number;
  allowance?: number;
  observed_dur_s?: number;
  analysis_dur_s?: number;
}

export interface CycleActionSampleStats {
  is_cycle_variation: boolean;
  counts_toward_standard_ct: boolean;
  analysis_dur_s: number;
  sample_dur_s: number;
  sample_std_time: number;
  sample_element_ids: string[];
  sample_cycle_count: number;
  effective_sample_count: number;
  sample_good_qty: number;
  outlier_cycle_numbers: number[];
  statistical_outlier_cycle_numbers: number[];
  outlier_element_ids: string[];
  coverage_cycle_count: number;
  eligible_cycle_count: number;
  coverage_pct: number;
  missing_cycle_numbers: number[];
}

export interface UnobservedCycleTemplateAction extends CycleTemplateAction, CycleActionSampleStats {
  seq: number;
  start_ms: number;
  dur_s: number;
  std_time: number;
  segment_id?: string;
  segment_no?: number;
  segment_name?: string;
}

export interface CycleMetrics {
  sample_count: number;
  total_good_qty: number;
  average_batch_ct: number | null;
  observed_ct_average: number | null;
  standard_ct_average: number | null;
  sample_stdev: number | null;
  cv: number | null;
  excluded_outlier_element_count: number;
  statistical_outlier_element_count: number;
  excluded_outlier_duration_s: number;
}

export type StationOperationMode = 'person_only' | 'human_machine' | 'machine_only';

export interface CycleTemplateCoverageAction {
  template_element_id: string;
  step_no: number;
  desc: string;
  type: string;
  effective_sample_count: number;
  coverage_cycle_count: number;
  eligible_cycle_count: number;
  coverage_pct: number;
  missing_cycle_numbers: number[];
  outlier_cycle_numbers: number[];
  statistical_outlier_cycle_numbers: number[];
}

export interface CycleTemplateCoverage {
  template_id: string;
  action_count: number;
  observed_action_samples: number;
  expected_action_samples: number;
  coverage_pct: number;
  actions: CycleTemplateCoverageAction[];
}

export interface CycleSamplePolicy {
  min_cycles: number;
  cv_threshold: number;
  high_cv_min_cycles: number;
}

export interface CycleActionVariation {
  segment_id?: string;
  segment_no?: number;
  segment_name?: string;
  cycle_id: string;
  cycle_no: number;
  source?: string;
  kind: 'missing' | 'additional' | 'changed';
  representative_seq?: number;
  sample_seq?: number;
  analysis_seq?: number;
  representative_desc?: string;
  sample_desc?: string;
}

export interface CycleActionAggregation<T extends CycleElementTime> {
  representative_cycle: CycleSample | null;
  actions: (T & CycleActionSampleStats)[];
  unobserved_template_actions: UnobservedCycleTemplateAction[];
  variations: CycleActionVariation[];
  total_good_qty: number;
  outlier_element_ids: string[];
  statistical_outlier_element_ids: string[];
  template_coverage: CycleTemplateCoverage | null;
}

interface CycleActionEntry<T extends CycleElementTime> {
  cycle: CycleSample;
  element: T;
  signature: string;
  explicitKey: string | null;
  key: string;
  statisticalOutlier?: boolean;
}

function isIncluded(cycle: CycleSample): boolean {
  return cycle.include_in_stats === true || Number(cycle.include_in_stats) === 1;
}

export function periodicStandardDivisor(element: CycleElementTime, cycles: CycleSample[]): number {
  const frequency = Number(element.frequency_qty);
  if (!Number.isFinite(frequency) || frequency <= 0) return 0;
  if (element.frequency_unit !== 'cycle') return frequency;
  const samples = cycles.filter((cycle) => isIncluded(cycle)
    && isStandardCycle(cycle)
    && goodQuantity(cycle) > 0);
  if (samples.length === 0) return 0;
  const averageGoodQty = samples.reduce((sum, cycle) => sum + goodQuantity(cycle), 0) / samples.length;
  return frequency * averageGoodQty;
}

export function periodicUnitStandardTime(element: CycleElementTime, cycles: CycleSample[]): number {
  return element.activity_kind === 'periodic'
    ? periodicStandardTimeFromObserved(element, cycles)
    : Number(element.std_time) || 0;
}

export function periodicStandardTimeFromObserved(element: CycleElementTime, cycles: CycleSample[]): number {
  const divisor = periodicStandardDivisor(element, cycles);
  return divisor > 0 ? round2(Number(element.std_time) / divisor) : 0;
}

export function normalizePeriodicElements<T extends CycleElementTime>(
  elements: T[],
  cycles: CycleSample[],
): (T & CycleActionSampleStats)[] {
  return elements
    .filter((element) => element.activity_kind === 'periodic')
    .map((element) => {
      const divisor = periodicStandardDivisor(element, cycles);
      const perPieceStd = divisor > 0 ? round2(Number(element.std_time) / divisor) : 0;
      const perPieceDuration = divisor > 0 ? round2(Number(element.dur_s ?? 0) / divisor) : 0;
      const observedStd = Number(element.dur_s ?? 0)
        * Number(element.rating ?? 1)
        * (1 + Number(element.allowance ?? 0.15));
      return {
        ...element,
        observed_dur_s: Number(element.dur_s ?? 0),
        std_time: perPieceStd,
        analysis_dur_s: perPieceDuration,
        is_cycle_variation: false,
        counts_toward_standard_ct: Number(element.outlier_flag) !== 1,
        sample_dur_s: Number(element.dur_s ?? 0),
        sample_std_time: round2(observedStd),
        sample_element_ids: [String(element.element_id ?? '')].filter(Boolean),
        sample_cycle_count: 0,
        effective_sample_count: 1,
        sample_good_qty: 0,
        outlier_cycle_numbers: [],
        statistical_outlier_cycle_numbers: [],
        outlier_element_ids: [],
        coverage_cycle_count: 0,
        eligible_cycle_count: 0,
        coverage_pct: 0,
        missing_cycle_numbers: [],
      };
    });
}

export function elementsWithPeriodicUnitTime<T extends CycleElementTime>(
  elements: T[],
  cycles: CycleSample[],
): (T & Partial<CycleActionSampleStats & { analysis_dur_s: number }>)[] {
  return [
    ...elements.filter((element) => element.activity_kind !== 'periodic').map((element) => ({
      ...element,
      is_cycle_variation: false,
      counts_toward_standard_ct: true,
      sample_element_ids: [String(element.element_id ?? '')].filter(Boolean),
    })),
    ...normalizePeriodicElements(elements, cycles),
  ];
}

function cycleStatus(cycle: CycleSample): string {
  return String(cycle.status ?? 'normal').toLocaleLowerCase();
}

function isStandardCycle(cycle: CycleSample): boolean {
  return cycleStatus(cycle) === 'normal' || cycleStatus(cycle) === 'variant';
}

function goodQuantity(cycle: CycleSample): number {
  const quantity = Number(cycle.good_qty ?? 1);
  return Number.isInteger(quantity) && quantity > 0 ? quantity : 0;
}

// NIST guidance treats |modified Z| > 3.5 as a potential outlier; keep raw observations and exclude only from aggregates.
const MIN_OUTLIER_SAMPLES = 5;
const MODIFIED_Z_SCORE_LIMIT = 3.5;
const TUKEY_IQR_MULTIPLIER = 1.5;

function median(sortedValues: number[]): number {
  const middle = Math.floor(sortedValues.length / 2);
  return sortedValues.length % 2 === 0
    ? (sortedValues[middle - 1] + sortedValues[middle]) / 2
    : sortedValues[middle];
}

function quantile(sortedValues: number[], probability: number): number {
  const position = (sortedValues.length - 1) * probability;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sortedValues[lower] + (sortedValues[upper] - sortedValues[lower]) * (position - lower);
}

function isStatisticalOutlier(values: number[], candidate: number): boolean {
  if (values.length < MIN_OUTLIER_SAMPLES) return false;
  const sorted = [...values].sort((a, b) => a - b);
  const center = median(sorted);
  const deviations = sorted.map((value) => Math.abs(value - center)).sort((a, b) => a - b);
  const mad = median(deviations);
  if (mad > 0) {
    const modifiedZScore = 0.6745 * (candidate - center) / mad;
    return Math.abs(modifiedZScore) > MODIFIED_Z_SCORE_LIMIT;
  }
  const iqr = quantile(sorted, 0.75) - quantile(sorted, 0.25);
  return candidate < quantile(sorted, 0.25) - TUKEY_IQR_MULTIPLIER * iqr
    || candidate > quantile(sorted, 0.75) + TUKEY_IQR_MULTIPLIER * iqr;
}

function detectStatisticalOutliers<T extends CycleElementTime>(
  entries: CycleActionEntry<T>[],
): Set<CycleActionEntry<T>> {
  const byKey = new Map<string, CycleActionEntry<T>[]>();
  for (const entry of entries) {
    if (Number(entry.element.outlier_flag) === 1) continue;
    const values = byKey.get(entry.key) ?? [];
    values.push(entry);
    byKey.set(entry.key, values);
  }
  const outliers = new Set<CycleActionEntry<T>>();
  for (const samples of byKey.values()) {
    const values = samples
      .map((entry) => Number(entry.element.dur_s) / goodQuantity(entry.cycle))
      .filter((value) => Number.isFinite(value) && value > 0);
    if (values.length < MIN_OUTLIER_SAMPLES) continue;
    for (const entry of samples) {
      const perPieceTime = Number(entry.element.dur_s) / goodQuantity(entry.cycle);
      if (Number.isFinite(perPieceTime) && perPieceTime > 0 && isStatisticalOutlier(values, perPieceTime)) {
        entry.statisticalOutlier = true;
        outliers.add(entry);
      }
    }
  }
  return outliers;
}

function isRegularEntry<T extends CycleElementTime>(entry: CycleActionEntry<T> | undefined): entry is CycleActionEntry<T> {
  return Boolean(entry && Number(entry.element.outlier_flag) !== 1 && !entry.statisticalOutlier);
}

function excludedDurationForCycle(
  cycle: CycleSample,
  elements: CycleElementTime[],
  excludedElementIds: Set<string>,
): number {
  const cycleStart = Number(cycle.start_ms);
  const cycleEnd = Number(cycle.end_ms);
  if (!Number.isFinite(cycleStart) || !Number.isFinite(cycleEnd) || cycleEnd <= cycleStart) return 0;
  const intervals = elements
    .filter((element) => element.activity_kind !== 'periodic'
      && element.cycle_id === cycle.cycle_id
      && excludedElementIds.has(String(element.element_id ?? '')))
    .map((element) => {
      const start = Number(element.start_ms);
      const duration = Number(element.dur_s);
      if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0) return null;
      const clippedStart = Math.max(cycleStart, start);
      const clippedEnd = Math.min(cycleEnd, start + duration * 1000);
      return clippedEnd > clippedStart ? [clippedStart, clippedEnd] as const : null;
    })
    .filter((interval): interval is readonly [number, number] => interval !== null)
    .sort((left, right) => left[0] - right[0]);
  let totalMs = 0;
  let rangeStart: number | null = null;
  let rangeEnd = 0;
  for (const [start, end] of intervals) {
    if (rangeStart === null) {
      rangeStart = start;
      rangeEnd = end;
    } else if (start <= rangeEnd) {
      rangeEnd = Math.max(rangeEnd, end);
    } else {
      totalMs += rangeEnd - rangeStart;
      rangeStart = start;
      rangeEnd = end;
    }
  }
  if (rangeStart !== null) totalMs += rangeEnd - rangeStart;
  return totalMs / 1000;
}

interface ActionDescriptor {
  type?: string | null;
  hand?: string | null;
  source?: string | null;
  desc?: string | null;
  va_class?: string | null;
}

function descriptorBase(element: ActionDescriptor, includeSource: boolean): string {
  const parts = [
    String(element.type ?? '').trim().toLocaleLowerCase(),
    String(element.hand ?? '').trim().toLocaleLowerCase(),
  ];
  if (includeSource) parts.push(String(element.source ?? '').trim().toLocaleLowerCase());
  parts.push(normalizeDesc(String(element.desc ?? '')));
  return JSON.stringify(parts);
}

function elementSignature(element: CycleElementTime, occurrence: number): string {
  return JSON.stringify([
    String(element.type ?? '').trim().toLocaleLowerCase(),
    String(element.hand ?? '').trim().toLocaleLowerCase(),
    String(element.source ?? '').trim().toLocaleLowerCase(),
    normalizeDesc(String(element.desc ?? '')),
    occurrence,
  ]);
}

function cycleActionEntries<T extends CycleElementTime>(
  elements: T[],
  cycles: CycleSample[],
  templateActions: CycleTemplateAction[],
): CycleActionEntry<T>[] {
  const cycleById = new Map(cycles.map((cycle) => [cycle.cycle_id, cycle]));
  const grouped = new Map<string, T[]>();
  for (const element of elements) {
    if (element.activity_kind === 'periodic' || !element.cycle_id || !cycleById.has(element.cycle_id)) continue;
    const list = grouped.get(element.cycle_id) ?? [];
    list.push(element);
    grouped.set(element.cycle_id, list);
  }

  const templateKeyById = new Map<string, string>();
  const templateKeyByAction = new Map<string, string>();
  const templateKeyByDescriptor = new Map<string, string>();
  const templateDescriptorOccurrences = new Map<string, number>();
  for (const action of [...templateActions]
    .filter((item) => item.type !== '机器自动')
    .sort((a, b) => a.step_no - b.step_no)) {
    const key = `template:${action.template_element_id}`;
    templateKeyById.set(action.template_element_id, key);
    const actionKey = String(action.cycle_action_key ?? '').trim();
    if (actionKey) templateKeyByAction.set(actionKey, key);
    const base = descriptorBase(action, false);
    const occurrence = (templateDescriptorOccurrences.get(base) ?? 0) + 1;
    templateDescriptorOccurrences.set(base, occurrence);
    templateKeyByDescriptor.set(`${base}#${occurrence}`, key);
  }

  const entries: CycleActionEntry<T>[] = [];
  for (const cycle of cycles) {
    const occurrences = new Map<string, number>();
    const descriptorOccurrences = new Map<string, number>();
    const explicitOccurrences = new Map<string, number>();
    const ordered = [...(grouped.get(cycle.cycle_id) ?? [])].sort((a, b) =>
      Number(a.start_ms ?? 0) - Number(b.start_ms ?? 0)
      || Number(a.seq ?? 0) - Number(b.seq ?? 0));
    for (const element of ordered) {
      const base = descriptorBase(element, true);
      const occurrence = (occurrences.get(base) ?? 0) + 1;
      occurrences.set(base, occurrence);
      const signature = elementSignature(element, occurrence);
      const descriptorBaseKey = descriptorBase(element, false);
      const descriptorOccurrence = (descriptorOccurrences.get(descriptorBaseKey) ?? 0) + 1;
      descriptorOccurrences.set(descriptorBaseKey, descriptorOccurrence);
      const descriptorSignature = `${descriptorBaseKey}#${descriptorOccurrence}`;
      const rawKey = String(element.cycle_action_key ?? '').trim();
      const rawExplicitKey = rawKey ? `${String(element.source ?? '').trim()}:${rawKey}` : '';
      const explicitOccurrence = rawExplicitKey ? (explicitOccurrences.get(rawExplicitKey) ?? 0) + 1 : 0;
      if (rawExplicitKey) explicitOccurrences.set(rawExplicitKey, explicitOccurrence);
      const explicitKey = rawExplicitKey ? `${rawExplicitKey}#${explicitOccurrence}` : null;
      const templateKey = (element.template_element_id
        ? templateKeyById.get(String(element.template_element_id))
        : undefined)
        ?? (rawKey ? templateKeyByAction.get(rawKey) : undefined)
        ?? templateKeyByDescriptor.get(descriptorSignature);
      entries.push({ cycle, element, signature, explicitKey, key: templateKey ?? '' });
    }
  }

  const explicitBySignature = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (!entry.explicitKey) continue;
    const keys = explicitBySignature.get(entry.signature) ?? new Set<string>();
    keys.add(entry.explicitKey);
    explicitBySignature.set(entry.signature, keys);
  }
  for (const entry of entries) {
    if (entry.key) continue;
    const matchingExplicit = explicitBySignature.get(entry.signature);
    // 仅当同一 signature 跨循环唯一映射到同一个 explicitKey 时，才视为可靠的共享槽位键
    // （复制循环场景）；否则回落到描述级 legacy 键，让独立分解的循环也能按描述对齐，
    // 避免随机 cycle_action_key 短路描述匹配。
    entry.key = matchingExplicit?.size === 1
      ? `slot:${[...matchingExplicit][0]}`
      : `legacy:${entry.signature}`;
  }
  return entries;
}

function equivalentDescription(left: ActionDescriptor, right: ActionDescriptor): boolean {
  return String(left.type ?? '') === String(right.type ?? '')
    && String(left.hand ?? '') === String(right.hand ?? '')
    && normalizeDesc(String(left.desc ?? '')) === normalizeDesc(String(right.desc ?? ''))
    && String(left.va_class ?? '') === String(right.va_class ?? '');
}

export function computeCycleMetrics(
  cycles: CycleSample[],
  elements: CycleElementTime[],
  templateActions: CycleTemplateAction[] = [],
  operationMode: StationOperationMode = 'person_only',
): CycleMetrics {
  const included = cycles.filter((cycle) => isIncluded(cycle) && goodQuantity(cycle) > 0);
  if (included.length === 0) {
    const periodic = normalizePeriodicElements(elements.filter((element) => element.actor_kind !== 'machine'), cycles);
    const periodicCt = periodic.reduce((sum, action) =>
      action.counts_toward_standard_ct ? sum + Number(action.std_time) : sum, 0);
    const machineGroups = new Map<string, CycleElementTime[]>();
    for (const element of elements.filter((item) =>
      item.actor_kind === 'machine' && Number(item.outlier_flag) !== 1)) {
      const key = String(element.cycle_id ?? 'unassigned');
      machineGroups.set(key, [...(machineGroups.get(key) ?? []), element]);
    }
    const machineSampleTimes = [...machineGroups.values()].map((group) => {
      const intervals = group
        .map((element) => ({
          start: Number(element.start_ms ?? 0),
          end: Number(element.start_ms ?? 0) + Math.round(Number(element.dur_s ?? 0) * 1000),
        }))
        .filter((interval) => interval.end > interval.start)
        .sort((left, right) => left.start - right.start);
      let totalMs = 0;
      let start: number | null = null;
      let end = 0;
      for (const interval of intervals) {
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
    });
    const machineCt = machineSampleTimes.length
      ? machineSampleTimes.reduce((sum, duration) => sum + duration, 0) / machineSampleTimes.length
      : 0;
    return {
      sample_count: 0,
      total_good_qty: 0,
      average_batch_ct: null,
      observed_ct_average: null,
      standard_ct_average: round2(operationMode === 'machine_only' ? machineCt : periodicCt),
      sample_stdev: null,
      cv: null,
      excluded_outlier_element_count: 0,
      statistical_outlier_element_count: 0,
      excluded_outlier_duration_s: 0,
    };
  }

  const standardCycles = included.filter(isStandardCycle);
  const actionAggregation = aggregateCycleElements(elements, cycles, templateActions);
  const excludedOutlierIds = new Set(actionAggregation.outlier_element_ids);
  const personStandardTotal = actionAggregation.actions.reduce((sum, action) =>
    action.counts_toward_standard_ct ? sum + Number(action.std_time) : sum, 0);
  const machineDurationByCycle = new Map<string, number>();
  for (const cycle of included) {
    const cycleStart = Number(cycle.start_ms);
    const cycleEnd = Number(cycle.end_ms);
    const intervals = elements
      .filter((element) => element.actor_kind === 'machine'
        && element.cycle_id === cycle.cycle_id
        && Number(element.outlier_flag) !== 1)
      .map((element) => ({
        start: Math.max(cycleStart, Number(element.start_ms ?? 0)),
        end: Math.min(cycleEnd, Number(element.start_ms ?? 0) + Math.round(Number(element.dur_s ?? 0) * 1000)),
      }))
      .filter((interval) => interval.end > interval.start)
      .sort((left, right) => left.start - right.start);
    let durationMs = 0;
    let currentStart: number | null = null;
    let currentEnd = 0;
    for (const interval of intervals) {
      if (currentStart === null) {
        currentStart = interval.start;
        currentEnd = interval.end;
      } else if (interval.start > currentEnd) {
        durationMs += currentEnd - currentStart;
        currentStart = interval.start;
        currentEnd = interval.end;
      } else if (interval.end > currentEnd) {
        currentEnd = interval.end;
      }
    }
    if (currentStart !== null) durationMs += currentEnd - currentStart;
    machineDurationByCycle.set(cycle.cycle_id, durationMs / 1000 / goodQuantity(cycle));
  }
  const metricCycles = operationMode === 'machine_only'
    ? included.filter((cycle) => (machineDurationByCycle.get(cycle.cycle_id) ?? 0) > 0)
    : included;
  const totalGoodQty = metricCycles.reduce((sum, cycle) => sum + goodQuantity(cycle), 0);
  if (metricCycles.length === 0) {
    return {
      sample_count: 0,
      total_good_qty: 0,
      average_batch_ct: null,
      observed_ct_average: null,
      standard_ct_average: 0,
      sample_stdev: null,
      cv: null,
      excluded_outlier_element_count: excludedOutlierIds.size,
      statistical_outlier_element_count: actionAggregation.statistical_outlier_element_ids.length,
      excluded_outlier_duration_s: 0,
    };
  }
  const rawBatchTimes = metricCycles.map((cycle) => operationMode === 'machine_only'
    ? (machineDurationByCycle.get(cycle.cycle_id) ?? 0) * goodQuantity(cycle)
    : Math.max(0, (Number(cycle.end_ms) - Number(cycle.start_ms)) / 1000));
  const excludedDurations = operationMode === 'machine_only'
    ? metricCycles.map(() => 0)
    : metricCycles.map((cycle) => excludedDurationForCycle(cycle, elements, excludedOutlierIds));
  const batchTimes = rawBatchTimes.map((value, index) => Math.max(0, value - excludedDurations[index]));
  const unitTimes = metricCycles.map((cycle, index) => batchTimes[index] / goodQuantity(cycle));
  const standardAverage = operationMode === 'machine_only'
    ? standardCycles.reduce((totals, cycle) => {
      const duration = machineDurationByCycle.get(cycle.cycle_id) ?? 0;
      if (duration <= 0) return totals;
      return {
        duration: totals.duration + duration * goodQuantity(cycle),
        quantity: totals.quantity + goodQuantity(cycle),
      };
    }, { duration: 0, quantity: 0 }).duration
      / Math.max(1, standardCycles.reduce((quantity, cycle) =>
        quantity + ((machineDurationByCycle.get(cycle.cycle_id) ?? 0) > 0 ? goodQuantity(cycle) : 0), 0))
    : personStandardTotal;
  const batchTotal = batchTimes.reduce((sum, value) => sum + value, 0);
  const observedAverage = batchTotal / totalGoodQty;
  const unitMean = unitTimes.reduce((sum, value) => sum + value, 0) / unitTimes.length;
  const variance = unitTimes.length > 1
    ? unitTimes.reduce((sum, value) => sum + ((value - unitMean) ** 2), 0) / (unitTimes.length - 1)
    : null;
  const sampleStdev = variance === null ? null : Math.sqrt(variance);

  return {
    sample_count: metricCycles.length,
    total_good_qty: totalGoodQty,
    average_batch_ct: round2(batchTotal / metricCycles.length),
    observed_ct_average: round2(observedAverage),
    standard_ct_average: round2(standardAverage),
    sample_stdev: sampleStdev === null ? null : round2(sampleStdev),
    cv: sampleStdev === null || unitMean === 0 ? null : sampleStdev / unitMean,
    excluded_outlier_element_count: excludedOutlierIds.size,
    statistical_outlier_element_count: actionAggregation.statistical_outlier_element_ids.length,
    excluded_outlier_duration_s: round2(excludedDurations.reduce((sum, duration, index) =>
      sum + Math.min(duration, rawBatchTimes[index]), 0)),
  };
}

export function aggregateCycleElements<T extends CycleElementTime>(
  elements: T[],
  cycles: CycleSample[],
  allTemplateActions: CycleTemplateAction[] = [],
): CycleActionAggregation<T> {
  const included = cycles
    .filter((cycle) => isIncluded(cycle) && goodQuantity(cycle) > 0)
    .sort((a, b) => Number(a.cycle_no ?? 0) - Number(b.cycle_no ?? 0)
      || Number(a.start_ms) - Number(b.start_ms));
  const standardCycles = included.filter(isStandardCycle);
  const normalCycles = standardCycles.filter((cycle) => cycleStatus(cycle) === 'normal');
  const representative = normalCycles[0] ?? null;
  const totalGoodQty = included.reduce((sum, cycle) => sum + goodQuantity(cycle), 0);
  const includedCycleIds = new Set(included.map((cycle) => cycle.cycle_id));
  const manualOutlierIds = elements
    .filter((element) => element.activity_kind !== 'periodic'
      && Number(element.outlier_flag) === 1
      && element.cycle_id
      && includedCycleIds.has(element.cycle_id))
    .map((element) => String(element.element_id ?? ''))
    .filter(Boolean);
  if (!representative) {
    const actions = normalizePeriodicElements(elements, cycles);
    return {
      representative_cycle: null,
      actions,
      unobserved_template_actions: [],
      variations: [],
      total_good_qty: totalGoodQty,
      outlier_element_ids: [...new Set(manualOutlierIds)],
      statistical_outlier_element_ids: [],
      template_coverage: null,
    };
  }

  const templateActions = allTemplateActions
    .filter((action) => action.cycle_template_id === representative.cycle_template_id
      && action.type !== '机器自动')
    .sort((a, b) => a.step_no - b.step_no);
  const templateMode = templateActions.length > 0;
  const templateKeyById = new Map(templateActions.map((action) => [
    action.template_element_id,
    `template:${action.template_element_id}`,
  ]));
  const entries = cycleActionEntries(elements, standardCycles, templateActions)
    .filter((entry) => entry.element.actor_kind !== 'machine');
  const statisticalOutliers = detectStatisticalOutliers(entries);
  const statisticalOutlierIds = [...new Set([...statisticalOutliers]
    .map((entry) => String(entry.element.element_id ?? ''))
    .filter(Boolean))];
  const outlierElementIds = [...new Set([...manualOutlierIds, ...statisticalOutlierIds])];
  const byCycle = new Map<string, Map<string, CycleActionEntry<T>>>();
  for (const entry of entries) {
    const actions = byCycle.get(entry.cycle.cycle_id) ?? new Map<string, CycleActionEntry<T>>();
    if (!actions.has(entry.key)) actions.set(entry.key, entry);
    byCycle.set(entry.cycle.cycle_id, actions);
  }
  const regularEntry = isRegularEntry;
  const baselineKeys = new Set<string>();
  const templateActionByKey = new Map<string, CycleTemplateAction>();
  if (templateMode) {
    for (const action of templateActions) {
      const key = templateKeyById.get(action.template_element_id);
      if (!key) continue;
      baselineKeys.add(key);
      templateActionByKey.set(key, action);
    }
  } else if (normalCycles.length > 0) {
    const candidateKeys = new Set(entries.map((entry) => entry.key));
    for (const key of candidateKeys) {
      const coverage = normalCycles.filter((cycle) => regularEntry(byCycle.get(cycle.cycle_id)?.get(key))).length;
      if (coverage / normalCycles.length >= 2 / 3) baselineKeys.add(key);
    }
  }

  const representativeActions = byCycle.get(representative.cycle_id) ?? new Map<string, CycleActionEntry<T>>();
  const firstEntryByKey = new Map<string, CycleActionEntry<T>>();
  const firstRegularEntryByKey = new Map<string, CycleActionEntry<T>>();
  for (const entry of entries) {
    if (!firstEntryByKey.has(entry.key)) firstEntryByKey.set(entry.key, entry);
    if (regularEntry(entry) && !firstRegularEntryByKey.has(entry.key)) firstRegularEntryByKey.set(entry.key, entry);
  }
  const baselineOrder = templateMode
    ? templateActions.map((action) => `template:${action.template_element_id}`)
    : [...baselineKeys].sort((left, right) => {
      const a = representativeActions.get(left);
      const b = representativeActions.get(right);
      const firstA = firstEntryByKey.get(left);
      const firstB = firstEntryByKey.get(right);
      return Number(a?.element.seq ?? firstA?.element.seq ?? 0)
        - Number(b?.element.seq ?? firstB?.element.seq ?? 0);
    });
  const variantKeys = [...new Set(entries.map((entry) => entry.key))]
    .filter((key) => !baselineKeys.has(key))
    .sort((left, right) => {
      const a = firstEntryByKey.get(left);
      const b = firstEntryByKey.get(right);
      return Number(a?.cycle.cycle_no ?? 0) - Number(b?.cycle.cycle_no ?? 0)
        || Number(a?.element.seq ?? 0) - Number(b?.element.seq ?? 0);
    });
  const orderedKeys = [...baselineOrder.filter((key) => baselineKeys.has(key)), ...variantKeys];
  const seqByKey = new Map(orderedKeys.map((key, index) => [key, index + 1]));
  const unobservedTemplateActions: CycleActionAggregation<T>['unobserved_template_actions'] = [];
  if (templateMode) {
    for (const action of templateActions) {
      const key = `template:${action.template_element_id}`;
      const matching = standardCycles
        .map((cycle) => byCycle.get(cycle.cycle_id)?.get(key))
        .filter((entry): entry is CycleActionEntry<T> => entry !== undefined);
      const regular = matching.filter(regularEntry);
      if (regular.length > 0) continue;
      const observedCycleIds = new Set(matching.map((entry) => entry.cycle.cycle_id));
      const missingCycleNumbers = normalCycles
        .filter((cycle) => !observedCycleIds.has(cycle.cycle_id))
        .map((cycle) => Number(cycle.cycle_no ?? 0));
      const outlierEntries = matching.filter((entry) =>
        Number(entry.element.outlier_flag) === 1 || entry.statisticalOutlier);
      const outlierCycleNumbers = outlierEntries
        .map((entry) => Number(entry.cycle.cycle_no ?? 0));
      const statisticalOutlierCycleNumbers = outlierEntries
        .filter((entry) => entry.statisticalOutlier)
        .map((entry) => Number(entry.cycle.cycle_no ?? 0));
      unobservedTemplateActions.push({
        ...action,
        seq: Number(action.step_no),
        start_ms: Number(action.offset_ms ?? 0),
        dur_s: 0,
        std_time: 0,
        is_cycle_variation: false,
        counts_toward_standard_ct: false,
        analysis_dur_s: 0,
        sample_dur_s: 0,
        sample_std_time: 0,
        sample_element_ids: matching.map((entry) => String(entry.element.element_id ?? '')).filter(Boolean),
        sample_cycle_count: 0,
        effective_sample_count: 0,
        sample_good_qty: 0,
        outlier_cycle_numbers: outlierCycleNumbers,
        statistical_outlier_cycle_numbers: statisticalOutlierCycleNumbers,
        outlier_element_ids: outlierEntries
          .map((entry) => String(entry.element.element_id ?? '')).filter(Boolean),
        coverage_cycle_count: 0,
        eligible_cycle_count: normalCycles.length,
        coverage_pct: 0,
        missing_cycle_numbers: missingCycleNumbers,
      });
    }
  }

  const variations: CycleActionVariation[] = [];

  for (const cycle of standardCycles) {
    const cycleActions = byCycle.get(cycle.cycle_id) ?? new Map<string, CycleActionEntry<T>>();
    for (const key of baselineKeys) {
      const templateAction = templateActionByKey.get(key);
      const baseEntry = regularEntry(byCycle.get(representative.cycle_id)?.get(key))
        ? byCycle.get(representative.cycle_id)?.get(key)
        : firstRegularEntryByKey.get(key);
      const baseElement = templateAction ?? baseEntry?.element;
      if (!baseElement) continue;
      const observed = cycleActions.get(key);
      if (!observed) {
        variations.push({
          cycle_id: cycle.cycle_id,
          cycle_no: Number(cycle.cycle_no ?? 0),
          source: baseEntry?.element.source,
          kind: 'missing',
          representative_seq: seqByKey.get(key),
          representative_desc: String(baseElement.desc ?? ''),
        });
      } else if (regularEntry(observed) && !equivalentDescription(baseElement, observed.element)) {
        variations.push({
          cycle_id: cycle.cycle_id,
          cycle_no: Number(cycle.cycle_no ?? 0),
          source: observed.element.source,
          kind: 'changed',
          representative_seq: seqByKey.get(key),
          sample_seq: Number(observed.element.seq ?? 0),
          representative_desc: String(baseElement.desc ?? ''),
          sample_desc: String(observed.element.desc ?? ''),
        });
      }
    }
    for (const observed of cycleActions.values()) {
      if (baselineKeys.has(observed.key)) continue;
      variations.push({
        cycle_id: cycle.cycle_id,
        cycle_no: Number(cycle.cycle_no ?? 0),
        source: observed.element.source,
        kind: 'additional',
        sample_seq: Number(observed.element.seq ?? 0),
        analysis_seq: seqByKey.get(observed.key),
        sample_desc: String(observed.element.desc ?? ''),
      });
    }
  }

  const pooledAction = (key: string) => {
    const matchingEntries = standardCycles
      .map((cycle) => byCycle.get(cycle.cycle_id)?.get(key))
      .filter((entry): entry is CycleActionEntry<T> => entry !== undefined);
    const matching = matchingEntries.map((entry) => entry.element);
    const regularEntries = matchingEntries.filter(regularEntry);
    const regular = regularEntries.map((entry) => entry.element);
    const actionStdTotal = regular.reduce((sum, element) => sum + Number(element.std_time), 0);
    const actionDurTotal = regular.reduce((sum, element) => sum + Number(element.dur_s ?? 0), 0);
    const sampleGoodQty = regularEntries.reduce((sum, entry) => sum + goodQuantity(entry.cycle), 0);
    const normalSampleCycles = regularEntries
      .filter((entry) => cycleStatus(entry.cycle) === 'normal')
      .map((entry) => entry.cycle.cycle_id);
    const outlierEntries = matchingEntries
      .filter((entry) => Number(entry.element.outlier_flag) === 1 || entry.statisticalOutlier);
    const outlierCycleNumbers = outlierEntries
      .map((entry) => Number(entry.cycle.cycle_no ?? 0));
    const statisticalOutlierCycleNumbers = outlierEntries
      .filter((entry) => entry.statisticalOutlier)
      .map((entry) => Number(entry.cycle.cycle_no ?? 0));
    const observedCycleIds = new Set(matchingEntries.map((entry) => entry.cycle.cycle_id));
    const normalSampleIds = new Set(normalSampleCycles);
    const missingCycleNumbers = normalCycles
      .filter((cycle) => !observedCycleIds.has(cycle.cycle_id))
      .map((cycle) => Number(cycle.cycle_no ?? 0));
    const allOutliers = matching.length > 0 && regular.length === 0;
    const isVariation = !baselineKeys.has(key);
    const templateAction = templateActionByKey.get(key);
    const baseEntry = regularEntries[0] ?? matchingEntries[0];
    if (!baseEntry) return null;
    const representativeEntry = byCycle.get(representative.cycle_id)?.get(key);
    const startMs = templateAction
      ? Number(templateAction.offset_ms ?? 0)
      : Math.max(0, Number((representativeEntry ?? baseEntry).element.start_ms ?? representative.start_ms) - Number(representative.start_ms));
    return {
      ...baseEntry.element,
      ...(templateAction ? {
        cycle_template_id: templateAction.cycle_template_id,
        template_element_id: templateAction.template_element_id,
        cycle_action_key: templateAction.cycle_action_key,
        step_no: templateAction.step_no,
        type: templateAction.type ?? baseEntry.element.type,
        hand: templateAction.hand ?? baseEntry.element.hand,
        desc: templateAction.desc ?? baseEntry.element.desc,
        va_class: templateAction.va_class ?? baseEntry.element.va_class,
        rating: templateAction.rating ?? baseEntry.element.rating,
        allowance: templateAction.allowance ?? baseEntry.element.allowance,
      } : {}),
      seq: seqByKey.get(key) ?? Number(baseEntry.element.seq ?? 0),
      start_ms: startMs,
      std_time: baselineKeys.has(key) && sampleGoodQty > 0 ? round2(actionStdTotal / sampleGoodQty) : 0,
      dur_s: sampleGoodQty > 0 ? round2(actionDurTotal / sampleGoodQty) : 0,
      analysis_dur_s: baselineKeys.has(key) && sampleGoodQty > 0 ? round2(actionDurTotal / sampleGoodQty) : 0,
      is_cycle_variation: isVariation,
      counts_toward_standard_ct: baselineKeys.has(key) && regular.length > 0,
      outlier_flag: allOutliers ? 1 : 0,
      sample_element_ids: matching.map((element) => String(element.element_id ?? '')).filter(Boolean),
      sample_cycle_count: regularEntries.length,
      effective_sample_count: regularEntries.length,
      sample_good_qty: sampleGoodQty,
      outlier_cycle_numbers: outlierCycleNumbers,
      statistical_outlier_cycle_numbers: statisticalOutlierCycleNumbers,
      outlier_element_ids: outlierEntries
        .map((entry) => String(entry.element.element_id ?? '')).filter(Boolean),
      sample_dur_s: sampleGoodQty > 0 ? round2(actionDurTotal / sampleGoodQty) : 0,
      sample_std_time: sampleGoodQty > 0 ? round2(actionStdTotal / sampleGoodQty) : 0,
      coverage_cycle_count: normalSampleIds.size,
      eligible_cycle_count: normalCycles.length,
      coverage_pct: normalCycles.length > 0 ? normalSampleIds.size / normalCycles.length : 0,
      missing_cycle_numbers: missingCycleNumbers,
    };
  };
  const actions: (T & CycleActionSampleStats)[] = orderedKeys
    .filter((key) => !unobservedTemplateActions.some((action) => `template:${action.template_element_id}` === key))
    .map(pooledAction)
    .filter((action): action is NonNullable<typeof action> => action !== null);
  actions.push(...normalizePeriodicElements(elements, cycles));
  const templateCoverageActions: CycleTemplateCoverageAction[] = templateMode
    ? templateActions.map((templateAction) => {
      const action = actions.find((item) => item.template_element_id === templateAction.template_element_id)
        ?? unobservedTemplateActions.find((item) =>
          item.template_element_id === templateAction.template_element_id);
      return {
        template_element_id: templateAction.template_element_id,
        step_no: Number(templateAction.step_no),
        desc: String(templateAction.desc ?? ''),
        type: String(templateAction.type ?? ''),
        effective_sample_count: Number(action?.effective_sample_count ?? 0),
        coverage_cycle_count: Number(action?.coverage_cycle_count ?? 0),
        eligible_cycle_count: Number(action?.eligible_cycle_count ?? normalCycles.length),
        coverage_pct: Number(action?.coverage_pct ?? 0),
        missing_cycle_numbers: action?.missing_cycle_numbers ?? normalCycles.map((cycle) => Number(cycle.cycle_no ?? 0)),
        outlier_cycle_numbers: action?.outlier_cycle_numbers ?? [],
        statistical_outlier_cycle_numbers: action?.statistical_outlier_cycle_numbers ?? [],
      };
    })
    : [];
  const expectedActionSamples = templateCoverageActions
    .reduce((sum, action) => sum + action.eligible_cycle_count, 0);
  const observedActionSamples = templateCoverageActions
    .reduce((sum, action) => sum + action.coverage_cycle_count, 0);

  return {
    representative_cycle: representative,
    actions,
    unobserved_template_actions: unobservedTemplateActions,
    variations,
    total_good_qty: totalGoodQty,
    outlier_element_ids: outlierElementIds,
    statistical_outlier_element_ids: statisticalOutlierIds,
    template_coverage: templateMode ? {
      template_id: representative.cycle_template_id!,
      action_count: templateCoverageActions.length,
      observed_action_samples: observedActionSamples,
      expected_action_samples: expectedActionSamples,
      coverage_pct: expectedActionSamples > 0 ? observedActionSamples / expectedActionSamples : 0,
      actions: templateCoverageActions,
    } : null,
  };
}

export function requiredCycleSamples(metrics: CycleMetrics, policy: CycleSamplePolicy): number {
  return metrics.cv !== null && metrics.cv > policy.cv_threshold
    ? policy.high_cv_min_cycles
    : policy.min_cycles;
}
