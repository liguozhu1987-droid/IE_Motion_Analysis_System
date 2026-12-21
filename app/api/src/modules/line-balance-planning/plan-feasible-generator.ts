/**
 * 线平衡可行域生成（B 批，确定性）。
 *
 * 纯函数：LPT 贪心 + 有界局部改进，确定性 tie-break，不依赖 LLM、不访问数据库。
 * 主场景固定工位数（不增站），节拍优先场景按理论下界推导最少工位数。
 * 产出三个候选：balance-first / takt-first / minimal-change。
 */
import type { PlanningAnalysis, PlanningItem, PlanningOperator, PlanningStation } from './planning-engine';
import { analyzeLineBalancePlan } from './planning-engine';

export type CandidateKey = 'balance-first' | 'takt-first' | 'minimal-change';

export interface FeasibleGenerationInput {
  stations: PlanningStation[];
  operators: PlanningOperator[];
  items: PlanningItem[];
  takt_s: number | null;
  /** 作业稳定键 → 来源阶段（来源工位 seq_no）；缺省按 0 处理 */
  stages: Record<string, number>;
  /** 锚定作业的稳定键：必须留在基线工位 */
  anchored_item_keys?: string[];
  /** 作业稳定键 → 基线工位 */
  baseline_station_by_key: Record<string, string>;
  mode?: 'fixed_stations' | 'fixed_takt';
  /** 主场景工位数；缺省取 stations.length */
  station_count?: number;
  max_iterations?: number;
}

export interface CandidatePlacement {
  item_key: string;
  station_id: string;
  station_order: number;
  op_order: number;
  parallel_group: string | null;
}

export interface FeasibleCandidate {
  candidate_key: CandidateKey;
  label: string;
  feasible: boolean;
  reason_code: string | null;
  reason: string | null;
  station_count: number;
  lower_bound_s: number;
  bottleneck_s: number | null;
  smoothness_index: number | null;
  changed_item_count: number;
  assignment: CandidatePlacement[];
  analysis: PlanningAnalysis | null;
}

export interface FeasibleGenerationResult {
  feasible: boolean;
  lower_bound_s: number;
  candidates: FeasibleCandidate[];
}

interface Block {
  key: string;
  stage: number;
  load: number;
  item_keys: string[];
  baseline_station: string;
  anchor_station: string | null;
}

interface StationState {
  station_id: string;
  seq_no: number;
  load: number;
}

const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;
const TOLERANCE_S = 0.01;
const MAX_STATIONS = 60;

const itemLoad = (item: PlanningItem): number => {
  const seconds = Number(item.standard_time_s);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  if (item.station_operation_mode === 'machine_only') return item.time_category === 'machine' ? seconds : 0;
  return item.time_category === 'work' || item.time_category === 'walk' || item.time_category === 'wait'
    ? seconds
    : 0;
};

function keyOf(item: PlanningItem): string {
  const source = (item as PlanningItem & { source_element_id?: string | null }).source_element_id;
  return source ? `src:${source}:${item.time_category ?? ''}` : `id:${item.item_id}`;
}

function buildBlocks(input: FeasibleGenerationInput, itemKeys: Map<PlanningItem, string>): Block[] {
  const anchored = new Set(input.anchored_item_keys ?? []);
  const grouped = new Map<string, { items: PlanningItem[]; keys: string[]; baselineStation: string }>();
  for (const item of input.items) {
    const itemKey = itemKeys.get(item)!;
    const baselineStation = input.baseline_station_by_key[itemKey] ?? item.station_id;
    const group = item.parallel_group ? `${baselineStation}\u0000${item.parallel_group}` : `item\u0000${itemKey}`;
    const entry = grouped.get(group) ?? { items: [], keys: [], baselineStation };
    entry.items.push(item);
    entry.keys.push(itemKey);
    grouped.set(group, entry);
  }
  const blocks: Block[] = [];
  for (const [groupKey, entry] of grouped) {
    const stage = Math.min(...entry.items.map((item) => Number(input.stages[itemKeys.get(item)!] ?? 0)));
    const anchor = entry.keys.some((key) => anchored.has(key)) ? entry.baselineStation : null;
    blocks.push({
      key: groupKey,
      stage: Number.isFinite(stage) ? stage : 0,
      load: round2(Math.max(...entry.items.map(itemLoad))),
      item_keys: entry.keys,
      baseline_station: entry.baselineStation,
      anchor_station: anchor,
    });
  }
  return blocks.sort((a, b) => a.stage - b.stage || b.load - a.load || a.key.localeCompare(b.key));
}

