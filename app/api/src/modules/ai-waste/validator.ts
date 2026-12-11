/**
 * P3-9 浪费识别校验引擎（独立实现，不 import ai-suggest——边界铁律：
 * 两条 AI 线各自维护校验规则，避免一改全改的耦合）。
 *
 * WV11：提示词显式携带作业段边界，跨段引用拒绝；多循环仍只送单一标准循环以减少误合并。
 *
 * 输入：LLM 原始条目（数字字段已剥除——铁律②）。
 * 输出：浪费点 + 问题清单条目（数字全部服务端算）。
 *
 * W1 结构与枚举：W1.1 Schema / W1.2 waste_type 动态白名单 / W1.3 seq 引用防幻觉
 *                / W1.4 文本长度 / W1.5 去重 / W1.7 跨作业段引用拒绝
 * W2 业务边界：  W2.1 VA 禁 Eliminate（改善建议不得取消增值动作）
 *                / W2.2 ECRS 枚举 / W2.3 suggestion 长度
 * W3 交叉一致：  W3.1 单要素引用 ≤2 条 / W3.2 批量上界 / W3.3 evidence 非空
 */
import { round2 } from '../../core/shared/util';
import { FiveW, normalizeFiveW } from '../../core/improvement/case-helpers';
import {
  AI_WASTE_REVIEWABLE_RULES,
  FAIL_CLOSED_WASTE_VALIDATION_POLICY,
  type AiWasteValidationPolicy,
  type WasteEcrsAction,
  type WasteValidationDisposition,
} from '../../core/rules/ai-waste-validation-policy';
import { promptSegmentKey } from '../elements/segment-prompt';

export const WASTE_PROMPT_VERSION = 'WV11';
export const WASTE_NEEDS_CONFIRMATION = '待现场确认';

/** 动态白名单入参 */
export interface WasteCheckContext {
  /** 当前版本 active 要素（seq → element 映射的来源） */
  elements: {
    seq: number; type: string; va_class: string; dur_s: number; std_time: number; desc: string;
    segment_id?: string | null; segment_no?: number | null; segment_name?: string | null;
  }[];
  ct: number;
  wasteWhitelist: string[];
  /** WV4：要求严格契约、完整分析与全部正常要素覆盖 */
  requireFullAnalysis?: boolean;
  /** 异常要素只用于诊断提示，严格校验时不可被输出引用 */
  outliers?: { seq: number }[];
}

/** LLM 原始浪费点（剥数字后） */
export interface RawFinding {
  element_seqs: number[];
  waste_type: string;
  evidence: string;
}

/** LLM 原始问题条目（剥数字后） */
export interface RawIssue {
  element_seqs: number[];
  waste_type: string;
  problem: string;
  ecrs: string;
  suggestion: string;
  five_w?: FiveW & {
    assessment_status?: unknown;
    evidence?: unknown;
    action_economy?: Record<string, unknown>;
    improvement_dimensions?: Record<string, unknown>;
    feasibility?: unknown;
    feasibility_basis?: unknown;
    measure_status?: unknown;
  };
}

export interface SkillFiveW extends FiveW {
  assessment_status: 'supported' | 'needs_confirmation';
  evidence: string;
  action_economy?: { quantity: string; distance: string; ease: string; both_hands: string };
  improvement_dimensions?: { workplace: string; body: string; tools: string };
  feasibility?: 'A' | 'B' | 'C' | 'D' | 'NA';
  feasibility_basis?: string;
  measure_status?: string;
}

export interface TraceItem {
  round: 'W1' | 'W2' | 'W3';
  rule: string;
  hit: boolean;
  reason: string;
}

/** 校验后浪费点（severity/involved_s/pct_of_ct 由服务层计算补齐） */
export interface CheckedFinding {
  raw: RawFinding;
  seqs: number[];
  waste_type: string;
  evidence: string;
  involved_s: number;
  pct_of_ct: number;
  severity: number;
  trace: TraceItem[];
}

