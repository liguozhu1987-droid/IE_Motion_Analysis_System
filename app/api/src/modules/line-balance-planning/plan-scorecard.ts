/**
 * 线平衡方案评分卡（C 批）。
 *
 * 纯函数：指标全部取自 `analyzeLineBalancePlan()` 的同源分析结果。
 * 硬门禁不通过时总分为 0；否则按 瓶颈35 / Takt20 / SX20 / 平衡率15 / 改动成本10 加权。
 * `reference_total` 是"基线对比基线、零改动"的参照分，用于识别 objective-regression。
 */
import type { PlanningAnalysis } from './planning-engine';

export const SCORECARD_WEIGHTS = {
  bottleneck: 35,
  takt: 20,
  smoothness: 20,
  balance: 15,
  change_cost: 10,
} as const;

export interface ScorecardInput {
  baseline: PlanningAnalysis;
  candidate: PlanningAnalysis;
  changed_item_count: number;
  gate: { passed: boolean; codes: string[] };
}

export interface ScorecardDimension {
  score: number;
  weight: number;
  baseline_value: number | null;
  candidate_value: number | null;
}

export interface Scorecard {
  total: number;
  reference_total: number;
  passed_gate: boolean;
  gate_codes: string[];
  dimensions: Record<keyof typeof SCORECARD_WEIGHTS, ScorecardDimension>;
  metrics: {
    bottleneck: { baseline: number; candidate: number; delta: number };
    smoothness: { baseline: number; candidate: number; delta: number };
    balance: { baseline: number; candidate: number; delta: number };
    takt_load_pct: { baseline: number | null; candidate: number | null; delta: number | null };
    changed_item_count: number;
  };
}

const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

const improvementScore = (baseline: number, candidate: number): number => {
  if (baseline <= 0) return candidate <= 0 ? 50 : 0;
  return clamp(((baseline - candidate) / baseline) * 50 + 50, 0, 100);
};

const growthScore = (baseline: number, candidate: number): number => {
  if (baseline <= 0) return candidate > 0 ? 100 : 50;
  return clamp(((candidate - baseline) / baseline) * 50 + 50, 0, 100);
};

const taktScore = (baseline: PlanningAnalysis, candidate: PlanningAnalysis): number => {
  if (candidate.takt_s === null || candidate.takt_s <= 0) return 100;
  const load = candidate.takt_load_pct ?? 0;
  if (load <= 100) return 100;
  return Math.max(0, 100 - Math.ceil((load - 100) / 5) * 10);
};

const changeScore = (changedItemCount: number): number => 100 - Math.min(100, Math.max(0, changedItemCount) * 5);

function build(input: ScorecardInput, baseline: PlanningAnalysis, candidate: PlanningAnalysis, changed: number) {
  const dimensions = {
    bottleneck: {
      score: round2(improvementScore(baseline.line_bottleneck_s, candidate.line_bottleneck_s)),
      weight: SCORECARD_WEIGHTS.bottleneck,
      baseline_value: baseline.line_bottleneck_s,
      candidate_value: candidate.line_bottleneck_s,
    },
    takt: {
      score: round2(taktScore(baseline, candidate)),
      weight: SCORECARD_WEIGHTS.takt,
      baseline_value: baseline.takt_load_pct,
      candidate_value: candidate.takt_load_pct,
    },
    smoothness: {
      score: round2(improvementScore(baseline.smoothness_index, candidate.smoothness_index)),
      weight: SCORECARD_WEIGHTS.smoothness,
      baseline_value: baseline.smoothness_index,
      candidate_value: candidate.smoothness_index,
    },
    balance: {
      score: round2(growthScore(baseline.station_balance_rate, candidate.station_balance_rate)),
      weight: SCORECARD_WEIGHTS.balance,
      baseline_value: baseline.station_balance_rate,
      candidate_value: candidate.station_balance_rate,
    },
    change_cost: {
      score: round2(changeScore(changed)),
      weight: SCORECARD_WEIGHTS.change_cost,
      baseline_value: 0,
      candidate_value: changed,
    },
  };
  return dimensions;
}

export function scoreLineBalancePlan(input: ScorecardInput): Scorecard {
  const dimensions = build(input, input.baseline, input.candidate, input.changed_item_count);
  const referenceDimensions = build(input, input.baseline, input.baseline, 0);
  const weighted = (rows: ReturnType<typeof build>): number => round2(
    Object.values(rows).reduce((sum, row) => sum + (row.score * row.weight) / 100, 0),
  );
  const referenceTotal = weighted(referenceDimensions);
  const rawTotal = weighted(dimensions);
  const total = input.gate.passed ? rawTotal : 0;
  const delta = (base: number, next: number): number => round2(next - base);
  return {
    total,
    reference_total: referenceTotal,
    passed_gate: input.gate.passed,
    gate_codes: [...input.gate.codes],
    dimensions,
    metrics: {
      bottleneck: {
        baseline: input.baseline.line_bottleneck_s,
        candidate: input.candidate.line_bottleneck_s,
        delta: delta(input.baseline.line_bottleneck_s, input.candidate.line_bottleneck_s),
      },
      smoothness: {
        baseline: input.baseline.smoothness_index,
        candidate: input.candidate.smoothness_index,
        delta: delta(input.baseline.smoothness_index, input.candidate.smoothness_index),
      },
      balance: {
        baseline: input.baseline.station_balance_rate,
        candidate: input.candidate.station_balance_rate,
        delta: delta(input.baseline.station_balance_rate, input.candidate.station_balance_rate),
      },
      takt_load_pct: {
        baseline: input.baseline.takt_load_pct,
        candidate: input.candidate.takt_load_pct,
        delta: input.baseline.takt_load_pct === null || input.candidate.takt_load_pct === null
          ? null
          : delta(input.baseline.takt_load_pct, input.candidate.takt_load_pct),
      },
      changed_item_count: input.changed_item_count,
    },
  };
}
