import { round2, normalizeDesc } from '../../core/shared/util';

export interface CycleSample {
  cycle_id: string;
  cycle_no?: number;
  start_ms: number;
  end_ms: number;
  status?: string;
  include_in_stats: number | boolean;
  good_qty?: number;
}

export interface CycleElementTime {
  cycle_id?: string | null;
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
}

export interface CycleMetrics {
  sample_count: number;
  total_good_qty: number;
  average_batch_ct: number | null;
  observed_ct_average: number | null;
  standard_ct_average: number | null;
  sample_stdev: number | null;
  cv: number | null;
}

export interface CycleSamplePolicy {
  min_cycles: number;
  cv_threshold: number;
  high_cv_min_cycles: number;
}

export interface CycleActionVariation {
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
  actions: (T & {
    is_cycle_variation: boolean;
    analysis_dur_s: number;
    sample_element_ids: string[];
    sample_cycle_count: number;
  })[];
  variations: CycleActionVariation[];
  total_good_qty: number;
}

interface CycleActionEntry<T extends CycleElementTime> {
  cycle: CycleSample;
  element: T;
  signature: string;
  explicitKey: string | null;
  key: string;
}

function isIncluded(cycle: CycleSample): boolean {
  return cycle.include_in_stats === true || Number(cycle.include_in_stats) === 1;
}

