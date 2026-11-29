import {
  AI_WASTE_REJECT_REASON_CODES,
  AI_WASTE_REJECT_REASON_LABELS,
  type AiWasteRejectReasonCode,
} from '../../core/improvement/constants';

export const WASTE_REJECT_PATTERN_TYPE = 'waste_reject';

export interface WasteRejectPatternKey {
  reason_code: AiWasteRejectReasonCode;
  waste_type: string;
  ecrs: string;
  element_types: string[];
}

export interface WasteRejectPatternRow {
  pattern_key: string;
  reject_count: number;
  weight?: number;
  last_reject_at?: Date | string | null;
}

const FEEDBACK_HALF_LIFE_DAYS = 90;

export function encodeWasteRejectPatternKey(input: WasteRejectPatternKey): string {
  if (!AI_WASTE_REJECT_REASON_CODES.includes(input.reason_code)) {
    throw new Error(`无效的 AI 浪费反馈原因码：${input.reason_code}`);
  }
  const elementTypes = [...new Set(input.element_types.map((value) => value.trim()).filter(Boolean))]
    .sort()
    .slice(0, 4)
    .map((value) => value.slice(0, 16));
  return JSON.stringify({
    c: input.reason_code,
    w: input.waste_type.trim().slice(0, 32),
    e: input.ecrs.trim().slice(0, 4),
    t: elementTypes,
  });
}

function decodePatternKey(value: string): {
  reasonCode: AiWasteRejectReasonCode;
  wasteType: string;
  ecrs: string;
  elementTypes: string[];
} | null {
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const reasonCode = typeof row.c === 'string'
    ? AI_WASTE_REJECT_REASON_CODES.find((code) => code === row.c)
    : undefined;
  if (!reasonCode || typeof row.w !== 'string'
    || typeof row.e !== 'string'
    || !Array.isArray(row.t)
    || row.t.some((item) => typeof item !== 'string')) return null;
  return {
    reasonCode,
    wasteType: row.w,
    ecrs: row.e,
    elementTypes: row.t as string[],
  };
}

export function formatWasteRejectHints(
  rows: WasteRejectPatternRow[],
  currentElementTypes: string[],
  limit = 6,
): string[] {
  const currentTypes = new Set(currentElementTypes);
  const candidates = rows.flatMap((row) => {
    const pattern = decodePatternKey(row.pattern_key);
    if (!pattern || pattern.elementTypes.length === 0
      || !pattern.elementTypes.some((type) => currentTypes.has(type))) return [];
    const label = AI_WASTE_REJECT_REASON_LABELS[pattern.reasonCode];
    return [
      {
        hint: `浪费类型「${pattern.wasteType}」、动作类型「${pattern.elementTypes.join('、')}」、ECRS ${pattern.ecrs} 的历史分析曾因「${label}」被人工拒绝 ${Math.max(1, Number(row.reject_count) || 1)} 次。`,
        score: Number(row.weight ?? 1) * decayFactor(row.last_reject_at),
      },
    ];
  });
  return candidates
    .sort((left, right) => right.score - left.score)
    .slice(0, Math.max(0, limit))
    .map((item) => item.hint);
}

function decayFactor(value: Date | string | null | undefined): number {
  if (!value) return 1;
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return 1;
  const ageDays = Math.max(0, (Date.now() - timestamp) / 86_400_000);
  return Math.pow(0.5, ageDays / FEEDBACK_HALF_LIFE_DAYS);
}