/** 校验后问题条目（est_save_s/priority/tier 由服务层计算补齐） */
export interface CheckedIssue {
  raw: RawIssue;
  seqs: number[];
  waste_type: string;
  problem: string;
  ecrs: string;
  suggestion: string;
  involvedStd: number;
  est_save_s: number;
  trace: TraceItem[];
  /** 阶段 1：LLM 5W1H；缺失/不足为 null（W1.6 flag，不剔除） */
  five_w: SkillFiveW | FiveW | null;
  requiresManualReview: boolean;
}

export interface WasteCheckResult {
  findings: CheckedFinding[];
  issues: CheckedIssue[];
  trace: TraceItem[];
  batchBlocked: string | null;
  reviewWarnings: string[];
}

const ACTION_ECONOMY_KEYS = ['quantity', 'distance', 'ease', 'both_hands'] as const;
const IMPROVEMENT_DIMENSION_KEYS = ['workplace', 'body', 'tools'] as const;
const AUTO_OR_INSPECTION_TYPES = new Set(['机器自动', '检查', '目检', '点检', '检测']);

function isEcrsAction(value: string): value is 'E' | 'C' | 'R' | 'S' {
  return value === 'E' || value === 'C' || value === 'R' || value === 'S';
}

function completeTextObject<T extends readonly string[]>(
  value: unknown,
  keys: T,
): Record<T[number], string> | null {
  if (!value || typeof value !== 'object') return null;
  const source = value as Record<string, unknown>;
  const result = {} as Record<T[number], string>;
  for (const key of keys) {
    const text = String(source[key] ?? '').trim().slice(0, 200);
    if (!text) return null;
    result[key] = text;
  }
  return result;
}

