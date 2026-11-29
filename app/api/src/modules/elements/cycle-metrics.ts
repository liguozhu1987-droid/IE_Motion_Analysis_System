import { round2 } from '../../core/shared/util';

export interface CycleSample {
  cycle_id: string;
  start_ms: number;
  end_ms: number;
  status: string;
  include_in_stats: number | boolean;
}

export interface CycleElementTime {
  cycle_id?: string | null;
  std_time: number;
  outlier_flag?: number;
}

export interface CycleMetrics {
  sample_count: number;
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

export function computeCycleMetrics(cycles: CycleSample[], elements: CycleElementTime[]): CycleMetrics {
  const included = cycles.filter((cycle) => cycle.include_in_stats === true
    || Number(cycle.include_in_stats) === 1);
  if (included.length === 0) {
    return { sample_count: 0, observed_ct_average: null, standard_ct_average: null, sample_stdev: null, cv: null };
  }

  const observed = included.map((cycle) => (Number(cycle.end_ms) - Number(cycle.start_ms)) / 1000);
  const standardByCycle = new Map(included.map((cycle) => [cycle.cycle_id, 0]));
  for (const element of elements) {
    if (!element.cycle_id || Number(element.outlier_flag) === 1) continue;
    const current = standardByCycle.get(element.cycle_id);
    if (current !== undefined) standardByCycle.set(element.cycle_id, current + Number(element.std_time));
  }

  const observedAverage = observed.reduce((sum, value) => sum + value, 0) / observed.length;
  const standardAverage = [...standardByCycle.values()].reduce((sum, value) => sum + value, 0) / included.length;
  const variance = observed.length > 1
    ? observed.reduce((sum, value) => sum + ((value - observedAverage) ** 2), 0) / (observed.length - 1)
    : null;
  const sampleStdev = variance === null ? null : Math.sqrt(variance);

  return {
    sample_count: included.length,
    observed_ct_average: round2(observedAverage),
    standard_ct_average: round2(standardAverage),
    sample_stdev: sampleStdev === null ? null : round2(sampleStdev),
    cv: sampleStdev === null || observedAverage === 0 ? null : sampleStdev / observedAverage,
  };
}

export function requiredCycleSamples(metrics: CycleMetrics, policy: CycleSamplePolicy): number {
  return metrics.cv !== null && metrics.cv > policy.cv_threshold
    ? policy.high_cv_min_cycles
    : policy.min_cycles;
}

export function normalizeCycleElements<T extends CycleElementTime>(
  elements: T[],
  cycles: CycleSample[],
): T[] {
  const includedIds = new Set(cycles
    .filter((cycle) => cycle.include_in_stats === true || Number(cycle.include_in_stats) === 1)
    .map((cycle) => cycle.cycle_id));
  if (includedIds.size === 0) return [];
  return elements
    .filter((element) => !!element.cycle_id && includedIds.has(element.cycle_id))
    .map((element) => ({
      ...element,
      std_time: round2(Number(element.std_time) / includedIds.size),
    }));
}