/** 阶段单调性：任意前阶段作业所在工位不得晚于后阶段作业。 */
function isValidRoute(blocks: Block[], chosen: Map<string, number>): boolean {
  const byStage = new Map<number, number[]>();
  for (const block of blocks) {
    const index = chosen.get(block.key);
    if (index === undefined) return false;
    byStage.set(block.stage, [...(byStage.get(block.stage) ?? []), index]);
  }
  const stages = [...byStage.keys()].sort((a, b) => a - b);
  for (let index = 1; index < stages.length; index += 1) {
    const previousMax = Math.max(...(byStage.get(stages[index - 1]) ?? [0]));
    const currentMin = Math.min(...(byStage.get(stages[index]) ?? [0]));
    if (previousMax > currentMin) return false;
  }
  return true;
}

function assign(
  blocks: Block[],
  stationStates: StationState[],
  maxShift: number | null,
): Map<string, number> | null {
  const indexByStation = new Map(stationStates.map((row, index) => [row.station_id, index]));
  const loads = stationStates.map((row) => row.load);
  const chosen = new Map<string, number>();
  const stages = [...new Set(blocks.map((row) => row.stage))].sort((a, b) => a - b);
  let floor = 0;
  for (let index = 0; index < stages.length; index += 1) {
    const stageBlocks = blocks.filter((row) => row.stage === stages[index]);
    const anchorIndexes = stageBlocks
      .filter((row) => row.anchor_station)
      .map((row) => indexByStation.get(row.anchor_station!) ?? -1);
    if (anchorIndexes.some((anchorIndex) => anchorIndex < 0 || anchorIndex < floor)) return null;
    // 为后续每个阶段至少保留一个工位；不足时允许相邻阶段共用边界工位。
    const reserve = stages.length - index - 1;
    const available = stationStates.length - floor - reserve;
    let end = Math.min(stationStates.length - 1, floor + Math.max(1, available) - 1);
    if (anchorIndexes.length > 0) end = Math.max(end, ...anchorIndexes);
    if (end < floor) return null;
    for (const block of stageBlocks) {
      if (block.anchor_station) {
        const anchorIndex = indexByStation.get(block.anchor_station)!;
        chosen.set(block.key, anchorIndex);
        loads[anchorIndex] = round2(loads[anchorIndex] + block.load);
        continue;
      }
      const baselineIndex = indexByStation.get(block.baseline_station);
      let candidates = Array.from({ length: end - floor + 1 }, (_, offset) => floor + offset);
      if (maxShift !== null && baselineIndex !== undefined) {
        const near = candidates.filter((candidate) => Math.abs(candidate - baselineIndex) <= maxShift);
        if (near.length > 0) candidates = near;
      }
      let best = candidates[0];
      for (const candidate of candidates) {
        if (loads[candidate] < loads[best] - 1e-9) best = candidate;
        else if (Math.abs(loads[candidate] - loads[best]) <= 1e-9
          && maxShift !== null && baselineIndex !== undefined && candidate === baselineIndex) best = candidate;
      }
      chosen.set(block.key, best);
      loads[best] = round2(loads[best] + block.load);
    }
    floor = end;
  }
  return chosen;
}

function metrics(loads: number[]): { bottleneck: number; sx: number } {
  const bottleneck = round2(Math.max(0, ...loads));
  const sx = bottleneck > 0
    ? round2(Math.sqrt(loads.reduce((sum, load) => sum + (bottleneck - load) ** 2, 0)))
    : 0;
  return { bottleneck, sx };
}