function normalizeSkillFiveW(raw: unknown): SkillFiveW | null {
  const base = normalizeFiveW(raw);
  if (!base || !raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;
  const required = ['what', 'why', 'where', 'when', 'who', 'how', 'how_much'];
  if (required.some((key) => !String(source[key] ?? '').trim())) return null;
  const actionEconomy = completeTextObject(source.action_economy, ACTION_ECONOMY_KEYS);
  const improvementDimensions = completeTextObject(source.improvement_dimensions, IMPROVEMENT_DIMENSION_KEYS);
  const feasibility = String(source.feasibility ?? '').trim();
  const feasibilityBasis = String(source.feasibility_basis ?? '').trim().slice(0, 200);
  const assessmentStatus = String(source.assessment_status ?? '').trim();
  const evidence = String(source.evidence ?? '').trim().slice(0, 200);
  const measureStatus = String(source.measure_status ?? '').trim();
  if (!actionEconomy || !improvementDimensions
    || !['A', 'B', 'C', 'D', 'NA'].includes(feasibility) || !feasibilityBasis
    || !['supported', 'needs_confirmation'].includes(assessmentStatus)
    || !evidence
    || (assessmentStatus === 'supported' && measureStatus !== '拟定，待现场验证')
    || (assessmentStatus === 'needs_confirmation' && measureStatus !== '待现场确认，不拟定措施')) return null;
  return {
    ...base,
    assessment_status: assessmentStatus as SkillFiveW['assessment_status'],
    evidence,
    action_economy: actionEconomy,
    improvement_dimensions: improvementDimensions,
    feasibility: feasibility as SkillFiveW['feasibility'],
    feasibility_basis: feasibilityBasis,
    measure_status: measureStatus,
  };
}

function normalizeEvidence(text: string): string {
  return String(text ?? '').normalize('NFKC').toLocaleLowerCase()
    .replace(/[\s,，.。!！?？:：;；、"'“”‘’（）()【】\[\]《》<>—\-_/\\|]+/g, '');
}

function hasDescriptionAnchor(evidence: string, description: string, minimumChars: number): boolean {
  const source = normalizeEvidence(description);
  const quoted = normalizeEvidence(evidence);
  if (!source || !quoted) return false;
  const anchorLength = Math.min(minimumChars, source.length);
  for (let i = 0; i <= source.length - anchorLength; i += 1) {
    if (quoted.includes(source.slice(i, i + anchorLength))) return true;
  }
  return false;
}

/** 服务端参考估算：只按标准时间与时序级别计算，机器/检查自动封顶 10%。 */
export function referenceSavingOf(
  issue: Pick<CheckedIssue, 'seqs' | 'ecrs' | 'five_w'> & { requiresManualReview?: boolean },
  elements: WasteCheckContext['elements'],
): number {
  if (issue.requiresManualReview
    || (issue.five_w as SkillFiveW | null)?.assessment_status === 'needs_confirmation') return 0;
  const bySeq = new Map(elements.map((element) => [element.seq, element]));
  const feasibility = (issue.five_w as SkillFiveW | null)?.feasibility ?? 'NA';
  return round2(issue.seqs.reduce((sum, seq) => {
    const element = bySeq.get(seq);
    if (!element) return sum;
    const std = Math.max(0, Number(element.std_time) || 0);
    if (feasibility === 'A') return sum;
    if (AUTO_OR_INSPECTION_TYPES.has(element.type)) return sum + std * 0.1;
    if (feasibility === 'B') return sum + std * 0.5;
    if (feasibility === 'C') return sum + std * 0.7;
    if (feasibility === 'D' && issue.ecrs === 'E') return sum + std;
    return sum + std * (issue.ecrs === 'E' ? 1 : 0.5);
  }, 0));
}

function hasAffirmativeAction(text: string, terms: string[], policy: AiWasteValidationPolicy): boolean {
  const source = normalizeEvidence(text);
  const negations = policy.va.negationTerms.map(normalizeEvidence).filter(Boolean);
  for (const rawTerm of terms) {
    const term = normalizeEvidence(rawTerm);
    if (!term) continue;
    let from = 0;
    while (from < source.length) {
      const index = source.indexOf(term, from);
      if (index < 0) break;
      const prefix = source.slice(Math.max(0, index - policy.va.negationWindowChars), index);
      if (!negations.some((negation) => prefix.endsWith(negation))) return true;
      from = index + term.length;
    }
  }
  return false;
}

/** 从可维护词条识别建议中的 E/C/R 动作；无明确动作时返回 null。 */
export function parseEcrs(
  text: string,
  policy: AiWasteValidationPolicy = FAIL_CLOSED_WASTE_VALIDATION_POLICY,
): Exclude<WasteEcrsAction, 'S'> | null {
  for (const action of ['E', 'C', 'R'] as const) {
    if (hasAffirmativeAction(text, policy.va.actionTerms[action], policy)) return action;
  }
  return null;
}

/** severity 分档（服务端计算，非 LLM 产出）：pct_of_ct ≥15% 严重 / ≥8% 一般 / 其余轻微 */
export function severityOf(pctOfCt: number): number {
  if (pctOfCt >= 15) return 3;
  if (pctOfCt >= 8) return 2;
  return 1;
}

/**
 * 校验主入口。raws 已剥数字（铁律②）；本函数不信任任何 LLM 数值字段。
 */
export function checkWastePayload(
  rawFindings: RawFinding[],
  rawIssues: RawIssue[],
  ctx: WasteCheckContext,
  policy: AiWasteValidationPolicy = FAIL_CLOSED_WASTE_VALIDATION_POLICY,
): WasteCheckResult {
  const trace: TraceItem[] = [];
  const strict = ctx.requireFullAnalysis === true;
  const blockingReasons: string[] = [];
  const reviewReasons: string[] = [];
  const policyTrace: TraceItem = { round: 'W3', rule: 'WP', hit: false, reason: `采用校验规则 ${policy.rv}` };
  trace.push(policyTrace);
  const block = (
    round: TraceItem['round'],
    rule: string,
    reason: string,
    itemTrace?: TraceItem[],
  ): WasteValidationDisposition => {
    const disposition = (AI_WASTE_REVIEWABLE_RULES as readonly string[]).includes(rule)
      ? policy.dispositions[rule as keyof typeof policy.dispositions] ?? 'reject'
      : 'reject';
    const entry = { round, rule, hit: true, reason };
    trace.push(entry);
    itemTrace?.push(entry);
    if (strict) {
      if (disposition === 'review') reviewReasons.push(reason);
      else blockingReasons.push(reason);
    }
    return disposition;
  };
  const markForReview = (fiveW: SkillFiveW | FiveW | null) => {
    if (fiveW) Object.assign(fiveW, {
      assessment_status: 'needs_confirmation',
      measure_status: '待现场确认，不拟定措施',
    });
  };
  const bySeq = new Map<number, WasteCheckContext['elements'][number]>(
    ctx.elements.map((e) => [e.seq, e]),
  );
  const outlierSeqs = new Set((ctx.outliers ?? []).map((item) => Number(item.seq)));

  // W3 前置：无要素 / CT 无效 → 整批阻断
  if (ctx.elements.length === 0 || !(ctx.ct > 0)) {
    trace.push({ round: 'W3', rule: 'W3.0', hit: true, reason: '工位无有效要素或 CT<=0，整批阻断' });
    return {
      findings: [], issues: [], trace, reviewWarnings: [],
      batchBlocked: '工位无有效 AI 要素（须先在 AI 自动分解页写入要素），不能识别浪费',
    };
  }

  const whitelist = new Set(ctx.wasteWhitelist);
  const findings: CheckedFinding[] = [];
  const seenFinding = new Set<string>();
  const findingCounts = new Map<string, number>();

  // ── 浪费点校验 ──
  for (const f of rawFindings) {
    const itemTrace: TraceItem[] = [];
    // W1.1 Schema
    const shapeOk = Array.isArray(f?.element_seqs) && f.element_seqs.length > 0
      && typeof f?.waste_type === 'string' && f.waste_type.trim().length > 0
      && typeof f?.evidence === 'string' && f.evidence.trim().length > 0;
    if (!shapeOk) {
      block('W1', 'W1.1', '浪费点 Schema 缺必填字段');
      continue;
    }
    // W1.2 白名单
    const wt = f.waste_type.trim();
    if (!whitelist.has(wt)) {
      block('W1', 'W1.2', `waste_type「${wt}」不在动态白名单`);
      continue;
    }
    // W1.3 引用防幻觉
    const rawSeqs = [...new Set(f.element_seqs.map(Number))];
    const invalidSeqs = rawSeqs.filter((q) => !bySeq.has(q));
    const seqs = rawSeqs.filter((q) => bySeq.has(q));
    if (seqs.length === 0) {
      block('W1', 'W1.3', `浪费点「${wt}」引用的要素 seq 全部不存在`);
      continue;
    }
    if (invalidSeqs.length > 0) {
      const anomalies = invalidSeqs.filter((q) => outlierSeqs.has(q));
      block('W1', 'W1.3', anomalies.length > 0
        ? `浪费点「${wt}」引用异常点 seq：${anomalies.join(',')}`
        : `浪费点「${wt}」引用不存在或不属于当前来源线的 seq：${invalidSeqs.join(',')}`);
      if (strict) continue;
    }
    if (new Set(seqs.map((seq) => promptSegmentKey(bySeq.get(seq)!))).size > 1) {
      block('W1', 'W1.7', `浪费点「${wt}」跨作业段引用，序号 ${seqs.join(',')} 必须拆分为段内条目`, itemTrace);
      continue;
    }
    // W1.4 evidence 长度
    const evidence = String(f.evidence).trim().slice(0, 250);
    if (evidence.length < policy.thresholds.findingEvidenceMinChars) {
      const disposition = block(
        'W1', 'W1.4',
        `evidence 过短（${evidence.length} 字，规则要求至少 ${policy.thresholds.findingEvidenceMinChars} 字）`,
        itemTrace,
      );
      if (disposition === 'reject') continue;
    }
    const unanchored = seqs.filter((q) => !hasDescriptionAnchor(
      evidence, ctx.elements.find((element) => element.seq === q)?.desc ?? '',
      policy.thresholds.anchorMinChars,
    ));
    if (unanchored.length > 0) {
      const disposition = block(
        'W1', 'W1.6', `浪费点证据缺少对应要素原文锚点：${unanchored.join(',')}`, itemTrace,
      );
      if (disposition === 'reject') continue;
    }
    // W1.5 去重
    const dupKey = `${seqs.slice().sort((a, b) => a - b).join(',')}|${wt}`;
    if (seenFinding.has(dupKey)) {
      block('W1', 'W1.5', '重复浪费点（同要素集+同类型）', itemTrace);
      continue;
    }
    const countForType = findingCounts.get(wt) ?? 0;
    if (countForType >= policy.thresholds.findingsPerTypeMax) {
      block('W3', 'W3.2', `浪费类型「${wt}」超过每类 ${policy.thresholds.findingsPerTypeMax} 条上限`, itemTrace);
      continue;
    }
    seenFinding.add(dupKey);
    findingCounts.set(wt, countForType + 1);

    // 数字计算（铁律②）：involved_s = Σ 有效要素 dur_s；pct_of_ct = involved/CT×100
    const involvedS = round2(seqs.reduce((acc, q) => acc + Number(bySeq.get(q)!.std_time), 0));
    const pctOfCt = round2(ctx.ct > 0 ? (involvedS / ctx.ct) * 100 : 0);
    findings.push({
      raw: f, seqs, waste_type: wt, evidence,
      involved_s: involvedS, pct_of_ct: pctOfCt, severity: severityOf(pctOfCt),
      trace: [policyTrace, ...itemTrace, {
        round: 'W2', rule: 'W2.3', hit: false, reason: '浪费点通过（evidence 非空、白名单内、引用有效）',
      }],
    });
  }

  // W3.2 批量上界（浪费点）
  let keptFindings = findings;
  if (findings.length > policy.thresholds.findingsTotalMax) {
    const disposition = block(
      'W3', 'W3.2',
      `浪费点 ${findings.length} 条超总上界 ${policy.thresholds.findingsTotalMax}`,
    );
    if (disposition === 'review' || !strict) {
      keptFindings = findings.slice(0, policy.thresholds.findingsTotalMax);
    }
  }

  // ── 问题清单校验 ──
  const issues: CheckedIssue[] = [];
  const seenIssue = new Set<string>();
  if (strict && rawIssues.length > policy.thresholds.issuesTotalMax) {
    block('W3', 'W3.2', `问题清单 ${rawIssues.length} 条超上界 ${policy.thresholds.issuesTotalMax}`);
  }
  for (const it of rawIssues) {
    const itemTrace: TraceItem[] = [];
    let manualReviewRequired = false;
    // W1.1 Schema
    const shapeOk = Array.isArray(it?.element_seqs) && it.element_seqs.length > 0
      && typeof it?.waste_type === 'string' && it.waste_type.trim().length > 0
      && typeof it?.problem === 'string' && typeof it?.suggestion === 'string';
    if (!shapeOk) {
      block('W1', 'W1.1', '问题条目 Schema 缺必填字段');
      continue;
    }
    const rawFiveW = it.five_w && typeof it.five_w === 'object' ? it.five_w as Record<string, unknown> : null;
    const assessmentStatus = String(rawFiveW?.assessment_status ?? '').trim();
    let needsConfirmation = strict && assessmentStatus === 'needs_confirmation';
    manualReviewRequired = needsConfirmation;
    // W1.2 白名单；“待现场确认”仅允许出现在明确标记的 analysis issue，绝不是浪费类型
    const wt = it.waste_type.trim();
    if ((needsConfirmation && wt !== WASTE_NEEDS_CONFIRMATION)
      || (!needsConfirmation && !whitelist.has(wt))) {
      block('W1', 'W1.2', `问题条目 waste_type「${wt}」与 assessment_status 不匹配或不在动态白名单`);
      continue;
    }
    // W1.3 引用
    const rawSeqs = [...new Set(it.element_seqs.map(Number))];
    const invalidSeqs = rawSeqs.filter((q) => !bySeq.has(q));
    const seqs = rawSeqs.filter((q) => bySeq.has(q));
    if (seqs.length === 0) {
      block('W1', 'W1.3', `问题「${wt}」引用的要素 seq 全部不存在`);
      continue;
    }
    if (invalidSeqs.length > 0) {
      const anomalies = invalidSeqs.filter((q) => outlierSeqs.has(q));
      block('W1', 'W1.3', anomalies.length > 0
        ? `问题「${wt}」引用异常点 seq：${anomalies.join(',')}`
        : `问题「${wt}」引用不存在或不属于当前来源线的 seq：${invalidSeqs.join(',')}`);
      if (strict) continue;
    }
    if (new Set(seqs.map((seq) => promptSegmentKey(bySeq.get(seq)!))).size > 1) {
      block('W1', 'W1.7', `问题「${wt}」跨作业段引用，序号 ${seqs.join(',')} 必须拆分为段内条目`, itemTrace);
      continue;
    }
    // W1.4 文本：problem/suggestion ≥8 字 ≤200
    const problem = String(it.problem).trim().slice(0, 250);
    const suggestion = String(it.suggestion).trim().slice(0, 250);
    if (problem.length < policy.thresholds.issueTextMinChars
      || suggestion.length < policy.thresholds.issueTextMinChars) {
      const disposition = block(
        'W1', 'W1.4',
        `problem/suggestion 过短（${problem.length}/${suggestion.length} 字，规则要求至少 ${policy.thresholds.issueTextMinChars} 字）`,
        itemTrace,
      );
      if (disposition === 'reject') continue;
      manualReviewRequired = true;
    }
    // W1.5 去重
    const dupKey = `${seqs.slice().sort((a, b) => a - b).join(',')}|${wt}|${problem.slice(0, 24)}`;
    if (seenIssue.has(dupKey)) {
      block('W1', 'W1.5', '重复问题条目', itemTrace);
      continue;
    }
    seenIssue.add(dupKey);

    // ECRS values and VA allowances are policy-controlled; invalid values are never stored as-is.
    const declaredEcrs = String(it.ecrs ?? '').trim().toUpperCase();
    let ecrs = needsConfirmation
      ? 'S'
      : isEcrsAction(declaredEcrs) ? declaredEcrs : null;
    if (!ecrs) {
      const disposition = block('W2', 'W2.2', '问题条目 ecrs 必须是 E/C/R/S', itemTrace);
      if (disposition === 'reject') continue;
      ecrs = 'S';
      manualReviewRequired = true;
    }
    if (needsConfirmation && String(it.ecrs ?? '').trim() !== 'S') {
      const disposition = block('W2', 'W2.2', '待现场确认条目的 ecrs 必须为 S 占位值', itemTrace);
      if (disposition === 'reject') continue;
      manualReviewRequired = true;
    }
    const hasVa = seqs.some((q) => bySeq.get(q)!.va_class === 'VA');
    const suggestedEcrs = parseEcrs(suggestion, policy);
    const vaActionMismatch = hasVa && !needsConfirmation && (
      !policy.va.allowedEcrs.includes(ecrs)
      || (suggestedEcrs !== null && suggestedEcrs !== ecrs)
      || (suggestedEcrs !== null && !policy.va.allowedEcrs.includes(suggestedEcrs))
    );
    if (vaActionMismatch) {
      const disallowedEcrs = !policy.va.allowedEcrs.includes(ecrs) ? ecrs : suggestedEcrs ?? ecrs;
      const disposition = block(
        'W2', 'W2.1',
        `VA 要素当前规则允许 ECRS=${policy.va.allowedEcrs.join('/')}，检测到 ${disallowedEcrs}——问题「${problem.slice(0, 16)}…」`,
        itemTrace,
      );
      if (disposition === 'reject') continue;
      manualReviewRequired = true;
    }

    const involvedStd = round2(seqs.reduce((acc, q) => acc + Number(bySeq.get(q)!.std_time), 0));
    const fiveW = ctx.requireFullAnalysis ? normalizeSkillFiveW(it.five_w) : normalizeFiveW(it.five_w);
    const issueTrace: TraceItem[] = [{
      round: 'W2', rule: 'W2.2', hit: false, reason: `ECRS=${ecrs}（结构化字段）`,
    }];
    if (!fiveW) {
      itemTrace.push({ round: 'W1', rule: 'W1.6', hit: true, reason: ctx.requireFullAnalysis
        ? `${WASTE_PROMPT_VERSION} 全量 5W2H 或动作经济/改善维度/可行性字段缺失`
        : '5W1H 缺失或 what/why/how 不足 8 字' });
    }
    if (strict && !fiveW) {
      const disposition = block(
        'W1', 'W1.6', `${WASTE_PROMPT_VERSION} 缺少完整分析字段或证据状态`, itemTrace,
      );
      if (disposition === 'reject') continue;
      manualReviewRequired = true;
    }
    const evidence = fiveW && 'evidence' in fiveW ? String(fiveW.evidence ?? '') : '';
    const unanchored = seqs.filter((q) => {
      const description = ctx.elements.find((element) => element.seq === q)?.desc ?? '';
      return description
        ? !hasDescriptionAnchor(evidence, description, policy.thresholds.anchorMinChars)
        : !needsConfirmation;
    });
    if (unanchored.length > 0) {
      const disposition = block(
        'W1', 'W1.6', `问题证据缺少对应要素原文锚点：${unanchored.join(',')}`, itemTrace,
      );
      if (disposition === 'reject') continue;
      manualReviewRequired = true;
    }
    needsConfirmation = needsConfirmation || manualReviewRequired;
    if (manualReviewRequired) {
      ecrs = 'S';
      markForReview(fiveW);
    }
    const issueWasteType = needsConfirmation ? WASTE_NEEDS_CONFIRMATION : wt;
    const issueSuggestion = needsConfirmation
      || problem.length < policy.thresholds.issueTextMinChars
      || suggestion.length < policy.thresholds.issueTextMinChars
      ? '当前证据不足，不提出改善措施；补充现场信息后再判断。'
      : suggestion;
    issues.push({
      raw: it, seqs, waste_type: issueWasteType, problem, ecrs, suggestion: issueSuggestion,
      involvedStd, est_save_s: 0,
      trace: [policyTrace, ...itemTrace, ...issueTrace],
      five_w: fiveW,
      requiresManualReview: manualReviewRequired,
    });
  }

  // W3.1 单要素引用上限
  const keptIssues: typeof issues = [];
  const perSeq = new Map<number, number>();
  for (const it of issues) {
    if (it.seqs.every((q) => (perSeq.get(q) ?? 0) < policy.thresholds.issuesPerElementMax)) {
      keptIssues.push(it);
      for (const q of it.seqs) perSeq.set(q, (perSeq.get(q) ?? 0) + 1);
    } else {
      block(
        'W3', 'W3.1',
        `问题「${it.problem.slice(0, 16)}…」单要素引用超 ${policy.thresholds.issuesPerElementMax} 条`,
        it.trace,
      );
    }
  }
  // W3.2 问题清单上界
  let finalIssues = keptIssues;
  if (keptIssues.length > policy.thresholds.issuesTotalMax) {
    const disposition = block(
      'W3', 'W3.2',
      `问题清单 ${keptIssues.length} 条超上界 ${policy.thresholds.issuesTotalMax}`,
    );
    if (disposition === 'review' || !strict) {
      finalIssues = keptIssues.slice(0, policy.thresholds.issuesTotalMax);
    }
  }

  if (ctx.requireFullAnalysis) {
    const incomplete = finalIssues.filter((issue) => !issue.five_w);
    if (incomplete.length > 0) {
      const disposition = block(
        'W3', 'W3.5', `${incomplete.length} 条问题未提供完整 ${WASTE_PROMPT_VERSION} 分析字段`,
      );
      if (disposition === 'review') {
        for (const issue of incomplete) {
          issue.requiresManualReview = true;
          issue.ecrs = 'S';
          issue.waste_type = WASTE_NEEDS_CONFIRMATION;
          issue.suggestion = '当前证据不足，不提出改善措施；补充现场信息后再判断。';
          issue.trace.push({
            round: 'W3', rule: 'W3.5', hit: true,
            reason: `${WASTE_PROMPT_VERSION} 全量分析字段需人工补充`,
          });
        }
      }
    }
    const covered = new Set(finalIssues.flatMap((issue) => issue.seqs));
    const missing = ctx.elements.map((element) => element.seq).filter((seq) => !covered.has(seq));
    if (missing.length > 0) {
      block('W3', 'W3.4', `全要素分析覆盖不完整，缺少序号：${missing.join(',')}`);
    }
  }

  if (blockingReasons.length > 0) {
    return {
      findings: keptFindings,
      issues: finalIssues,
      trace,
      reviewWarnings: [...new Set(reviewReasons)],
      batchBlocked: `AI 输出未通过 ${WASTE_PROMPT_VERSION} 证据/结构校验，未保存部分结果：${[...new Set(blockingReasons)].slice(0, 3).join('；')}`,
    };
  }

  return {
    findings: keptFindings,
    issues: finalIssues,
    trace,
    batchBlocked: null,
    reviewWarnings: [...new Set(reviewReasons)],
  };
}
