import { Element } from '../../entities/element.entity';
import { CycleObservation } from '../../entities/cycle-observation.entity';
import { aggregateCycleElements } from '../elements/cycle-metrics';
import { machineIntervalSeconds } from './plan-source-activities';

export type PlanningSourceElement = Element & {
  machine_interval_s?: number;
  sample_element_ids?: string[];
  outlier_element_ids?: string[];
};

function scopeKey(row: {
  station_id: string;
  bol_version: number;
  segment_id?: string | null;
}): string {
  return JSON.stringify([row.station_id, row.bol_version, row.segment_id ?? null]);
}

function stationVersionKey(row: { station_id: string; bol_version: number }): string {
  return JSON.stringify([row.station_id, Number(row.bol_version)]);
}

export interface PlanningSourceSegment {
  segment_id: string;
  station_id: string;
  bol_version: number;
  segment_no: number;
  include_in_ct: number | boolean;
  is_active?: number | boolean;
}

export interface PlanningSourceScope {
  segmentNoById: Map<string, number>;
  isAllowed: (row: { station_id: string; bol_version: number; segment_id?: string | null }) => boolean;
}

function validMachineSampleCycles(cycles: CycleObservation[]): Map<string, number> {
  return new Map(cycles
    .filter((cycle) => {
      const status = String(cycle.status ?? 'normal').toLocaleLowerCase();
      const goodQty = Number(cycle.good_qty ?? 1);
      return Number(cycle.include_in_stats) === 1
        && (status === 'normal' || status === 'variant')
        && Number.isInteger(goodQty)
        && goodQty > 0;
    })
    .map((cycle) => [cycle.cycle_id, Number(cycle.good_qty ?? 1)]));
}

function averageMachineInterval(
  action: Element & { sample_element_ids?: string[]; outlier_element_ids?: string[] },
  elements: Element[],
  cycles: CycleObservation[],
): { seconds: number; description: string } | null {
  const sampleIds = new Set(action.sample_element_ids ?? []);
  const outlierIds = new Set(action.outlier_element_ids ?? []);
  const goodQtyByCycle = validMachineSampleCycles(cycles);
  let totalSeconds = 0;
  let totalGoodQty = 0;
  let description = '';

  for (const element of elements) {
    if (!sampleIds.has(element.element_id) || outlierIds.has(element.element_id) || !element.cycle_id) continue;
    const goodQty = goodQtyByCycle.get(element.cycle_id);
    const duration = machineIntervalSeconds(element);
    if (goodQty === undefined || duration === null || duration <= 0) continue;
    totalSeconds += duration;
    totalGoodQty += goodQty;
    if (!description) description = String(element.machine_desc ?? '').trim();
  }

  return totalGoodQty > 0
    ? { seconds: totalSeconds / totalGoodQty, description: description || '设备运行' }
    : null;
}

function machineActorSources(
  elements: Element[],
  cycles: CycleObservation[],
): PlanningSourceElement[] {
  const sampleCycles = cycles
    .filter((cycle) => {
      const status = String(cycle.status ?? 'normal').toLocaleLowerCase();
      const goodQty = Number(cycle.good_qty ?? 1);
      return Number(cycle.include_in_stats) === 1
        && (status === 'normal' || status === 'variant')
        && Number.isInteger(goodQty)
        && goodQty > 0;
    })
    .sort((left, right) => Number(left.cycle_no) - Number(right.cycle_no)
      || Number(left.start_ms) - Number(right.start_ms));
  const representative = sampleCycles.find((cycle) =>
    String(cycle.status ?? 'normal').toLocaleLowerCase() === 'normal') ?? sampleCycles[0];
  if (!representative) return [];

  const actionsByCycle = new Map<string, Map<string, Element[]>>();
  for (const cycle of sampleCycles) {
    const occurrences = new Map<string, number>();
    const actions = elements
      .filter((element) => element.actor_kind === 'machine'
        && element.cycle_id === cycle.cycle_id
        && element.activity_kind !== 'periodic')
      .sort((left, right) => Number(left.start_ms) - Number(right.start_ms) || Number(left.seq) - Number(right.seq));
    const keyed = new Map<string, Element[]>();
    for (const action of actions) {
      const descriptor = `${String(action.type ?? '').trim().toLocaleLowerCase()}|${String(action.desc ?? '').replace(/\s+/g, '').toLocaleLowerCase()}`;
      const occurrence = (occurrences.get(descriptor) ?? 0) + 1;
      occurrences.set(descriptor, occurrence);
      const key = `${descriptor}#${occurrence}`;
      keyed.set(key, [...(keyed.get(key) ?? []), action]);
    }
    actionsByCycle.set(cycle.cycle_id, keyed);
  }

  const representativeActions = actionsByCycle.get(representative.cycle_id);
  if (!representativeActions) return [];
  const qtyByCycle = validMachineSampleCycles(sampleCycles);
  const selected: PlanningSourceElement[] = [];
  for (const [key, actions] of representativeActions) {
    const base = actions.find((element) => Number(element.outlier_flag) !== 1);
    if (!base) continue;
    const samples = sampleCycles
      .flatMap((cycle) => actionsByCycle.get(cycle.cycle_id)?.get(key) ?? [])
      .filter((element) => Number(element.outlier_flag) !== 1 && element.cycle_id);
    let totalSeconds = 0;
    let totalGoodQty = 0;
    for (const element of samples) {
      const quantity = qtyByCycle.get(element.cycle_id!);
      const duration = Number(element.dur_s);
      if (quantity === undefined || !Number.isFinite(duration) || duration <= 0) continue;
      totalSeconds += duration;
      totalGoodQty += quantity;
    }
    if (totalGoodQty === 0) continue;
    selected.push(Object.assign(new Element(), base, {
      machine_interval_s: totalSeconds / totalGoodQty,
      sample_element_ids: samples.map((element) => element.element_id),
      outlier_element_ids: actions.flatMap((element) =>
        Number(element.outlier_flag) === 1 ? [element.element_id] : []),
    }) as PlanningSourceElement);
  }
  return selected;
}

