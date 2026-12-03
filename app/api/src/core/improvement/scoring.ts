/**
 * 统一评分内核（阶段 1 · ScoringService 的纯函数部分）。
 *
 * 旧系统三套公式并存：
 *   - 规则建议：priority = est_save_s × 日频次 ÷ difficulty，批内归一化，P1≥60/P2≥30
 *   - AI 建议：同上，但红线未确认封顶 P2
 *   - 浪费识别：est/CT 归一化，P1≥40/P2≥15
 * 这里收敛为一套：估算是「要素 ST × factor」，优先级是「批内归一化」，分档固定 60/30。
 *
 * 纪律（沿用铁律②）：LLM 不产数字；所有金额/秒数/优先级只在本文件或调用方服务端计算。
 */
import { round2 } from '../shared/util';
import { SCORING_MODEL_VERSION, TIER } from './constants';

export interface ScoreParams {
  /** 日产量；null=未配置（年化金额一律 null，不猜默认值） */
  dailyOutput: number | null;
  /** 元/工时；null=未配置 */
  rateYuanPerHour: number | null;
  /** 落地率（0–1）；缺省按 0.7，但仅影响金额，不影响优先级 */
  realizationRate: number | null;
}

export interface ScoreInput {
  /** 估算节省秒数（由 E 全额 / 其他 × factor 得出，本函数不再二次折算） */
  est_save_s: number;
  /** 难度 1–3（缺省 1） */
  difficulty?: number;
  /** 红线未确认（品质/人因）：封顶 P2，避免未确认高风险项排到 P1 */
  needsRedlineConfirm?: boolean;
}

export interface ScoredItem {
  est_save_s: number;
  raw_priority: number;
  priority: number;
  tier: 'P1' | 'P2' | 'P3';
  annual_yuan: number | null;
  scoring_model: string;
}

/** 年化收益 = 节省秒数 × 日产量 × 365 × 费率(元/时) ÷ 3600 × 落地率 */
export function estimateAnnualYuan(estSaveS: number, p: ScoreParams): number | null {
  if (p.dailyOutput === null || p.rateYuanPerHour === null) return null;
  if (!(estSaveS > 0)) return null;
  const land = p.realizationRate ?? 0.7;
  return round2((estSaveS * p.dailyOutput * 365 * p.rateYuanPerHour / 3600) * land);
}

/** 估算节省秒数：E=全额；C/R/S=涉及要素 ST 合计 × factor（factor 缺省 0.5，取规则档位时由调用方传入） */
export function estimateSaveSeconds(involvedStd: number, method: string, factor?: number | null): number {
  const std = Math.max(0, Number(involvedStd) || 0);
  if (!(std > 0)) return 0;
  if (String(method).toUpperCase() === 'E') return round2(std);
  const f = Number.isFinite(Number(factor)) && Number(factor) > 0 ? Number(factor) : 0.5;
  return round2(std * f);
}

/**
 * 批内评分：raw = est × 日频次(日产量兜底 1) ÷ difficulty；批内归一化到 0–100；
 * tier 固定 P1≥60 / P2≥30 / P3<30；红线未确认封顶 P2。
 */
export function scoreBatch(items: ScoreInput[], p: ScoreParams): ScoredItem[] {
  const freq = p.dailyOutput ?? 1;
  const raws = items.map((i) => round2((Number(i.est_save_s) || 0) * freq / Math.max(1, Number(i.difficulty) || 1)));
  const max = raws.length > 0 ? Math.max(...raws, 0.01) : 1;

  return items.map((item, idx) => {
    const priority = Math.round((raws[idx] / max) * 100);
    let tier: 'P1' | 'P2' | 'P3' = priority >= TIER.P1 ? 'P1' : priority >= TIER.P2 ? 'P2' : 'P3';
    if (tier === 'P1' && item.needsRedlineConfirm) tier = 'P2';
    return {
      est_save_s: round2(Number(item.est_save_s) || 0),
      raw_priority: raws[idx],
      priority,
      tier,
      annual_yuan: estimateAnnualYuan(Number(item.est_save_s) || 0, p),
      scoring_model: SCORING_MODEL_VERSION,
    };
  });
}