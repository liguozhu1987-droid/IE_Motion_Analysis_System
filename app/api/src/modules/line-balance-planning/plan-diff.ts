/**
 * 线平衡方案版本只读对比（P1）。
 *
 * 纯函数：两侧方案的有效作业与分析结果由调用方注入，不访问数据库。
 * 作业跨版本稳定标识：优先 `source_element_id + time_category`（克隆会重建 item_id），
 * 手工新增作业没有来源动作，只能退回 item_id 匹配。
 */
import type { PlanningAnalysis, PlanningIssue } from './planning-engine';

export interface PlanDiffItem {
  item_id: string;
  source_element_id?: string | null;
  description: string;
  station_id: string;
  station_code?: string | null;
  op_code: string;
  station_order: number;
  op_order: number;
  parallel_group?: string | null;
  time_category?: string | null;
  standard_time_s: number;
}

export interface PlanDiffSide {
  plan: {
    plan_id: string;
    plan_name: string;
    version_no: number;
    status: string;
    source_fingerprint?: string | null;
    source_is_current?: boolean;
  };
  items: PlanDiffItem[];
  analysis: PlanningAnalysis;
}

export interface PlanDiffRow {
  key: string;
  description: string;
  item_id: string;
}

export interface PlanDiffMovedRow extends PlanDiffRow {
  before: { station_id: string; station_code: string; op_code: string; station_order: number; op_order: number };
  after: { station_id: string; station_code: string; op_code: string; station_order: number; op_order: number };
}

export interface PlanDiffRetimedRow extends PlanDiffRow {
  before_s: number;
  after_s: number;
  delta_s: number;
}

export interface PlanDiffRegroupedRow extends PlanDiffRow {
  before_group: string | null;
  after_group: string | null;
}

export interface PlanDiffMetric {
  baseline: number | null;
  candidate: number | null;
  delta: number | null;
}

export interface PlanDiffResult {
  baseline: PlanDiffSide['plan'] & { item_count: number };
  candidate: PlanDiffSide['plan'] & { item_count: number };
  same_source: boolean;
  counts: { added: number; removed: number; moved: number; retimed: number; regrouped: number; unchanged: number };
  items: {
    added: PlanDiffRow[];
    removed: PlanDiffRow[];
    moved: PlanDiffMovedRow[];
    retimed: PlanDiffRetimedRow[];
    regrouped: PlanDiffRegroupedRow[];
  };
  metrics: Record<string, PlanDiffMetric>;
  route: { baseline: PlanningIssue[]; candidate: PlanningIssue[] };
}

export const ROUTE_ISSUE_CODES = ['route-stage-order', 'route-anchor-moved'] as const;

const TIME_EPSILON = 0.005;

const itemKey = (item: PlanDiffItem): string => (item.source_element_id
  ? `src:${item.source_element_id}:${item.time_category ?? ''}`
  : `id:${item.item_id}`);

const rowOf = (item: PlanDiffItem): PlanDiffRow => ({
  key: itemKey(item),
  item_id: item.item_id,
  description: item.description,
});

const sideLabel = (item: PlanDiffItem) => ({
  station_id: item.station_id,
  station_code: item.station_code ?? item.station_id,
  op_code: item.op_code,
  station_order: Number(item.station_order),
  op_order: Number(item.op_order),
});

const categorySum = (analysis: PlanningAnalysis, category: string): number => Math.round(
  analysis.station_rows.reduce((sum, row) => sum + (Number(row.category_s?.[category as keyof typeof row.category_s]) || 0), 0) * 100,
) / 100;

const metricPair = (baseline: number | null, candidate: number | null): PlanDiffMetric => ({
  baseline,
  candidate,
  delta: baseline === null || candidate === null ? null : Math.round((candidate - baseline) * 100) / 100,
});