function goodQuantity(cycle: CycleSample): number {
  const quantity = Number(cycle.good_qty ?? 1);
  return Number.isInteger(quantity) && quantity > 0 ? quantity : 0;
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
): CycleActionEntry<T>[] {
  const cycleById = new Map(cycles.map((cycle) => [cycle.cycle_id, cycle]));
  const grouped = new Map<string, T[]>();
  for (const element of elements) {
    if (!element.cycle_id || !cycleById.has(element.cycle_id)) continue;
    const list = grouped.get(element.cycle_id) ?? [];
    list.push(element);
    grouped.set(element.cycle_id, list);
  }

  const entries: CycleActionEntry<T>[] = [];
  for (const cycle of cycles) {
    const occurrences = new Map<string, number>();
    const explicitOccurrences = new Map<string, number>();
    const ordered = [...(grouped.get(cycle.cycle_id) ?? [])].sort((a, b) =>
      Number(a.start_ms ?? 0) - Number(b.start_ms ?? 0)
      || Number(a.seq ?? 0) - Number(b.seq ?? 0));
    for (const element of ordered) {
      const base = JSON.stringify([
        String(element.type ?? '').trim().toLocaleLowerCase(),
        String(element.hand ?? '').trim().toLocaleLowerCase(),
        String(element.source ?? '').trim().toLocaleLowerCase(),
        normalizeDesc(String(element.desc ?? '')),
      ]);
      const occurrence = (occurrences.get(base) ?? 0) + 1;
      occurrences.set(base, occurrence);
      const signature = elementSignature(element, occurrence);
      const rawKey = String(element.cycle_action_key ?? '').trim();
      const rawExplicitKey = rawKey ? `${String(element.source ?? '').trim()}:${rawKey}` : '';
      const explicitOccurrence = rawExplicitKey ? (explicitOccurrences.get(rawExplicitKey) ?? 0) + 1 : 0;
      if (rawExplicitKey) explicitOccurrences.set(rawExplicitKey, explicitOccurrence);
      const explicitKey = rawExplicitKey ? `${rawExplicitKey}#${explicitOccurrence}` : null;
      entries.push({ cycle, element, signature, explicitKey, key: '' });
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
    const matchingExplicit = explicitBySignature.get(entry.signature);
    entry.key = entry.explicitKey
      ? `slot:${entry.explicitKey}`
      : matchingExplicit?.size === 1
        ? `slot:${[...matchingExplicit][0]}`
        : `legacy:${entry.signature}`;
  }
  return entries;
}

function equivalentDescription(left: CycleElementTime, right: CycleElementTime): boolean {
  return String(left.type ?? '') === String(right.type ?? '')
    && String(left.hand ?? '') === String(right.hand ?? '')
    && normalizeDesc(String(left.desc ?? '')) === normalizeDesc(String(right.desc ?? ''))
    && String(left.va_class ?? '') === String(right.va_class ?? '');
}

export function computeCycleMetrics(cycles: CycleSample[], elements: CycleElementTime[]): CycleMetrics {
  const included = cycles.filter((cycle) => isIncluded(cycle) && goodQuantity(cycle) > 0);
  if (included.length === 0) {
    return {
      sample_count: 0,
      total_good_qty: 0,
      average_batch_ct: null,
      observed_ct_average: null,
      standard_ct_average: null,
      sample_stdev: null,
      cv: null,
    };
  }

  const totalGoodQty = included.reduce((sum, cycle) => sum + goodQuantity(cycle), 0);
  const batchTimes = included.map((cycle) => (Number(cycle.end_ms) - Number(cycle.start_ms)) / 1000);
  const unitTimes = included.map((cycle, index) => batchTimes[index] / goodQuantity(cycle));
  const includedIds = new Set(included.map((cycle) => cycle.cycle_id));
  const standardTotal = elements.reduce((sum, element) => {
    if (!element.cycle_id || !includedIds.has(element.cycle_id) || Number(element.outlier_flag) === 1) return sum;
    return sum + Number(element.std_time);
  }, 0);
  const batchTotal = batchTimes.reduce((sum, value) => sum + value, 0);
  const observedAverage = batchTotal / totalGoodQty;
  const unitMean = unitTimes.reduce((sum, value) => sum + value, 0) / unitTimes.length;
  const variance = unitTimes.length > 1
    ? unitTimes.reduce((sum, value) => sum + ((value - unitMean) ** 2), 0) / (unitTimes.length - 1)
    : null;
  const sampleStdev = variance === null ? null : Math.sqrt(variance);

  return {
    sample_count: included.length,
    total_good_qty: totalGoodQty,
    average_batch_ct: round2(batchTotal / included.length),
    observed_ct_average: round2(observedAverage),
    standard_ct_average: round2(standardTotal / totalGoodQty),
    sample_stdev: sampleStdev === null ? null : round2(sampleStdev),
    cv: sampleStdev === null || unitMean === 0 ? null : sampleStdev / unitMean,
  };
}

export function aggregateCycleElements<T extends CycleElementTime>(
  elements: T[],
  cycles: CycleSample[],
): CycleActionAggregation<T> {
  const included = cycles
    .filter((cycle) => isIncluded(cycle) && goodQuantity(cycle) > 0)
    .sort((a, b) => Number(a.cycle_no ?? 0) - Number(b.cycle_no ?? 0)
      || Number(a.start_ms) - Number(b.start_ms));
  const representative = included.find((cycle) => cycle.status === 'normal') ?? null;
  const totalGoodQty = included.reduce((sum, cycle) => sum + goodQuantity(cycle), 0);
  if (!representative) return { representative_cycle: null, actions: [], variations: [], total_good_qty: totalGoodQty };

  const entries = cycleActionEntries(elements, included);
  const byCycle = new Map<string, Map<string, CycleActionEntry<T>>>();
  for (const entry of entries) {
    const actions = byCycle.get(entry.cycle.cycle_id) ?? new Map<string, CycleActionEntry<T>>();
    if (!actions.has(entry.key)) actions.set(entry.key, entry);
    byCycle.set(entry.cycle.cycle_id, actions);
  }
  const representativeActions = entries.filter((entry) => entry.cycle.cycle_id === representative.cycle_id);
  const representativeKeys = new Set(representativeActions.map((entry) => entry.key));
  const extraKeys = new Set<string>();
  const extraEntries = entries.filter((entry) => {
    if (representativeKeys.has(entry.key) || extraKeys.has(entry.key)) return false;
    extraKeys.add(entry.key);
    return true;
  });
  const representativeSeqByKey = new Map(representativeActions.map((entry, index) => [entry.key, index + 1]));
  const variantSeqByKey = new Map(extraEntries.map((entry, index) => [entry.key, representativeActions.length + index + 1]));
  const variations: CycleActionVariation[] = [];

  for (const cycle of included) {
    if (cycle.cycle_id === representative.cycle_id) continue;
    const cycleActions = byCycle.get(cycle.cycle_id) ?? new Map<string, CycleActionEntry<T>>();
    for (const base of representativeActions) {
      const observed = cycleActions.get(base.key);
      if (!observed) {
        variations.push({
          cycle_id: cycle.cycle_id,
          cycle_no: Number(cycle.cycle_no ?? 0),
          source: base.element.source,
          kind: 'missing',
          representative_seq: representativeSeqByKey.get(base.key),
          representative_desc: String(base.element.desc ?? ''),
        });
      } else if (!equivalentDescription(base.element, observed.element)) {
        variations.push({
          cycle_id: cycle.cycle_id,
          cycle_no: Number(cycle.cycle_no ?? 0),
          source: base.element.source,
          kind: 'changed',
          representative_seq: representativeSeqByKey.get(base.key),
          sample_seq: Number(observed.element.seq ?? 0),
          representative_desc: String(base.element.desc ?? ''),
          sample_desc: String(observed.element.desc ?? ''),
        });
      }
    }
    for (const observed of cycleActions.values()) {
      if (representativeKeys.has(observed.key)) continue;
      variations.push({
        cycle_id: cycle.cycle_id,
        cycle_no: Number(cycle.cycle_no ?? 0),
        source: observed.element.source,
        kind: 'additional',
        sample_seq: Number(observed.element.seq ?? 0),
        analysis_seq: variantSeqByKey.get(observed.key),
        sample_desc: String(observed.element.desc ?? ''),
      });
    }
  }

  const pooledAction = (
    base: CycleActionEntry<T>,
    seq: number,
    isVariation: boolean,
  ) => {
    const matchingEntries = included
      .map((cycle) => byCycle.get(cycle.cycle_id)?.get(base.key))
      .filter((entry): entry is CycleActionEntry<T> => entry !== undefined);
    const matching = matchingEntries.map((entry) => entry.element);
    const regular = matching.filter((element) => Number(element.outlier_flag) !== 1);
    const actionStdTotal = regular.reduce((sum, element) => sum + Number(element.std_time), 0);
    const actionDurTotal = regular.reduce((sum, element) => sum + Number(element.dur_s ?? 0), 0);
    const allOutliers = matching.length > 0 && regular.length === 0;
    return {
      ...base.element,
      seq,
      start_ms: Math.max(0, Number(base.element.start_ms ?? base.cycle.start_ms) - Number(base.cycle.start_ms)),
      std_time: round2(actionStdTotal / totalGoodQty),
      dur_s: round2(actionDurTotal / totalGoodQty),
      analysis_dur_s: round2(actionDurTotal / totalGoodQty),
      is_cycle_variation: isVariation,
      outlier_flag: allOutliers ? 1 : 0,
      sample_element_ids: matching.map((element) => String(element.element_id ?? '')).filter(Boolean),
      sample_cycle_count: matching.length,
    };
  };
  const actions = [
    ...representativeActions.map((entry, index) => pooledAction(entry, index + 1, false)),
    ...extraEntries.map((entry, index) => pooledAction(entry, representativeActions.length + index + 1, true)),
  ];

  return {
    representative_cycle: representative,
    actions,
    variations,
    total_good_qty: totalGoodQty,
  };
}

export function requiredCycleSamples(metrics: CycleMetrics, policy: CycleSamplePolicy): number {
  return metrics.cv !== null && metrics.cv > policy.cv_threshold
    ? policy.high_cv_min_cycles
    : policy.min_cycles;
}
