/**
 * AI 建议数字计算（规格书 §3，铁律②：LLM 禁产数字，全部服务端计算）。
 *
 * - est_save_s：见 validator R2.4（E 全额 / S-C-R 折算）
 * - annual_yuan：建议数据不包含年度 Volume 与瓶颈变化上下文，固定为 null；收益只在任务级产线对比计算
 * - priority：raw_priority=est_save_s÷difficulty，
 *   批内归一化×100；tier=P1≥60/P2≥30/P3<30（P0-2 不引入 P0；史稿加权公式整体删除——决策③）
 * - 红线未确认 → tier 不得 P1；V 作同 priority 次级排序键
 */
import { round2 } from '../../core/shared/util';
import { ValidatedItem } from './validator';

export interface ScoredSuggestion {
  est_save_s: number;
  annual_yuan: number | null;
  raw_priority: number;
  priority: number;
  tier: 'P1' | 'P2' | 'P3';
}

/**
 * 批内打分：raw_priority 归一化×100 → P1/P2/P3；V 次级排序键在服务层排序使用。
 * 红线未确认的条目（needs_quality_redline）tier 封顶 P2（规格书 §3）。
 */
export function scoreBatch(items: ValidatedItem[]): ScoredSuggestion[] {
  const raws = items.map((i) => round2(i.est_save_s / i.difficulty));
  const max = raws.length > 0 ? Math.max(...raws, 0.01) : 1;
  return items.map((i, k) => {
    const priority = Math.round((raws[k] / max) * 100);
    let tier: 'P1' | 'P2' | 'P3' = priority >= 60 ? 'P1' : priority >= 30 ? 'P2' : 'P3';
    if (tier === 'P1' && i.risk_flags.includes('needs_quality_redline')) tier = 'P2'; // 红线未确认 → 封顶 P2
    return {
      est_save_s: i.est_save_s,
      annual_yuan: null,
      raw_priority: raws[k],
      priority,
      tier,
    };
  });
}

/** 批内排序：priority 降序 → V 降序（次级键，规格书决策③） */
export function sortWithVerif<T extends { priority: number; verif: number }>(items: T[]): T[] {
  return [...items].sort((a, b) => (b.priority - a.priority) || (b.verif - a.verif));
}

/** max_tokens = min(4000, 1600+60×要素数)（v3.36：上限 2000→4000、基数 800→1600——推理模型即使关闭思维链仍可能留少量 reasoning 预算，content 需足额） */
export function maxTokensFor(elementCount: number): number {
  return Math.min(4000, 1600 + 60 * Math.max(1, elementCount));
}