function improve(
  blocks: Block[],
  stationStates: StationState[],
  chosen: Map<string, number>,
  maxIterations: number,
  changedWeight: number,
  baselineIndexByBlock: Map<string, number>,
  changeFirst: boolean,
): Map<string, number> {
  const changedCount = (assignment: Map<string, number>): number => blocks
    .filter((block) => baselineIndexByBlock.has(block.key) && assignment.get(block.key) !== baselineIndexByBlock.get(block.key))
    .length;
  const score = (assignment: Map<string, number>) => {
    const loads = stationStates.map(() => 0);
    for (const block of blocks) loads[assignment.get(block.key)!] = round2(loads[assignment.get(block.key)!] + block.load);
    const { bottleneck, sx } = metrics(loads);
    const changed = changedCount(assignment) * changedWeight;
    return (changeFirst ? [changed, bottleneck, sx] : [bottleneck, sx, changed]) as [number, number, number];
  };
  const better = (a: [number, number, number], b: [number, number, number]): boolean => (
    a[0] < b[0] - 1e-9
    || (Math.abs(a[0] - b[0]) <= 1e-9 && (a[1] < b[1] - 1e-9
      || (Math.abs(a[1] - b[1]) <= 1e-9 && a[2] < b[2] - 1e-9)))
  );
  let current = new Map(chosen);
  let currentScore = score(current);
  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    let improved = false;
    for (const block of blocks) {
      if (block.anchor_station) continue;
      const from = current.get(block.key)!;
      for (let target = 0; target < stationStates.length; target += 1) {
        if (target === from) continue;
        const candidate = new Map(current);
        candidate.set(block.key, target);
        if (!isValidRoute(blocks, candidate)) continue;
        const candidateScore = score(candidate);
        if (!better(candidateScore, currentScore)) continue;
        current = candidate;
        currentScore = candidateScore;
        improved = true;
        break;
      }
      if (improved) break;
    }
    if (!improved) break;
  }
  return current;
}

function placeItems(
  input: FeasibleGenerationInput,
  blocks: Block[],
  stationStates: StationState[],
  chosen: Map<string, number>,
  itemKeys: Map<PlanningItem, string>,
): CandidatePlacement[] {
  const perStation = new Map<number, Block[]>();
  for (const block of blocks) {
    const index = chosen.get(block.key)!;
    perStation.set(index, [...(perStation.get(index) ?? []), block]);
  }
  const placements: CandidatePlacement[] = [];
  for (const [index, rows] of [...perStation.entries()].sort((a, b) => a[0] - b[0])) {
    let stationOrder = 0;
    for (const block of rows.sort((a, b) => a.stage - b.stage || a.key.localeCompare(b.key))) {
      stationOrder += 1;
      for (const item of input.items.filter((row) => block.item_keys.includes(itemKeys.get(row)!))) {
        placements.push({
          item_key: itemKeys.get(item)!,
          station_id: stationStates[index].station_id,
          station_order: stationOrder,
          op_order: Number(item.op_order),
          parallel_group: item.parallel_group ?? null,
        });
      }
    }
  }
  return placements;
}

function applyPlacements(items: PlanningItem[], placements: CandidatePlacement[]): PlanningItem[] {
  const byKey = new Map(placements.map((row) => [row.item_key, row]));
  return items.map((item) => {
    const placement = byKey.get(keyOf(item));
    if (!placement) return item;
    return {
      ...item,
      station_id: placement.station_id,
      station_order: placement.station_order,
      op_order: placement.op_order,
      parallel_group: placement.parallel_group,
    };
  });
}

function buildCandidate(
  input: FeasibleGenerationInput,
  blocks: Block[],
  stationStates: StationState[],
  chosen: Map<string, number>,
  itemKeys: Map<PlanningItem, string>,
  candidateKey: CandidateKey,
  label: string,
  lowerBound: number,
  mode: 'fixed_stations' | 'fixed_takt',
): FeasibleCandidate {
  const placements = placeItems(input, blocks, stationStates, chosen, itemKeys);
  const analysis = analyzeLineBalancePlan(
    input.stations,
    input.operators,
    applyPlacements(input.items, placements),
    input.takt_s,
  );
  const bottleneck = analysis.line_bottleneck_s;
  const takt = Number(input.takt_s);
  const taktValid = Number.isFinite(takt) && takt > 0;
  let feasible = true;
  let reasonCode: string | null = null;
  let reason: string | null = null;
  if (mode === 'fixed_takt' && !taktValid) {
    feasible = false;
    reasonCode = 'takt_missing';
    reason = '固定节拍模式缺少有效 Takt，无法推导最少工位数';
  } else if (taktValid && lowerBound > takt + TOLERANCE_S) {
    feasible = false;
    reasonCode = blocks.some((block) => block.load > takt + TOLERANCE_S) ? 'takt_below_node_time' : 'takt_below_lower_bound';
    reason = `理论下界 ${lowerBound} 秒超过 Takt ${round2(takt)} 秒`;
  } else if (taktValid && bottleneck > takt + TOLERANCE_S) {
    feasible = false;
    reasonCode = 'takt_not_met';
    reason = `启发式结果瓶颈 ${bottleneck} 秒仍超过 Takt ${round2(takt)} 秒`;
  }
  return {
    candidate_key: candidateKey,
    label,
    feasible,
    reason_code: reasonCode,
    reason,
    station_count: stationStates.length,
    lower_bound_s: lowerBound,
    bottleneck_s: round2(bottleneck),
    smoothness_index: analysis.smoothness_index,
    changed_item_count: placements.filter((row) => (
      input.baseline_station_by_key[row.item_key] ?? row.station_id
    ) !== row.station_id).length,
    assignment: placements,
    analysis,
  };
}

