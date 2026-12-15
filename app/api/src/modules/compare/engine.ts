import { normalizeDesc, round2, similarity } from '../../core/shared/util';

/**
 * 前后对比配对引擎（MVP compare/service.js 1:1 平移，纯函数）。
 * 三层配对：L1 同类型+描述归一化全等（exact）/ L2 同类型+相似度≥0.75（partial）/
 *           L3 未匹配 = 消除（removed）。
 * 工位级 ΔCT 为权威口径，要素级仅作归因。
 */

export interface PairSide {
  element_id: string;
  seq: number;
  type: string;
  desc: string;
  hand: string;
  dur_s: number;
  std_time: number;
  va_class: string;
}

export interface Pair {
  prev: PairSide | null;
  curr: PairSide | null;
  quality: 'success' | 'partial' | 'unmatched';
  rule: string;
  delta_std: number;
  referenced: boolean;
}

function slim(el: any): PairSide {
  return {
    element_id: el.element_id,
    seq: el.seq,
    type: el.type,
    desc: el.desc,
    hand: el.hand,
    dur_s: Number(el.dur_s),
    std_time: Number(el.std_time),
    va_class: el.va_effective ?? el.va_class,
  };
}

export interface PairingResult {
  pairs: Pair[];
  added: PairSide[];
  removed: PairSide[];
  pairing_rate: number;
}

export function pairElements(prevActive: any[], currActive: any[], referencedIds: Set<string>): PairingResult {
  const used = new Set<string>();
  const pairs: Pair[] = [];

  for (const prevEl of prevActive) {
    let match = currActive.find((c) => !used.has(c.element_id)
      && c.type === prevEl.type && normalizeDesc(c.desc) === normalizeDesc(prevEl.desc));
    let quality: 'success' | 'partial' = 'success';
    let rule = 'exact';
    if (!match) {
      const candidates = currActive
        .filter((c) => !used.has(c.element_id) && c.type === prevEl.type)
        .map((c) => ({ el: c, sim: similarity(c.desc, prevEl.desc) }))
        .sort((a, b) => b.sim - a.sim);
      if (candidates[0] && candidates[0].sim >= 0.75) {
        match = candidates[0].el;
        quality = 'partial';
        rule = `similarity:${round2(candidates[0].sim)}`;
      }
    }
    if (!match) {
      pairs.push({
        prev: slim(prevEl), curr: null, quality: 'unmatched', rule: 'removed',
        delta_std: round2(Number(prevEl.std_time)), referenced: referencedIds.has(prevEl.element_id),
      });
      continue;
    }
    used.add(match.element_id);
    pairs.push({
      prev: slim(prevEl),
      curr: slim(match),
      quality,
      rule,
      delta_std: round2(Number(prevEl.std_time) - Number(match.std_time)),
      referenced: referencedIds.has(prevEl.element_id),
    });
  }

  const added = currActive.filter((c) => !used.has(c.element_id)).map(slim);
  const removed = pairs.filter((p) => p.quality === 'unmatched').map((p) => p.prev as PairSide);
  const matched = pairs.filter((p) => p.quality !== 'unmatched').length;
  const pairingRate = pairs.length > 0 ? Math.round((matched / pairs.length) * 100) : 0;

  return { pairs, added, removed, pairing_rate: pairingRate };
}

export interface FactoryHourlyRate {
  rate_yuan_per_hour: number;
  configured_by: string | null;
  configured_at: string | null;
}

export function getFactoryHourlyRate(json: unknown, factoryCode: string | null | undefined): FactoryHourlyRate | null {
  type BenefitFactory = {
    factory_code?: string;
    rate_yuan_per_hour?: number | string;
    configured_by?: string | null;
    configured_at?: string | null;
  };
  type BenefitConfig = {
    factories?: BenefitFactory[];
  };

  const config = json as BenefitConfig | null;
  const code = String(factoryCode ?? '').trim().toUpperCase();
  if (!code) return null;
  const factory = Array.isArray(config?.factories)
    ? config.factories.find((item) => String(item?.factory_code ?? '').trim().toUpperCase() === code)
    : undefined;
  if (!factory) return null;
  const rate = Number(factory.rate_yuan_per_hour);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  return {
    rate_yuan_per_hour: rate,
    configured_by: factory.configured_by ?? null,
    configured_at: factory.configured_at ?? null,
  };
}