function metricsOf(analysis: PlanningAnalysis) {
  return {
    line_bottleneck_s: Number(analysis.line_bottleneck_s),
    takt_load_pct: analysis.takt_load_pct === null ? null : Number(analysis.takt_load_pct),
    station_balance_rate: Number(analysis.station_balance_rate),
    operator_balance_rate: Number(analysis.operator_balance_rate),
    smoothness_index: Number(analysis.smoothness_index),
    elapsed_s: Number(analysis.elapsed_s),
    station_count: analysis.station_rows.length,
    operator_count: analysis.operator_rows.length,
    work_s: categorySum(analysis, 'work'),
    walk_s: categorySum(analysis, 'walk'),
    wait_s: categorySum(analysis, 'wait'),
    machine_s: categorySum(analysis, 'machine'),
  };
}

function routeIssuesOf(analysis: PlanningAnalysis): PlanningIssue[] {
  return (analysis.issues ?? []).filter((issue) => (ROUTE_ISSUE_CODES as readonly string[]).includes(issue.code));
}

export function diffLineBalancePlans(baseline: PlanDiffSide, candidate: PlanDiffSide): PlanDiffResult {
  const baselineByKey = new Map(baseline.items.map((item) => [itemKey(item), item]));
  const candidateByKey = new Map(candidate.items.map((item) => [itemKey(item), item]));

  const added: PlanDiffRow[] = [];
  const removed: PlanDiffRow[] = [];
  const moved: PlanDiffMovedRow[] = [];
  const retimed: PlanDiffRetimedRow[] = [];
  const regrouped: PlanDiffRegroupedRow[] = [];
  let unchanged = 0;

  for (const [key, after] of candidateByKey) {
    const before = baselineByKey.get(key);
    if (!before) {
      added.push(rowOf(after));
      continue;
    }
    let changed = false;
    const positionChanged = before.station_id !== after.station_id
      || before.op_code !== after.op_code
      || Number(before.station_order) !== Number(after.station_order)
      || Number(before.op_order) !== Number(after.op_order);
    if (positionChanged) {
      moved.push({ ...rowOf(after), before: sideLabel(before), after: sideLabel(after) });
      changed = true;
    }
    const beforeSeconds = Number(before.standard_time_s);
    const afterSeconds = Number(after.standard_time_s);
    if (Math.abs(afterSeconds - beforeSeconds) > TIME_EPSILON) {
      retimed.push({
        ...rowOf(after),
        before_s: beforeSeconds,
        after_s: afterSeconds,
        delta_s: Math.round((afterSeconds - beforeSeconds) * 100) / 100,
      });
      changed = true;
    }
    const beforeGroup = before.parallel_group ?? null;
    const afterGroup = after.parallel_group ?? null;
    if (beforeGroup !== afterGroup) {
      regrouped.push({ ...rowOf(after), before_group: beforeGroup, after_group: afterGroup });
      changed = true;
    }
    if (!changed) unchanged += 1;
  }

  for (const [key, before] of baselineByKey) {
    if (!candidateByKey.has(key)) removed.push(rowOf(before));
  }

  const baseMetrics = metricsOf(baseline.analysis);
  const nextMetrics = metricsOf(candidate.analysis);
  const metrics = Object.fromEntries(Object.keys(baseMetrics).map((name) => [
    name,
    metricPair(
      baseMetrics[name as keyof typeof baseMetrics] as number | null,
      nextMetrics[name as keyof typeof nextMetrics] as number | null,
    ),
  ])) as Record<string, PlanDiffMetric>;

  return {
    baseline: { ...baseline.plan, item_count: baseline.items.length },
    candidate: { ...candidate.plan, item_count: candidate.items.length },
    same_source: (baseline.plan.source_fingerprint ?? null) === (candidate.plan.source_fingerprint ?? null),
    counts: {
      added: added.length,
      removed: removed.length,
      moved: moved.length,
      retimed: retimed.length,
      regrouped: regrouped.length,
      unchanged,
    },
    items: { added, removed, moved, retimed, regrouped },
    metrics,
    route: { baseline: routeIssuesOf(baseline.analysis), candidate: routeIssuesOf(candidate.analysis) },
  };
}