export function generateFeasibleCandidates(input: FeasibleGenerationInput): FeasibleGenerationResult {
  const stations = [...input.stations].sort((a, b) => Number(a.seq_no) - Number(b.seq_no)
    || a.station_id.localeCompare(b.station_id));
  if (stations.length === 0 || input.items.length === 0) {
    return { feasible: false, lower_bound_s: 0, candidates: [] };
  }
  const itemKeys = new Map<PlanningItem, string>();
  for (const item of input.items) itemKeys.set(item, keyOf(item));
  const blocks = buildBlocks(input, itemKeys);
  const totalLoad = round2(blocks.reduce((sum, block) => sum + block.load, 0));
  const maxBlock = round2(Math.max(...blocks.map((block) => block.load)));
  const fixedCount = Math.min(MAX_STATIONS, Math.max(1, input.station_count ?? stations.length));
  const takt = Number(input.takt_s);
  const taktValid = Number.isFinite(takt) && takt > 0;
  const taktCount = taktValid ? Math.max(1, Math.ceil(totalLoad / takt)) : fixedCount;
  if (taktCount > stations.length) {
    const lowerBound = round2(Math.max(maxBlock, totalLoad / taktCount));
    return {
      feasible: false,
      lower_bound_s: lowerBound,
      candidates: [{
        candidate_key: 'takt-first',
        label: '节拍优先',
        feasible: false,
        reason_code: 'station_capacity_exceeded',
        reason: `满足 Takt 需要 ${taktCount} 个工位，超过现有工位数 ${stations.length}`,
        station_count: taktCount,
        lower_bound_s: lowerBound,
        bottleneck_s: null,
        smoothness_index: null,
        changed_item_count: 0,
        assignment: [],
        analysis: null,
      }],
    };
  }

  const baselineIndex = new Map(blocks.map((block) => {
    const index = stations.findIndex((row) => row.station_id === block.baseline_station);
    return [block.key, index] as [string, number];
  }));

  const build = (
    candidateKey: CandidateKey,
    label: string,
    count: number,
    maxShift: number | null,
    changedWeight: number,
    changeFirst: boolean,
    mode: 'fixed_stations' | 'fixed_takt',
  ): FeasibleCandidate => {
    const stationStates: StationState[] = stations.slice(0, count).map((row) => ({
      station_id: row.station_id,
      seq_no: Number(row.seq_no),
      load: 0,
    }));
    const lowerBound = round2(Math.max(maxBlock, totalLoad / count));
    const assigned = assign(blocks, stationStates, maxShift);
    if (!assigned) {
      return {
        candidate_key: candidateKey,
        label,
        feasible: false,
        reason_code: 'route_window_blocked',
        reason: '锚点或阶段顺序导致无可行分配',
        station_count: count,
        lower_bound_s: lowerBound,
        bottleneck_s: null,
        smoothness_index: null,
        changed_item_count: 0,
        assignment: [],
        analysis: null,
      };
    }
    const improved = improve(
      blocks, stationStates, assigned, input.max_iterations ?? 200, changedWeight, baselineIndex, changeFirst,
    );
    // 用改进后的分配重算工位负载，保证与引擎结果一致。
    const loads = stationStates.map(() => 0);
    for (const block of blocks) {
      const index = improved.get(block.key)!;
      loads[index] = round2(loads[index] + block.load);
    }
    const states = stationStates.map((row, index) => ({ ...row, load: loads[index] }));
    return buildCandidate(input, blocks, states, improved, itemKeys, candidateKey, label, lowerBound, mode);
  };

  const candidates = [
    build('balance-first', '平衡优先', fixedCount, null, 1, false, 'fixed_stations'),
    build('takt-first', '节拍优先', taktValid ? taktCount : fixedCount, null, 1, false, 'fixed_takt'),
    build('minimal-change', '改动最小', fixedCount, 1, 1000, true, 'fixed_stations'),
  ];
  return {
    feasible: candidates.some((row) => row.feasible),
    lower_bound_s: round2(Math.max(maxBlock, totalLoad / fixedCount)),
    candidates,
  };
}
