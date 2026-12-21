import type { PlanTimeCategory, PlanWaitMode } from '../../entities/line-balance-plan-item.entity';
import type { TaskStationOperationMode } from '../../entities/task-station.entity';

export interface PlanningStation {
  station_id: string;
  station_code: string;
  station_name: string;
  seq_no: number;
  operation_mode?: TaskStationOperationMode;
}

export interface PlanningOperator {
  op_code: string;
  seq_no: number;
  label: string | null;
}

export interface PlanningItem {
  item_id: string;
  station_id: string;
  op_code: string;
  time_category: PlanTimeCategory | null;
  standard_time_s: number;
  station_order: number;
  op_order: number;
  parallel_group: string | null;
  wait_mode: PlanWaitMode | null;
  walk_from_station_id?: string | null;
  walk_to_station_id?: string | null;
  operator_required: number;
  source_actor_kind?: 'person' | 'machine' | null;
  station_operation_mode?: TaskStationOperationMode;
}

export interface PlanningIssue {
  code: string;
  item_ids: string[];
  message: string;
}

export interface PlanningDependency {
  predecessor_item_id: string;
  successor_item_id: string;
}

export interface PlanningAnalysis {
  station_rows: {
    station_id: string;
    station_code: string;
    station_name: string;
    ct_s: number;
    labor_content_s: number;
    category_s: Record<PlanTimeCategory, number>;
    is_bottleneck: boolean;
  }[];
  operator_rows: {
    op_code: string;
    label: string | null;
    workload_s: number;
    category_s: Record<PlanTimeCategory, number>;
    is_bottleneck: boolean;
  }[];
  line_bottleneck_s: number;
  takt_s: number | null;
  takt_load_pct: number | null;
  station_balance_rate: number;
  operator_balance_rate: number;
  /** 平滑指数 SX = √Σ(工位最大 CT − 各工位 CT)²，基于 station_rows[].ct_s，越小越均衡 */
  smoothness_index: number;
  timeline: { item_id: string; start_s: number; end_s: number }[];
  elapsed_s: number;
  issues: PlanningIssue[];
}

const CATEGORIES: PlanTimeCategory[] = ['work', 'machine', 'walk', 'wait'];
const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const emptyBuckets = (): Record<PlanTimeCategory, number> => ({ work: 0, machine: 0, walk: 0, wait: 0 });

export function isOperatorTime(item: Pick<
  PlanningItem,
  'time_category' | 'wait_mode' | 'operator_required' | 'station_operation_mode'
>): boolean {
  if (item.station_operation_mode === 'machine_only') return false;
  if (item.time_category === 'work' || item.time_category === 'walk') return true;
  if (item.time_category === 'wait') return item.wait_mode === 'must_attend';
  return item.time_category === 'machine' && Number(item.operator_required) === 1;
}

type PlanningDependencyItem = Pick<
  PlanningItem,
  'item_id' | 'station_id' | 'station_order' | 'op_code' | 'op_order'
> & Pick<PlanningItem, 'station_operation_mode'>;

export function buildPlanningDependencies(
  items: PlanningDependencyItem[],
): PlanningDependency[] {
  const pairs = new Set<string>();
  const addSequence = (rows: PlanningDependencyItem[], orderKey: 'station_order' | 'op_order') => {
    const grouped = new Map<number, PlanningDependencyItem[]>();
    for (const row of rows) grouped.set(row[orderKey], [...(grouped.get(row[orderKey]) ?? []), row]);
    const ordered = [...grouped.entries()].sort((a, b) => a[0] - b[0]);
    for (let index = 1; index < ordered.length; index += 1) {
      for (const previous of ordered[index - 1][1]) {
        for (const next of ordered[index][1]) pairs.add(`${previous.item_id}\u0000${next.item_id}`);
      }
    }
  };
  const byStation = new Map<string, PlanningDependencyItem[]>();
  const byOperator = new Map<string, PlanningDependencyItem[]>();
  for (const item of items) {
    byStation.set(item.station_id, [...(byStation.get(item.station_id) ?? []), item]);
    if (item.station_operation_mode !== 'machine_only' && item.op_code.trim()) {
      byOperator.set(item.op_code, [...(byOperator.get(item.op_code) ?? []), item]);
    }
  }
  for (const rows of byStation.values()) addSequence(rows, 'station_order');
  for (const rows of byOperator.values()) addSequence(rows, 'op_order');
  return [...pairs].map((pair) => {
    const [predecessor_item_id, successor_item_id] = pair.split('\u0000');
    return { predecessor_item_id, successor_item_id };
  });
}