/**
 * 只保留当前任务锁定版本内、纳入工位 CT 的活动作业段数据。
 * 工位已有活动作业段时，未分段的旧要素视为历史残留，不再进入规划来源；
 * 没有作业段时仍保留未分段的旧数据以兼容历史工位。
 */
export function planningSourceScope(segments: PlanningSourceSegment[]): PlanningSourceScope {
  const includedSegments = segments.filter((segment) =>
    (segment.is_active === undefined
      || Number(segment.is_active) === 1 || segment.is_active === true)
    && (Number(segment.include_in_ct) === 1 || segment.include_in_ct === true));
  const includedIds = new Set(includedSegments.map((segment) => segment.segment_id));
  const segmentedScopes = new Set(includedSegments.map(stationVersionKey));
  return {
    segmentNoById: new Map(includedSegments.map((segment) => [
      segment.segment_id,
      Number(segment.segment_no),
    ])),
    isAllowed: (row) => {
      if (segmentedScopes.has(stationVersionKey(row))) {
        return Boolean(row.segment_id) && includedIds.has(row.segment_id!);
      }
      return !row.segment_id;
    },
  };
}

export function selectPlanningSourceElements(
  elements: Element[],
  cycles: CycleObservation[],
  segments?: PlanningSourceSegment[],
): PlanningSourceElement[] {
  const scope = segments ? planningSourceScope(segments) : null;
  const scopedElements = scope ? elements.filter(scope.isAllowed) : elements;
  const scopedCycles = scope ? cycles.filter(scope.isAllowed) : cycles;
  const elementsByScope = new Map<string, Element[]>();
  const cyclesByScope = new Map<string, CycleObservation[]>();
  for (const element of scopedElements) {
    const key = scopeKey(element);
    const scoped = elementsByScope.get(key) ?? [];
    scoped.push(element);
    elementsByScope.set(key, scoped);
  }
  for (const cycle of scopedCycles) {
    const key = scopeKey(cycle);
    const scoped = cyclesByScope.get(key) ?? [];
    scoped.push(cycle);
    cyclesByScope.set(key, scoped);
  }

  const selected: PlanningSourceElement[] = [];
  for (const [key, scopedElementsForScope] of elementsByScope) {
    const scopeCycles = cyclesByScope.get(key) ?? [];
    if (scopeCycles.length === 0) {
      selected.push(...scopedElementsForScope);
      continue;
    }

    const unlinked = scopedElementsForScope.filter((element) =>
      element.activity_kind !== 'periodic' && !element.cycle_id);
    const periodic = scopedElementsForScope.filter((element) => element.activity_kind === 'periodic');
    const cycleActions = scopedElementsForScope.filter((element) =>
      element.activity_kind !== 'periodic' && Boolean(element.cycle_id));
    const aggregated = aggregateCycleElements(cycleActions, scopeCycles);
    selected.push(
      ...unlinked,
      ...periodic,
      ...aggregated.actions
        .filter((action) => action.activity_kind !== 'periodic'
          && action.counts_toward_standard_ct
          && !action.is_cycle_variation)
        .map((action) => {
          const machine = averageMachineInterval(action, cycleActions, scopeCycles);
          return machine
            ? Object.assign(action, {
              machine_desc: machine.description,
              machine_interval_s: machine.seconds,
            })
            : action;
        }),
      ...machineActorSources(cycleActions, scopeCycles),
    );
  }

  const segmentNoById = scope?.segmentNoById ?? new Map<string, number>();
  type SegmentElement = Element & { segment_no: number };
  return selected
    .map((element): SegmentElement => Object.assign(element, {
      segment_no: segmentNoById.get(element.segment_id ?? '') ?? 0,
    }))
    .sort((left, right) => left.segment_no - right.segment_no || Number(left.seq) - Number(right.seq));
}
