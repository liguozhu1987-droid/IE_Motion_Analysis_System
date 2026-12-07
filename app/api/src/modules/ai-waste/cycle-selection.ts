export interface WasteAnalysisCycle {
  cycle_id: string;
  cycle_no: number;
  start_ms: number;
  end_ms: number;
  include_in_stats: number | boolean;
  status?: string;
  good_qty?: number;
}

export function selectWasteAnalysisCycle<T extends { cycle_id?: string | null }>(
  cycles: readonly WasteAnalysisCycle[],
  elements: readonly T[],
): { cycle: WasteAnalysisCycle; elements: T[]; availableCycles: number } | null {
  const eligible = [...cycles]
    .filter((cycle) => (cycle.include_in_stats === true || Number(cycle.include_in_stats) === 1)
      && Number(cycle.end_ms) > Number(cycle.start_ms)
      && Number(cycle.good_qty ?? 1) > 0)
    .sort((left, right) => Number(left.cycle_no) - Number(right.cycle_no));
  const available = eligible.filter((cycle) => elements.some((element) => element.cycle_id === cycle.cycle_id));
  const cycle = available.find((item) => item.status === 'normal');
  if (!cycle) return null;
  return {
    cycle,
    elements: elements.filter((element) => element.cycle_id === cycle.cycle_id),
    availableCycles: available.length,
  };
}
