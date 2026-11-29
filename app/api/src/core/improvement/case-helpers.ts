/**
 * 改善闭环 Case 的确定性辅助（阶段 1）。
 *
 * 两条纪律：
 *  - 5W1H 由规则/明细字段生成**草稿**（_draft=true），审核前必须由人补全/确认；
 *  - 动作经济原则从措施文案推断（关键词→ME 编码），推断不出时返回空数组，
 *    由 Case 显式存 'NONE'（“无适用原则”），不伪造。
 */
import { round2 } from '../shared/util';
import { MOTION_ECONOMY_CODES } from './constants';

export interface DraftElement {
  seq: number;
  desc: string;
  hand?: string;
  std_time: number;
}

export interface DraftFiveWInput {
  wasteType: string;
  evidence?: string | null;
  measure: string;
  note?: string | null;
  stationName?: string | null;
  lineId?: string | null;
  elements: DraftElement[];
  involvedStd: number;
  ct: number;
}

export interface DraftFiveW {
  what: string;
  why: string;
  where: string;
  when: string;
  who: string;
  how: string;
  how_much: string;
  _draft: true;
  _source?: 'rule' | 'llm';
}

export interface FiveW {
  what?: string;
  why?: string;
  where?: string;
  when?: string;
  who?: string;
  how?: string;
  how_much?: string;
  _draft?: boolean;
  _source?: 'rule' | 'llm';
}

/** LLM/外部 5W1H 归一：what/why/how ≥8 字才算完整；否则返回 null（由调用方打 flag/草稿） */
export function normalizeFiveW(raw: unknown): FiveW | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, unknown>;
  const s = (k: string) => String(src[k] ?? '').trim().slice(0, 200);
  const five: FiveW = {
    what: s('what'), why: s('why'), where: s('where'), when: s('when'),
    who: s('who'), how: s('how'), how_much: s('how_much'),
  };
  const complete = ['what', 'why', 'how'].every((k) => (five[k as keyof FiveW] as string)?.length >= 8);
  if (!complete) return null;
  return { ...five, _draft: false, _source: 'llm' };
}

export function isCompleteFiveW(fw: unknown): boolean {
  if (!fw || typeof fw !== 'object') return false;
  const o = fw as Record<string, unknown>;
  return ['what', 'why', 'how'].every((k) => String(o[k] ?? '').trim().length >= 8);
}

const pad = (text: unknown, min = 8): string => {
  const v = String(text ?? '').trim();
  if (v.length >= min) return v;
  return `${v}${v ? '；' : ''}待人工补充`;
};

const HAND_LABEL: Record<string, string> = { L: '左手', R: '右手', B: '双手' };

/** 规则/AI 明细 → 5W1H 草稿；what/why/how 保证 ≥8 字，其余给上下文 */
export function draftFiveW(input: DraftFiveWInput): DraftFiveW {
  const seqs = input.elements.map((e) => Number(e.seq)).filter(Number.isFinite);
  const descs = input.elements.map((e) => String(e.desc ?? '').trim()).filter(Boolean);
  const hands = [...new Set(input.elements.map((e) => String(e.hand ?? '')).filter((h) => HAND_LABEL[h]))]
    .map((h) => HAND_LABEL[h]);
  const pct = input.ct > 0 ? round2((input.involvedStd / input.ct) * 100) : 0;

  const what = pad(`${input.wasteType}：${input.evidence || descs.join('；') || '要素集合'}`);
  const why = pad(input.note || input.evidence || '规则只给出命中证据，需现场确认根因');
  const how = pad(descs.join('；') || input.evidence || input.measure);
  const where = `${input.stationName || '当前工位'}${input.lineId ? `（${input.lineId}）` : ''}`;
  const when = seqs.length > 0
    ? `涉及要素 #${seqs.join(',')}，合计 ${round2(input.involvedStd)}s`
    : `合计 ${round2(input.involvedStd)}s`;
  const who = hands.length > 0 ? hands.join(' / ') : '作业员';
  const howMuch = input.ct > 0
    ? `占 CT ${pct}%（${round2(input.involvedStd)}s / ${round2(input.ct)}s）`
    : `合计 ${round2(input.involvedStd)}s（CT 未配置）`;

  return {
    what,
    why,
    where,
    when,
    who,
    how,
    how_much: howMuch,
    _draft: true,
  };
}

/** 措施文案 → 动作经济原则编码（可多选；推断不出返回空数组） */
const MOTION_RULES: Array<{ re: RegExp; code: string }> = [
  { re: /双手|并行|同时/, code: 'ME1' },
  { re: /对称|反向|对向/, code: 'ME2' },
  { re: /圆滑|弧形|滑道|曲线/, code: 'ME3' },
  { re: /重力|自落|惯性|斜坡/, code: 'ME4' },
  { re: /前臂|50\s*cm|作业范围|料架|料盒/, code: 'ME5' },
  { re: /定置|定位|一穴|唯一化|固定|防呆/, code: 'ME6' },
  { re: /治具|夹具|夹持|磁吸|真空|脚踏/, code: 'ME7' },
  { re: /节拍|自动|送料|机械手|专机/, code: 'ME8' },
  { re: /目视|灯号|指示|可视|看板/, code: 'ME9' },
  { re: /合并|简化|一次多件|一次取多件|减少取放/, code: 'ME10' },
];

export function inferMotionEconomy(measure: string, _ecrs?: string | null): string[] {
  const text = String(measure ?? '');
  const out = new Set<string>();
  for (const rule of MOTION_RULES) {
    if (rule.re.test(text)) out.add(rule.code);
  }
  return [...out].filter((c) => (MOTION_ECONOMY_CODES as readonly string[]).includes(c));
}

/** 从 motion_economy 规则集推断（优先；规则缺失时调用方可用 inferMotionEconomy 兜底） */
export function inferMotionEconomyFromRules(measure: string, rules: any): string[] {
  const list = Array.isArray(rules?.principles) ? rules.principles : [];
  const text = String(measure ?? '');
  const out = new Set<string>();
  for (const p of list) {
    const code = String(p?.code ?? '');
    if (!(MOTION_ECONOMY_CODES as readonly string[]).includes(code)) continue;
    for (const kw of p?.keywords ?? []) {
      if (kw && text.includes(String(kw))) { out.add(code); break; }
    }
  }
  return [...out];
}