export function analyzeLineBalancePlan(
  stations: PlanningStation[],
  operators: PlanningOperator[],
  items: PlanningItem[],
  taktValue: number | null,
  dependencies: PlanningDependency[] = buildPlanningDependencies(items),
): PlanningAnalysis {
  const issues: PlanningIssue[] = [];
  const addIssue = (code: string, rows: PlanningItem[], message: string) => {
    issues.push({ code, item_ids: rows.map((row) => row.item_id), message });
  };
  const byStationStep = new Map<string, PlanningItem[]>();
  const byOperatorStep = new Map<string, PlanningItem[]>();

  for (const item of items) {
    const time = Number(item.standard_time_s);
    if (!Number.isFinite(time) || time <= 0) {
      addIssue('invalid-time', [item], `「${item.item_id}」的计划标准时间必须大于 0 秒。`);
    }
    if (!CATEGORIES.includes(item.time_category as PlanTimeCategory)) {
      addIssue('unclassified', [item], `「${item.item_id}」尚未分类为 Work、Machine、Walk 或 Wait。`);
    }
    if (item.time_category === 'wait' && item.wait_mode !== 'must_attend' && item.wait_mode !== 'free_to_leave') {
      addIssue('wait-mode-required', [item], `「${item.item_id}」的等待必须选择“必须守候”或“可离岗”。`);
    }
    if (item.time_category === 'walk' && (!item.walk_from_station_id || !item.walk_to_station_id)) {
      addIssue('walk-route-required', [item], `「${item.item_id}」的走动必须指定起点与终点工位。`);
    }
    if (item.station_operation_mode === 'machine_only' && item.time_category !== 'machine') {
      addIssue('machine-only-requires-machine-time', [item], `纯设备工位「${item.item_id}」只能包含 Machine 作业。`);
    }
    if (item.station_operation_mode === 'machine_only' && Number(item.operator_required) === 1) {
      addIssue('machine-only-operator-assignment', [item], `纯设备作业「${item.item_id}」不能分配给 OP 或要求人员看守。`);
    }
    if (!stations.some((station) => station.station_id === item.station_id)) {
      addIssue('unknown-station', [item], `「${item.item_id}」关联的工位不在当前方案任务内。`);
    }
    if (isOperatorTime(item) && !operators.some((operator) => operator.op_code === item.op_code)) {
      addIssue('unknown-operator', [item], `「${item.item_id}」关联的 OP 不在当前方案内。`);
    }
    const stationKey = `${item.station_id}\u0000${item.station_order}`;
    byStationStep.set(stationKey, [...(byStationStep.get(stationKey) ?? []), item]);
    if (item.station_operation_mode !== 'machine_only' && item.op_code.trim()) {
      const operatorKey = `${item.op_code}\u0000${item.op_order}`;
      byOperatorStep.set(operatorKey, [...(byOperatorStep.get(operatorKey) ?? []), item]);
    }
  }

  for (const rows of byStationStep.values()) {
    if (rows.length < 2) continue;
    const groups = new Set(rows.map((row) => row.parallel_group).filter(Boolean));
    if (groups.size !== 1 || rows.some((row) => !row.parallel_group)) {
      addIssue('station-order-collision', rows, '同一工位的相同顺序号只能用于一个明确的并行组。');
      continue;
    }
    const opCounts = new Map<string, PlanningItem[]>();
    for (const row of rows) opCounts.set(row.op_code, [...(opCounts.get(row.op_code) ?? []), row]);
    for (const opRows of opCounts.values()) {
      if (opRows.length > 1 && opRows.some(isOperatorTime)) {
        addIssue('operator-parallel-conflict', opRows, '同一 OP 不能在同一并行阶段执行多项需要人员的作业。');
      }
    }
    const machineRows = rows.filter((row) => row.time_category === 'machine');
    if (machineRows.length > 1) {
      addIssue('machine-parallel-conflict', machineRows, '首期按每工位一个设备资源计算；同一并行阶段不能安排多项机器作业。');
    }
  }

  for (const rows of byOperatorStep.values()) {
    if (rows.length < 2) continue;
    const groups = new Set(rows.map((row) => row.parallel_group).filter(Boolean));
    if (groups.size !== 1 || rows.some((row) => !row.parallel_group)) {
      addIssue('operator-order-collision', rows, '同一 OP 的相同顺序号只能用于一个明确的并行组。');
    }
    if (rows.filter(isOperatorTime).length > 1) {
      addIssue('operator-parallel-conflict', rows, '同一 OP 不能在同一并行阶段执行多项需要人员的作业。');
    }
  }

  const itemById = new Map(items.map((item) => [item.item_id, item]));
  const outgoing = new Map<string, string[]>();
  const indegree = new Map(items.map((item) => [item.item_id, 0]));
  for (const edge of dependencies) {
    if (!itemById.has(edge.predecessor_item_id) || !itemById.has(edge.successor_item_id)) continue;
    outgoing.set(edge.predecessor_item_id, [...(outgoing.get(edge.predecessor_item_id) ?? []), edge.successor_item_id]);
    indegree.set(edge.successor_item_id, (indegree.get(edge.successor_item_id) ?? 0) + 1);
  }
  const ready = [...indegree.entries()].filter(([, count]) => count === 0).map(([id]) => id);
  const startById = new Map<string, number>();
  const endById = new Map<string, number>();
  let visited = 0;
  while (ready.length > 0) {
    const itemId = ready.shift()!;
    const item = itemById.get(itemId)!;
    const start = startById.get(itemId) ?? 0;
    const rawDuration = Number(item.standard_time_s);
    const duration = Number.isFinite(rawDuration) ? Math.max(0, rawDuration) : 0;
    const end = start + duration;
    endById.set(itemId, end);
    visited += 1;
    for (const successorId of outgoing.get(itemId) ?? []) {
      startById.set(successorId, Math.max(startById.get(successorId) ?? 0, end));
      const count = (indegree.get(successorId) ?? 0) - 1;
      indegree.set(successorId, count);
      if (count === 0) ready.push(successorId);
    }
  }
  const timeline = visited === items.length
    ? items.map((item) => ({
      item_id: item.item_id,
      start_s: round2(startById.get(item.item_id) ?? 0),
      end_s: round2(endById.get(item.item_id) ?? 0),
    })).sort((a, b) => a.start_s - b.start_s || a.end_s - b.end_s || a.item_id.localeCompare(b.item_id))
    : [];
  if (visited !== items.length) {
    issues.push({
      code: 'dependency-cycle',
      item_ids: [...indegree.entries()].filter(([, count]) => count > 0).map(([id]) => id),
      message: '工位顺序与 OP 顺序形成循环依赖，无法生成有效时间轴。',
    });
  }

  const stationRows = stations.map((station) => {
    const stationItems = items.filter((item) => item.station_id === station.station_id);
    const steps = new Map<number, PlanningItem[]>();
    for (const item of stationItems) steps.set(item.station_order, [...(steps.get(item.station_order) ?? []), item]);
    const categoryS = emptyBuckets();
    let ct = 0;
    let labor = 0;
    for (const rows of steps.values()) {
      const byOp = new Map<string, number>();
      let otherDuration = 0;
      let independentMachineDuration = 0;
      for (const row of rows) {
        const time = Math.max(0, Number(row.standard_time_s) || 0);
        const category = row.time_category;
        if (category) categoryS[category] += time;
        if (isOperatorTime(row)) {
          labor += time;
          byOp.set(row.op_code, (byOp.get(row.op_code) ?? 0) + time);
        }
        if (category === 'machine' && station.operation_mode === 'machine_only') {
          independentMachineDuration = Math.max(independentMachineDuration, time);
        }
        if (category !== 'machine' && station.operation_mode !== 'machine_only') {
          otherDuration = Math.max(otherDuration, time);
        }
      }
      ct += station.operation_mode === 'machine_only'
        ? independentMachineDuration
        : Math.max(0, ...byOp.values(), otherDuration);
    }
    return {
      station_id: station.station_id,
      station_code: station.station_code,
      station_name: station.station_name,
      ct_s: round2(ct),
      labor_content_s: round2(labor),
      category_s: Object.fromEntries(CATEGORIES.map((category) => [category, round2(categoryS[category])])) as Record<PlanTimeCategory, number>,
      is_bottleneck: false,
    };
  });

  const operatorRows = operators.map((operator) => {
    const opItems = items.filter((item) => item.op_code === operator.op_code);
    const steps = new Map<number, PlanningItem[]>();
    for (const item of opItems) steps.set(item.op_order, [...(steps.get(item.op_order) ?? []), item]);
    const categoryS = emptyBuckets();
    let workload = 0;
    for (const rows of steps.values()) {
      for (const row of rows) {
        if (!isOperatorTime(row)) continue;
        const time = Math.max(0, Number(row.standard_time_s) || 0);
        workload += time;
        if (row.time_category) categoryS[row.time_category] += time;
      }
    }
    return {
      op_code: operator.op_code,
      label: operator.label,
      workload_s: round2(workload),
      category_s: Object.fromEntries(CATEGORIES.map((category) => [category, round2(categoryS[category])])) as Record<PlanTimeCategory, number>,
      is_bottleneck: false,
    };
  });

  const lineBottleneck = round2(Math.max(
    0,
    ...stationRows.map((row) => row.ct_s),
    ...operatorRows.map((row) => row.workload_s),
  ));
  for (const row of stationRows) row.is_bottleneck = lineBottleneck > 0 && Math.abs(row.ct_s - lineBottleneck) < 0.01;
  for (const row of operatorRows) row.is_bottleneck = lineBottleneck > 0 && Math.abs(row.workload_s - lineBottleneck) < 0.01;

  const takt = Number(taktValue);
  const validTakt = Number.isFinite(takt) && takt > 0 ? round2(takt) : null;
  const stationBalanceRate = lineBottleneck > 0 && stationRows.length > 0
    ? round2((stationRows.reduce((sum, row) => sum + row.ct_s, 0) / (stationRows.length * lineBottleneck)) * 100)
    : 0;
  const operatorBalanceRate = lineBottleneck > 0 && operatorRows.length > 0
    ? round2((operatorRows.reduce((sum, row) => sum + row.workload_s, 0) / (operatorRows.length * lineBottleneck)) * 100)
    : 0;
  // 平滑指数按 SALBP 定义：C 取工位最大 CT（不含人员负荷），衡量工位负荷离散度；0 表示各工位完全一致。
  const stationMax = round2(Math.max(0, ...stationRows.map((row) => row.ct_s)));
  const smoothnessIndex = stationMax > 0 && stationRows.length > 0
    ? round2(Math.sqrt(stationRows.reduce((sum, row) => sum + (stationMax - row.ct_s) ** 2, 0)))
    : 0;

  return {
    station_rows: stationRows,
    operator_rows: operatorRows,
    line_bottleneck_s: lineBottleneck,
    takt_s: validTakt,
    takt_load_pct: validTakt && lineBottleneck > 0 ? round2((lineBottleneck / validTakt) * 100) : null,
    station_balance_rate: stationBalanceRate,
    operator_balance_rate: operatorBalanceRate,
    smoothness_index: smoothnessIndex,
    timeline,
    elapsed_s: round2(Math.max(0, ...timeline.map((row) => row.end_s))),
    issues,
  };
}
