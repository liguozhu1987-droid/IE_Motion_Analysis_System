import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api, ApiError,
  type AiWasteElementSource, type AiWasteFinding, type AiWasteIssue, type AiWasteItemsResult,
  type AiWasteReviewReasonCode,
  type AiWasteLatestResult, type CaseFiveW, type Waste, type StationAnalysis,
} from '../api';
import { useAuth } from '../auth';
import AiCallBanner from '../components/AiCallBanner';
import { bulkActionsForIssue, type BulkIssueAction } from '../ai-waste-issue-actions';
import AiWasteManualDialog from '../components/AiWasteManualDialog';
import AiWasteAnalysisSetPanel from '../components/AiWasteAnalysisSetPanel';
import AiWasteKbPanel from '../components/AiWasteKbPanel';
import { defaultSourceLine } from '../sourceLine';
import { getCurrentTaskId, taskRouteHref } from '../taskContext';

const REVIEW_REASON_OPTIONS: { code: AiWasteReviewReasonCode; label: string }[] = [
  { code: 'not_observed', label: '现场未发现该现象' },
  { code: 'necessary_operation', label: '属于正常或必要作业' },
  { code: 'evidence_mismatch', label: '关联要素或证据不匹配' },
  { code: 'other', label: '其他' },
];
const DEFAULT_REVIEW_REASON_CODE: AiWasteReviewReasonCode = 'necessary_operation';

/**
 * P3-9 浪费识别 + 改善问题清单（#/ai-waste/:stationId · 工位工作区第六页签）。
 * v3.45 双来源线：AI 分解线（source=ai_assisted，默认）/ 手工分解线（source=manual，
 * 由工作台「AI自动识别浪费」按钮经 `?source=manual` 直达）——两线批次/幂等相互隔离，
 * 清单分开呈现（设计 D2/D6）；默认页签 AI 线保证既有 22/22 UI 回归。
 *
 * 边界铁律（用户裁定）：本模块与分解工作台 AI 建议页（#/ai-suggestions）是相互独立的
 * 两个模块——路由/页面/接口/数据表全部独立，不做任何交叉合并。
 *
 * 交互主线：
 *  1. 「AI诊断与改善分析/开始识别」→ POST generate / generate-manual（WV9 单循环聚焦识别→校验→服务端估算→落库待处理）；
 *  2. 浪费点表格 + 按待复核优先排序的问题表格，证据/5W2H 可展开，动作经济方向直显;
 *  3. 问题确认与改善措施流转遵循改善闭环状态约束;
 *  4. 校验轨迹折叠面板（W1-W3 处置透明）；
 *  5. 识别摘要卡（P1-3：by_type 分布 + 预计总节省 + 占 CT 比——数字全部取服务端 summary 字段，前端零计算）。
 */

/** 批次状态徽标与文案 */
const AW_BATCH_META: Record<AiWasteLatestResult['status'], { label: string; cls: string }> = {
  running: { label: '识别中…', cls: 't-blue' },
  done: { label: '已识别', cls: 't-teal' },
  done_empty: { label: '未识别到浪费', cls: 't-amber' },
  done_review: { label: '部分结果待复核', cls: 't-amber' },
  failed: { label: '识别失败', cls: 't-red' },
};

/** ECRS 徽标配色（与工作台口径一致：E红/C蓝/R琥珀/S青） */
/** severity 1轻微/2一般/3严重 */
const AW_SEV_META: Record<number, { label: string; cls: string }> = {
  1: { label: '轻微', cls: 't-gray' },
  2: { label: '一般', cls: 't-amber' },
  3: { label: '严重', cls: 't-red' },
};

const AW_CONFIDENCE_META = {
  high: { label: '高置信', cls: 't-teal' },
  medium: { label: '中置信', cls: 't-amber' },
  low: { label: '低置信', cls: 't-red' },
} as const;

/** 来源线徽标（页头 + 批次历史共用）：ai_assisted→「AI 分解」/ manual→「手工分解」 */
const AW_SOURCE_META: Record<AiWasteElementSource, { label: string; cls: string; title: string }> = {
  ai_assisted: { label: 'AI 分解', cls: 't-blue', title: '要素来源：AI 自动分解写入（source=ai_assisted）' },
  manual: { label: '手工分解', cls: 't-amber', title: '要素来源：手工分解写入（source=manual）' },
};

const FEASIBILITY_LABEL: Record<NonNullable<CaseFiveW['feasibility']>, string> = {
  A: '时序锁定',
  B: '系统可合并',
  C: '工具可替代',
  D: '纯浪费',
  NA: '不涉及重复操作',
};
const FIVE_W_FIELDS: Array<{ key: keyof CaseFiveW; label: string }> = [
  { key: 'what', label: 'What · 问题是什么' },
  { key: 'why', label: 'Why · 为什么发生' },
  { key: 'where', label: 'Where · 在哪里发生' },
  { key: 'when', label: 'When · 何时发生' },
  { key: 'who', label: 'Who · 涉及谁/什么' },
  { key: 'how', label: 'How · 如何发生' },
  { key: 'how_much', label: 'How much · 影响多少' },
];
type IssueSortKey = 'review' | 'problem';
type AiWastePageSection = 'issues' | 'collection' | 'diagnostics';
type BulkIssueSelection = { action: BulkIssueAction | null; reason_code?: AiWasteReviewReasonCode };
type BulkIssueOutcome = {
  issueId: string;
  updatedIssue?: AiWasteIssue;
  retryAction?: BulkIssueAction;
  error?: string;
};

/** 5W2H 提问重点按要素性质分流（SKILL Step 3 纪律） */
function questionsFor(nature: string): string {
  if (nature.includes('RNVA')) return 'Why 为何必要？Can 能否取消 / 合并 / 系统替代？';
  if (nature.includes('NVA')) return 'Why 为何存在？How 如何消除？How much 占 CT 多少？';
  if (nature.includes('VA')) return 'How 如何缩短动作等级与距离？How much 可压缩多少？';
  return 'What / Why / Where / When / Who / How / How much';
}

function humanReviewReason(issue: AiWasteIssue): string | null {
  if (!Array.isArray(issue.validation_trace)) return null;
  const event = [...issue.validation_trace].reverse().find((item) => {
    if (typeof item !== 'object' || item === null) return false;
    const record = item as Record<string, unknown>;
    return record.round === 'H' && record.rule === 'H1';
  });
  if (typeof event !== 'object' || event === null) return null;
  const reason = (event as Record<string, unknown>).reason;
  return typeof reason === 'string' ? reason : null;
}

function segmentAttributionFor(
  seqs: number[],
  promptVersion: string | null | undefined,
  origin: string | undefined,
  bySeq: Map<number, any>,
): string {
  if (seqs.length === 0) return '未关联动作要素';
  if (!promptVersion?.startsWith('WV11+')) {
    return origin === 'manual' || promptVersion === 'MANUAL'
      ? '人工条目未保存来源段标识，无法可靠回溯'
      : '历史批次未保存来源段标识，不能按当前序号猜测';
  }
  const elements = seqs.map((seq) => bySeq.get(Number(seq))).filter(Boolean);
  if (elements.length !== seqs.length) return '当前分析要素无法映射全部序号';
  const segments = new Map<string, string>();
  for (const element of elements) {
    const id = String(element.segment_id ?? '').trim();
    const number = Number(element.segment_no);
    const name = String(element.segment_name ?? '').trim();
    const key = id || (Number.isInteger(number) && number > 0
      ? `number:${number}`
      : name ? `name:${name}` : 'unsegmented');
    const label = `${Number.isInteger(number) && number > 0 ? `第 ${number} 段` : '未编号作业段'}${name ? ` · ${name}` : ''}`;
    segments.set(key, label);
  }
  return segments.size === 1
    ? [...segments.values()][0]
    : `检测到跨段引用（需复核）：${[...segments.values()].join('；')}`;
}

function formatActionEconomyText(value?: string | null): string {
  const text = (value ?? '')
    .replace(/^(?:(?:潜在)?改善方向|建议|可考虑)[:：]?\s*/, '')
    .replace(/(?:[，,、；;]\s*)?(?:需|需要|待|应)现场(?:测量|确认|验证)(?:后(?:再)?(?:评估|确认|验证))?[。；，,]?/g, '')
    .replace(/[，,、；;]{2,}/g, '，')
    .replace(/^[，,、；;。:\s]+|[，,、；;。\s]+$/g, '')
    .trim();
  return /^(?:未发现明确机会|暂无明确机会|暂无明确方向)[。.!！]?$/u.test(text) ? '' : text;
}

function actionEconomyCues(actionEconomy?: CaseFiveW['action_economy']) {
  return [
    ['数量', actionEconomy?.quantity],
    ['距离', actionEconomy?.distance],
    ['省力', actionEconomy?.ease],
    ['双手', actionEconomy?.both_hands],
  ].map(([label, value]) => ({ label, value: formatActionEconomyText(value) }))
    .filter((cue) => cue.value);
}

function failureLabel(error?: string | null): string {
  const message = (error ?? '').toLowerCase();
  if (/abort|timeout|timed out/.test(message)) return '识别请求超时或被中断';
  if (/network|fetch|socket/.test(message)) return 'AI 服务或网络连接异常';
  return '识别未完成';
}

export default function AiWastePage(
  { stationId, initialSource }: { stationId: string; initialSource?: AiWasteElementSource },
) {
  const { can } = useAuth();
  const canGenerate = can('suggestion:generate');

  /** 当前来源线页签（缺省按当前版本自动选择；显式 ?source= 优先） */
  const [source, setSource] = useState<AiWasteElementSource>(initialSource ?? 'ai_assisted');
  /** 来源线判定完成前不请求，避免先按默认线拉一次再切线的双请求 */
  const [sourceReady, setSourceReady] = useState(Boolean(initialSource));
  const [data, setData] = useState<AiWasteLatestResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loadRequestId = useRef(0);
  const [activeSection, setActiveSection] = useState<AiWastePageSection>('issues');
  /** 批次历史展开 */
  const [batchesOpen, setBatchesOpen] = useState(false);
  /** v3.51：合并清单（AI 批次条目 + 人工录入条目；AI 关停亦可查） */
  const [itemsData, setItemsData] = useState<AiWasteItemsResult | null>(null);
  /** 来源筛选：all=全部 / ai=AI 识别 / manual=人工录入 */
  const [originFilter, setOriginFilter] = useState<'all' | 'ai' | 'manual'>('all');
  /** 清单范围：latest=最新批次 / all=全部历史批次 */
  const [scopeAll, setScopeAll] = useState(false);
  /** 人工录入表单（null=关闭） */
  const [form, setForm] = useState<{ kind: 'finding'; editing: AiWasteFinding | null } | null>(null);
  /** 知识库面板 */
  const [kbOpen, setKbOpen] = useState(false);
  /** 第 1 步规则浪费基线（确定性触发器，无 LLM） */
  const [ruleWastes, setRuleWastes] = useState<Waste[] | null>(null);
  const [ruleBaselineOpen, setRuleBaselineOpen] = useState(false);
  const [issueSort, setIssueSort] = useState<{ key: IssueSortKey; direction: 1 | -1 }>({
    key: 'review', direction: 1,
  });
  const [issueActionBusyId, setIssueActionBusyId] = useState<string | null>(null);
  const [bulkIssueSelections, setBulkIssueSelections] = useState<Record<string, BulkIssueSelection>>({});
  const [bulkIssueErrors, setBulkIssueErrors] = useState<Record<string, string>>({});
  const [bulkIssueBusy, setBulkIssueBusy] = useState(false);
  const [bulkIssueProgress, setBulkIssueProgress] = useState<{ completed: number; total: number } | null>(null);
  const [analysisRes, setAnalysisRes] = useState<StationAnalysis | null>(null);
  const [analysisSetRefreshKey, setAnalysisSetRefreshKey] = useState(0);
  const [batches, setBatches] = useState<Array<{
    batch_id: string; status: AiWasteLatestResult['status']; version: number;
    element_source: string; element_count: number;
    finding_count: number; issue_count: number; tokens_used: number; model: string | null;
    prompt_version: string | null; error: string | null; created_at: string; completed_at: string | null;
  }>>([]);

  /* 数据加载（受保护：无权限不请求，纪律 #10；按当前页签 source 隔离） */
  const load = useCallback(async (opts?: { keepError?: boolean }) => {
    const requestId = ++loadRequestId.current;
    if (!canGenerate) { setLoading(false); return; }
    if (!sourceReady) { setLoading(false); return; }
    setLoading(true);
    let latest: AiWasteLatestResult | null = null;
    try {
      const res = await api.aiWaste.latest(stationId, source);
      if (requestId !== loadRequestId.current) return;
      latest = res;
      setData(res);
      if (!opts?.keepError) setError(null);
    } catch (err) {
      if (requestId !== loadRequestId.current) return;
      // v3.51：latest 依赖 AI 开关（关闭 → 503）。此时不报错——合并清单 items 仍可查历史批次与人工条目，
      // 「AI 出不来清单」正是需要看历史/人工清单的场景，不能让整个页面挂掉。
      if (err instanceof ApiError && err.status === 404) {
        setData(null);
      } else if (err instanceof ApiError && err.status === 503) {
        setData(null);
        setError(`${err.message}；历史批次与人工条目仍可查看。`);
      } else {
        setError((err as Error).message);
        setData(null);
      }
    }
    // 合并清单（独立请求：AI 关闭或批次缺失都不影响）
    try {
      const itemScope = scopeAll || latest?.status === 'failed' ? 'all' : 'latest';
      const items = await api.aiWaste.items(stationId, {
        origin: 'all', scope: itemScope, source,
      });
      if (requestId !== loadRequestId.current) return;
      setItemsData(items);
      const listedIds = new Set(items.issues.map((issue) => issue.issue_id));
      const actionableIds = new Set(
        items.issues.filter((issue) => bulkActionsForIssue(issue).length > 0)
          .map((issue) => issue.issue_id),
      );
      setBulkIssueSelections((current) => Object.fromEntries(
        Object.entries(current).filter(([issueId]) => actionableIds.has(issueId)),
      ));
      setBulkIssueErrors((current) => Object.fromEntries(
        Object.entries(current).filter(([issueId]) => listedIds.has(issueId)),
      ));
    } catch {
      if (requestId !== loadRequestId.current) return;
      setItemsData(null);
    }
    // 规则浪费基线（失败不影响本页主流程）
    const an = await api.analysis(stationId, getCurrentTaskId() || undefined, source).catch(() => null);
    if (requestId !== loadRequestId.current) return;
    setRuleWastes(an?.wastes ?? null);
    setAnalysisRes(an);
    setAnalysisSetRefreshKey((key) => key + 1);
    setLoading(false);
  }, [stationId, canGenerate, source, scopeAll, sourceReady]);

  /* v3.67：默认按当前版本的实际来源线选择，避免在纯手工工位默认落到 AI 线空态 */
  useEffect(() => {
    if (initialSource) { setSourceReady(true); return; }
    let alive = true;
    api.elements(stationId, undefined, getCurrentTaskId() || undefined)
      .then((res) => {
        if (!alive) return;
        setSource(defaultSourceLine(res.elements, res.version_line));
        setSourceReady(true);
      })
      .catch(() => {
        if (!alive) return;
        setSource('ai_assisted');
        setSourceReady(true);
      });
    return () => { alive = false; };
  }, [stationId, initialSource]);

  useEffect(() => { void load(); }, [load]);

  /* running → 3s 轮询；其余停止 */
  const batchStatus = data?.status ?? null;
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    if (batchStatus === 'running') {
      pollRef.current = setInterval(() => { void load({ keepError: true }); }, 3000);
    }
    return () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } };
  }, [batchStatus, load]);

  /* 页签切换：清空旧线数据/批次历史/提示，load 依赖 source 自动重取 */
  const switchSource = (next: AiWasteElementSource) => {
    if (next === source) return;
    setSource(next);
    setBulkIssueSelections({});
    setBulkIssueErrors({});
    setData(null);
    setItemsData(null);
    setRuleWastes(null);
    setAnalysisRes(null);
    setBatchesOpen(false);
    setBatches([]);
    setError(null);
    setMsg(null);
    setActiveSection('issues');
  };

  const generate = async (forceFresh = false) => {
    setBusy(true); setError(null); setMsg(null);
    try {
      const res = source === 'manual'
        ? await api.aiWaste.generateManual(stationId, forceFresh)
        : await api.aiWaste.generate(stationId, forceFresh);
      const cycleNote = res.analysis_cycle
        ? `（仅分析第 ${res.analysis_cycle.cycle_no} 个完整循环，共 ${res.analysis_cycle.available_cycles} 个可用循环）`
        : '';
      setMsg(res.idempotent_hit
        ? `已存在本版本完整分析结果${cycleNote}：展示历史结果（幂等命中，不重复消耗 tokens）`
        : `AI 诊断与改善分析完成${cycleNote}：识别 ${res.findings?.length ?? 0} 个浪费点，形成 ${res.issues?.length ?? 0} 组问题与 5W2H（全部待审）`);
      setData(res);
      setError(null);
      // v3.51：生成后必须刷新合并清单（items 是独立请求，不刷会停留在生成前的空列表）
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError('识别进行中：该工位已有浪费识别任务执行，请稍候（页面每 3 秒自动刷新）。');
        await load({ keepError: true });
      } else if (err instanceof ApiError && err.status === 400) {
        setError(err.message || (source === 'manual'
          ? '该工位当前版本没有手工分解要素（source=manual）。请先在分解工作台提交手工分解，或切换到「AI 分解线」页签。'
          : '该工位当前版本没有 AI 自动分解写入的要素（source=ai_assisted）。请先做一次 AI 自动分解，或切换到「手工分解线」页签。'));
      } else if (err instanceof ApiError && err.hint) {
        setError(`${err.message}（${err.hint}）`);
      } else {
        const detail = (err as Error).message;
        if (/abort|timeout|timed out/i.test(detail)) {
          setError('识别请求超时或被中断，正在核对批次状态；若批次失败，可重试且会复用该失败批次。');
          await load({ keepError: true });
        } else {
          setError(detail);
        }
      }
    } finally {
      setBusy(false);
    }
  };
  const hasCurrentCompletedBatch = Boolean(
    data?.batch !== null
    && data
    && (data.status === 'done' || data.status === 'done_empty' || data.status === 'done_review')
    && Number(data.version) === Number(analysisRes?.station.version),
  );
  const requestGenerate = () => {
    if (hasCurrentCompletedBatch && !window.confirm(
      '当前任务、来源和版本已有分析结果。重新分析会再次调用 AI 并创建新批次，旧结果会保留。是否继续？',
    )) return;
    void generate(hasCurrentCompletedBatch);
  };

  const mergeUpdatedIssue = (updatedIssue: AiWasteIssue) => {
    setData((current) => current ? {
      ...current,
      issues: current.issues.map((item) => item.issue_id === updatedIssue.issue_id
        ? { ...item, ...updatedIssue }
        : item),
    } : current);
    setItemsData((current) => current ? {
      ...current,
      issues: current.issues.map((item) => item.issue_id === updatedIssue.issue_id
        ? { ...item, ...updatedIssue }
        : item),
    } : current);
  };

  const clearBulkIssueSelection = (issueId: string) => {
    setBulkIssueSelections((current) => {
      const next = { ...current };
      delete next[issueId];
      return next;
    });
    setBulkIssueErrors((current) => {
      const next = { ...current };
      delete next[issueId];
      return next;
    });
  };

  const reviewIssue = async (issue: AiWasteIssue, verdict: 'confirmed' | 'rejected') => {
    let reasonCode: AiWasteReviewReasonCode | undefined;

    if (verdict === 'rejected') {
      const options = REVIEW_REASON_OPTIONS.map((option, index) => `${index + 1}. ${option.label}`).join('\n');
      const defaultReasonNumber = REVIEW_REASON_OPTIONS.findIndex(
        (option) => option.code === DEFAULT_REVIEW_REASON_CODE,
      ) + 1;
      const selection = window.prompt(`请选择问题不成立的原因，输入编号：\n${options}`, String(defaultReasonNumber));
      if (selection === null) return;
      const index = Number(selection.trim()) - 1;
      if (!Number.isInteger(index) || index < 0 || index >= REVIEW_REASON_OPTIONS.length) {
        setError(`请输入 1 到 ${REVIEW_REASON_OPTIONS.length} 之间的原因编号。`);
        return;
      }
      reasonCode = REVIEW_REASON_OPTIONS[index].code;
    }
    const message = verdict === 'confirmed'
      ? '确认该问题成立？复核结论会留档；此操作不创建改善项，预计节省仍为 0。'
      : '确认该问题不成立？所选原因会留档，系统会将其标记为已忽略。';
    if (!window.confirm(message)) return;
    setIssueActionBusyId(issue.issue_id); setError(null); setMsg(null);
    try {
      const updatedIssue = await api.aiWaste.review(issue.issue_id, verdict, verdict === 'rejected'
        ? { reason_code: reasonCode }
        : {});
      mergeUpdatedIssue(updatedIssue);
      clearBulkIssueSelection(issue.issue_id);
      setMsg(verdict === 'confirmed' ? '已记录人工复核：问题成立；尚未创建改善项。' : '已记录人工复核：问题不成立并忽略。');
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setIssueActionBusyId(null);
    }
  };

  const transferIssue = async (issue: AiWasteIssue) => {
    const requiresManualReview = issue.five_w?.assessment_status === 'needs_confirmation';
    const message = requiresManualReview
      ? '该问题已人工核实成立，但 AI 未生成改善措施，节省估算为 0。继续会创建待实施改善项，措施需在改善闭环中由人工补充。是否继续？'
      : '将该问题转入改善闭环并创建待实施改善项？';
    if (!window.confirm(message)) return;
    setIssueActionBusyId(issue.issue_id); setError(null); setMsg(null);
    try {
      const updatedIssue = await api.aiWaste.settle(issue.issue_id, '已确认');
      mergeUpdatedIssue(updatedIssue);
      clearBulkIssueSelection(issue.issue_id);
      setMsg('问题已转入改善闭环；请在改善闭环中补充或审核措施。');
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setIssueActionBusyId(null);
    }
  };

  const ignoreIssue = async (issue: AiWasteIssue) => {
    if (!window.confirm('确认忽略该问题？忽略后不会创建改善项。')) return;
    setIssueActionBusyId(issue.issue_id); setError(null); setMsg(null);
    try {
      const updatedIssue = await api.aiWaste.settle(issue.issue_id, '已忽略');
      mergeUpdatedIssue(updatedIssue);
      clearBulkIssueSelection(issue.issue_id);
      setMsg('问题已忽略。');
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setIssueActionBusyId(null);
    }
  };

  const submitBulkIssueActions = async () => {
    if (selectedBulkCount === 0) {
      setError('请先选择需要批量处理的问题。');
      return;
    }
    if (configuredBulkCount !== selectedBulkCount) {
      setError('请为每个选中问题指定处理方式；选择“不成立”时还必须选择原因。');
      return;
    }

    const actionCount = (action: BulkIssueAction) =>
      selectedBulkEntries.filter(([, selection]) => selection.action === action).length;
    const confirmMessage = [
      `即将批量提交 ${selectedBulkCount} 项：`,
      `转入改善 ${actionCount('transfer')} 项；确认成立并转入改善 ${actionCount('confirm_and_transfer')} 项；`,
      `判定不成立 ${actionCount('reject')} 项；忽略 ${actionCount('ignore')} 项。`,
      '不成立操作会记录所选原因；忽略不会记录不成立原因。是否继续？',
    ].join('\n');
    if (!window.confirm(confirmMessage)) return;

    setBulkIssueBusy(true);
    setBulkIssueProgress({ completed: 0, total: selectedBulkCount });
    setError(null);
    setMsg(null);
    const outcomes: BulkIssueOutcome[] = [];
    for (const [issueId, selection] of selectedBulkEntries) {
      const issue = issues.find((item) => item.issue_id === issueId);
      if (!issue) {
        outcomes.push({ issueId, error: '该问题已不在当前清单中，请刷新后重试。' });
        setBulkIssueProgress({ completed: outcomes.length, total: selectedBulkCount });
        continue;
      }
      const action = selection.action;
      if (!action) {
        outcomes.push({ issueId, error: '尚未指定处理方式。' });
        setBulkIssueProgress({ completed: outcomes.length, total: selectedBulkCount });
        continue;
      }

      try {
        if (action === 'transfer') {
          outcomes.push({ issueId, updatedIssue: await api.aiWaste.settle(issueId, '已确认') });
        } else if (action === 'ignore') {
          outcomes.push({ issueId, updatedIssue: await api.aiWaste.settle(issueId, '已忽略') });
        } else if (action === 'reject') {
          if (!selection.reason_code) {
            outcomes.push({ issueId, error: '判定不成立必须选择原因。' });
          } else {
            outcomes.push({
              issueId,
              updatedIssue: await api.aiWaste.review(issueId, 'rejected', { reason_code: selection.reason_code }),
            });
          }
        } else {
          const reviewedIssue = await api.aiWaste.review(issueId, 'confirmed', {});
          try {
            outcomes.push({ issueId, updatedIssue: await api.aiWaste.settle(issueId, '已确认') });
          } catch (err) {
            outcomes.push({
              issueId,
              updatedIssue: reviewedIssue,
              retryAction: 'transfer',
              error: `已记录“问题成立”，但转入改善失败：${err instanceof Error ? err.message : String(err)}`,
            });
          }
        }
      } catch (err) {
        outcomes.push({ issueId, error: err instanceof Error ? err.message : String(err) });
      }
      setBulkIssueProgress({ completed: outcomes.length, total: selectedBulkCount });
    }

    const failures: Record<string, string> = {};
    let succeeded = 0;
    for (const outcome of outcomes) {
      if (outcome.updatedIssue) mergeUpdatedIssue(outcome.updatedIssue);
      if (outcome.error) failures[outcome.issueId] = outcome.error;
      else succeeded += 1;
    }
    setBulkIssueErrors(failures);
    setBulkIssueSelections((current) => {
      const next = { ...current };
      for (const outcome of outcomes) {
        if (!outcome.error) {
          delete next[outcome.issueId];
        } else if (outcome.retryAction) {
          next[outcome.issueId] = { action: outcome.retryAction };
        } else if (bulkIssueSelections[outcome.issueId]) {
          next[outcome.issueId] = bulkIssueSelections[outcome.issueId];
        }
      }
      return next;
    });

    await load();
    const failed = outcomes.length - succeeded;
    setMsg(succeeded > 0 ? `批量处理完成：成功 ${succeeded} 项${failed > 0 ? `，失败 ${failed} 项` : ''}。` : null);
    setError(failed > 0 ? `${failed} 项未完成；请查看对应问题行的说明，可处理的失败项会保留以便重试。` : null);
    setBulkIssueBusy(false);
    setBulkIssueProgress(null);
  };

  /* v3.51：删除人工条目（AI 产出服务端 409 兜底，前端也不给入口） */
  const removeFinding = async (f: AiWasteFinding) => {
    if (!window.confirm(`删除该人工浪费点？\n\n${f.evidence.slice(0, 60)}`)) return;
    setError(null); setMsg(null);
    try {
      await api.aiWaste.deleteFinding(f.finding_id);
      setMsg('已删除人工浪费点');
      await load();
    } catch (err) { setError((err as Error).message); }
  };
  /* 批次历史展开（按当前页签 source 隔离） */
  const toggleBatches = async () => {
    if (batchesOpen) { setBatchesOpen(false); return; }
    try {
      const res = await api.aiWaste.batches(stationId, source);
      setBatches(res.batches ?? []);
      setBatchesOpen(true);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  /* v3.51：清单取合并视图（AI 批次条目 + 人工录入条目），按来源筛选后渲染——
     无人工条目时与 latest 完全等价（既有 UI 回归的表格/卡片计数不变） */
  const allFindings = itemsData?.findings ?? data?.findings ?? [];
  const allIssues = itemsData?.issues ?? data?.issues ?? [];
  const findings = originFilter === 'all' ? allFindings : allFindings.filter((f) => (f.origin ?? 'ai') === originFilter);
  const issues = originFilter === 'all' ? allIssues : allIssues.filter((i) => (i.origin ?? 'ai') === originFilter);
  const manualCount = allFindings.filter((f) => f.origin === 'manual').length
    + allIssues.filter((i) => i.origin === 'manual').length;
  const aiCount = allFindings.length + allIssues.length - manualCount;
  const summary = data?.summary ?? null;

  /* 5W2H 逐问题关联要素性质、浪费点和确定性规则证据；不把证据或措施伪装成 5W2H 答案。 */
  const activeEls = ((analysisRes?.elements ?? []) as any[]).filter((e) => Number(e.outlier_flag) === 0);
  const inputElementCount = analysisRes ? activeEls.length : null;
  const bySeq = new Map<number, any>(activeEls.map((e) => [Number(e.seq), e]));
  const involvedTotal = Math.round((data?.findings ?? []).reduce((a, f) => a + Number(f.involved_s ?? 0), 0) * 100) / 100;
  const ctNow = Number(data?.ct ?? analysisRes?.metrics?.ct ?? 0);
  const involvedPct = ctNow > 0 ? Math.round((involvedTotal / ctNow) * 10000) / 100 : 0;
  const issueRows = issues.map((issue: AiWasteIssue) => {
    const els = issue.element_seqs.map((q) => bySeq.get(Number(q))).filter(Boolean);
    const natures = [...new Set(els.map((e) => String(e.va_effective ?? e.va_class ?? '')))].filter(Boolean);
    const nature = natures.length > 1 ? natures.join('+') : (natures[0] || '待判定');
    const linkedFinding = (issue.finding_id
      ? findings.find((f) => f.finding_id === issue.finding_id)
      : undefined) ?? findings.find((f) => f.waste_type === issue.waste_type
      && issue.element_seqs.some((q) => f.element_seqs.includes(q)));
    const ruleEvidence = (ruleWastes ?? []).filter((w) => w.waste === issue.waste_type
      && (issue.element_seqs.length === 0 || w.seqs.some((q) => issue.element_seqs.includes(q))));
    const promptVersion = issue.prompt_version
      ?? (issue.batch_id === data?.batch_id ? data?.prompt_version : null);
    return {
      issue,
      questions: questionsFor(nature),
      linkedFinding,
      ruleEvidence,
      segmentAttribution: segmentAttributionFor(issue.element_seqs, promptVersion, issue.origin, bySeq),
    };
  });
  const selectableIssueRows = issueRows.filter(({ issue }) => bulkActionsForIssue(issue).length > 0);
  const selectedBulkEntries = Object.entries(bulkIssueSelections);
  const selectedBulkCount = selectedBulkEntries.length;
  const configuredBulkCount = selectedBulkEntries.filter(([, selection]) => (
    selection.action !== null
    && (selection.action !== 'reject' || Boolean(selection.reason_code))
  )).length;
  const visibleIssueIds = new Set(issues.map((issue) => issue.issue_id));
  const selectedVisibleBulkCount = selectedBulkEntries.filter(([issueId]) => visibleIssueIds.has(issueId)).length;
  const allVisibleSelectableIssuesSelected = selectableIssueRows.length > 0
    && selectableIssueRows.every(({ issue }) => Boolean(bulkIssueSelections[issue.issue_id]));
  const sortedIssueRows = [...issueRows].sort((a, b) => {
    let order = 0;
    switch (issueSort.key) {
      case 'review': {
        const rank = (row: typeof issueRows[number]) => row.issue.requires_manual_review
          && row.issue.status === '待处理' ? 0
          : row.issue.status === '待处理' ? 1
            : row.issue.status === '已复核' ? 2
              : row.issue.status === '已确认' ? 3 : 4;
        order = rank(a) - rank(b);
        break;
      }
      case 'problem':
        order = a.issue.problem.localeCompare(b.issue.problem, 'zh-CN');
        break;
    }
    if (order === 0) order = a.issue.waste_type.localeCompare(b.issue.waste_type, 'zh-CN')
      || (a.issue.element_seqs[0] ?? 0) - (b.issue.element_seqs[0] ?? 0)
      || a.issue.issue_id.localeCompare(b.issue.issue_id);
    return order * issueSort.direction;
  });
  const toggleIssueSort = (key: IssueSortKey) => {
    setIssueSort((current) => current.key === key
      ? { key, direction: current.direction === 1 ? -1 : 1 }
      : { key, direction: 1 });
  };
  const issueSortButton = (key: IssueSortKey, label: string) => (
    <button type="button" className="aw-issue-sort" onClick={() => toggleIssueSort(key)}
      aria-label={`按${label}排序`}>
      {label} {issueSort.key === key ? (issueSort.direction === 1 ? '↑' : '↓') : '↕'}
    </button>
  );
  const needsReviewCount = issueRows.filter(({ issue }) =>
    issue.status === '待处理' && issue.requires_manual_review).length;

  if (!canGenerate) {
    return <div className="card empty">当前角色无浪费识别权限（缺少 suggestion:generate）。浪费识别仅对 IE 工程师及以上角色开放。</div>;
  }

  return (
    <div className="aw-page">
      <div className="page-head">
        <h1>浪费识别</h1>
        {/* 当前分析结果的工位版本 */}
        <span className="muted mono" style={{ fontSize: 12 }} title="识别结果对应的工位版本">v{data?.version ?? '—'}</span>
        <span className="tag t-blue">第 2 步 / 5</span>
        <span className="sub">
          查看本次识别问题并完成人工复核；证据和 5W2H 可按需展开。
        </span>
        <div className="spacer" />
        <details className="aw-more-tools">
          <summary>更多工具</summary>
          <div className="aw-more-tools-menu">
            <button type="button" className="btn sm ghost" title="手工新增一条浪费点（数字由服务端计算）"
              onClick={() => setForm({ kind: 'finding', editing: null })}>
              ＋人工补充浪费点
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setKbOpen((v) => !v)}>
              {kbOpen ? '收起知识库' : '浪费识别知识库'}
            </button>
          </div>
        </details>
        <button className="btn primary sm" disabled={busy || loading || !sourceReady || batchStatus === 'running'}
          title={hasCurrentCompletedBatch ? '将新建批次，保留原结果；会再次调用 AI' : '对当前来源线执行完整浪费识别、全要素 5W2H 与动作经济分析'}
          onClick={requestGenerate}>
          {busy ? '分析中…' : batchStatus === 'running' ? '识别进行中…'
            : batchStatus === 'failed' ? '重试失败批次'
              : hasCurrentCompletedBatch ? '重新分析（新批次）' : '开始分析'}
        </button>
      </div>

      {/* ---------- v3.51 人工录入表单 ---------- */}
      {form && (
        <AiWasteManualDialog
          stationId={stationId}
          kind={form.kind}
          wasteTypes={itemsData?.waste_types ?? []}
          editing={form.editing}
          onClose={() => setForm(null)}
          onSaved={() => void load()}
        />
      )}

      {/* ---------- v3.51 知识库面板 ---------- */}
      {kbOpen && <AiWasteKbPanel stationId={stationId} />}

      <div className="aw-context-bar">
        <span className="muted">分析来源</span>
        <div className="aw-source-switch" role="group" aria-label="分析来源">
          <button type="button" className={`btn sm${source === 'ai_assisted' ? ' primary' : ''}`}
            title="当前任务与版本中可供浪费识别的 AI 分解要素数（不含异常项）"
            aria-pressed={source === 'ai_assisted'} disabled={bulkIssueBusy}
            onClick={() => switchSource('ai_assisted')}>
            AI 分解{data?.source_availability ? `（${data.source_availability.ai_assisted ?? '未知'}）` : ''}
          </button>
          <button type="button" className={`btn sm${source === 'manual' ? ' primary' : ''}`}
            title="当前任务与版本中可供浪费识别的手工分解要素数（不含异常项）"
            aria-pressed={source === 'manual'} disabled={bulkIssueBusy}
            onClick={() => switchSource('manual')}>
            手工分解{data?.source_availability ? `（${data.source_availability.manual ?? '未知'}）` : ''}
          </button>
        </div>
        <span className="muted">本次可分析要素 {inputElementCount ?? '—'}</span>
        <details className="aw-advanced-filters">
          <summary>筛选与历史{scopeAll || originFilter !== 'all' ? ' · 已启用' : ''}</summary>
          <div className="aw-advanced-filter-content">
            <span className="muted">显示</span>
            {([
              ['all', `全部（${aiCount + manualCount}）`],
              ['ai', `AI 识别（${aiCount}）`],
              ['manual', `人工补充（${manualCount}）`],
            ] as const).map(([k, label]) => (
              <button key={k} type="button" className={`btn sm${originFilter === k ? ' primary' : ''}`}
                disabled={bulkIssueBusy}
                onClick={() => {
                  setOriginFilter(k);
                  setBulkIssueSelections({});
                  setBulkIssueErrors({});
                }}>{label}</button>
            ))}
            <label>
              <input type="checkbox" checked={scopeAll || batchStatus === 'failed'}
                disabled={batchStatus === 'failed' || bulkIssueBusy}
                onChange={(e) => {
                  setScopeAll(e.target.checked);
                  setBulkIssueSelections({});
                  setBulkIssueErrors({});
                }} />
              含全部历史批次
            </label>
          </div>
        </details>
      </div>

      {error && <div className="error-banner">{error}</div>}
      {msg && <div className="success-banner">{msg}</div>}

      {/* v3.61：AI 调用全局横幅（统一反馈件）。两种形态：本次点击发起的同步调用 /
         后台批次执行中（重进页面或 409 后接上，3 秒轮询）——结果都落本页清单 */}
      <AiCallBanner active={busy} label="正在执行浪费识别" phase="LLM 生成中，通常需要数十秒，请勿离开本页" />
      <AiCallBanner active={!busy && batchStatus === 'running'} label="浪费识别批次执行中"
        phase="结果将写入本页清单 · 每 3 秒自动刷新" />

      {/* ---------- 批次状态条 ---------- */}
      {data && data.batch !== null && (
        <div className="card aw-batch-bar" style={{ padding: '10px 14px', marginBottom: 12 }}>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className={`tag ${AW_BATCH_META[data.status]?.cls ?? 't-gray'}`}>{AW_BATCH_META[data.status]?.label ?? data.status}</span>
            {(data.status === 'done' || data.status === 'done_review') && (
              <span className="muted">
                完成于 {data.completed_at ? String(data.completed_at).slice(0, 19).replace('T', ' ') : '—'}
                {' · '}浪费证据 {data.finding_count} · 问题 {data.issue_count} 条
              </span>
            )}
            {(data.status === 'done' || data.status === 'done_review') && (
              <details className="aw-batch-technical">
                <summary>识别详情</summary>
                v{data.version} · 批次 {data.batch_id?.slice(0, 8)}
                {' · '}
                模型 <span className="mono">{data.model ?? '—'}</span>
                {' · '}tokens {Number(data.tokens_used ?? 0).toLocaleString()}
              </details>
            )}
            {data.status === 'done_review' && (
              <div className="note" role="status" style={{ flexBasis: '100%' }}>
                本批保留了可用结果，但存在需要人工复核的质量校验项；待复核条目不会计入预计节省。{data.error ? ` 复核原因：${data.error.replace(/^需人工复核：/, '')}` : ''}
              </div>
            )}
            {data.status === 'done_empty' && (
              <span className="muted">本次没有符合白名单的浪费点；如需再次调用 AI，请使用「重新分析（新批次）」。</span>
            )}
            {data.status === 'failed' && (
              <div className="aw-failure">
                <span className="muted" style={{ color: 'var(--red)' }}>
                  失败原因：{failureLabel(data.error)}。可重试，且会复用该失败批次。
                </span>
                {data.error && (
                  <details className="muted">
                    <summary>查看技术详情</summary>
                    <pre>{data.error}</pre>
                  </details>
                )}
              </div>
            )}
            {data.status === 'running' && (
              <span className="muted">识别执行中，本页每 3 秒自动刷新…</span>
            )}
          </div>
        </div>
      )}
      {data?.status === 'failed' && itemsData?.scope === 'all' && (
        <div className="muted" style={{ margin: '-4px 0 12px', fontSize: 12 }}>
          当前最新批次失败；下方保留同任务、同来源线的历史识别结果，问题卡片标明各自版本与批次。
        </div>
      )}
      {data?.status === 'failed' && itemsData !== null && findings.length + issues.length === 0 && (
        <div className="card empty">
          当前失败批次没有可显示的问题或浪费点；规则浪费基线仍保留。可点击“重试失败批次”，重试会复用此批次。
        </div>
      )}
      <div className="aw-workspace-tabs" role="group" aria-label="浪费识别工作区">
        <button type="button" aria-pressed={activeSection === 'issues'}
          id="aw-tab-issues" aria-controls="aw-section-issues" onClick={() => setActiveSection('issues')}>
          问题清单 <span>{issueRows.length}</span>
        </button>
        <button type="button" aria-pressed={activeSection === 'collection'}
          id="aw-tab-collection" aria-controls="aw-section-collection" onClick={() => setActiveSection('collection')}>
          累计清单
        </button>
        <button type="button" aria-pressed={activeSection === 'diagnostics'}
          id="aw-tab-diagnostics" aria-controls="aw-section-diagnostics" onClick={() => setActiveSection('diagnostics')}>
          诊断与历史
        </button>
      </div>

      <section id="aw-section-collection" className="aw-tab-panel"
        hidden={activeSection !== 'collection'}>
          <AiWasteAnalysisSetPanel
            stationId={stationId}
            source={source}
            refreshKey={analysisSetRefreshKey}
            writable={canGenerate}
          />
      </section>

      <section id="aw-section-issues" className="aw-tab-panel"
        hidden={activeSection !== 'issues'}>
      {(!data || data.batch === null) && !loading && findings.length + issues.length === 0 && (
        <div className="card empty">
          {originFilter !== 'all' || scopeAll ? (
            <>当前筛选范围没有可显示的问题。可调整“筛选与历史”，或开始新一轮识别。</>
          ) : source === 'manual' ? (
            <>
              {inputElementCount === null
                ? '正在读取手工分解要素；请稍后点击「开始分析」。'
                : inputElementCount > 0
                  ? <>已读取 {inputElementCount} 个可分析的手工分解要素，目前还没有浪费识别结果；点击「开始分析」。</>
                  : '当前版本没有可分析的手工分解要素：确认分解工作台已提交手工要素后，再点击「开始分析」。'}
              {/* v3.48 跨线提示：当前线无数据但另一条线有要素时，给出一键切换 */}
              {(data?.source_availability?.ai_assisted ?? 0) > 0 && (
                <div className="muted" style={{ marginTop: 6, fontSize: 12 }}>
                  该工位还有 {data?.source_availability?.ai_assisted} 个 AI 自动分解写入的要素 ·
                  <button type="button" className="wb-inline-link" style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline' }}
                    onClick={() => switchSource('ai_assisted')}>切换到「AI 分解线」</button>
                </div>
              )}
            </>
          ) : (
            <>
              当前版本还没有 AI 分解线识别结果：点击「开始分析」；若要分析手工分解要素，请切换到「手工分解线」。
              {(data?.source_availability?.manual ?? 0) > 0 && (
                <div className="muted" style={{ marginTop: 6, fontSize: 12 }}>
                  检测到该工位有 {data?.source_availability?.manual} 个<b>手工分解</b>写入的要素 ·
                  <button type="button" className="wb-inline-link" style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline' }}
                    onClick={() => switchSource('manual')}>切换到「手工分解线」识别</button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ---------- 识别摘要（P1-3：数字全部取服务端 summary 字段，前端零计算） ---------- */}
      {data && data.batch !== null && summary && originFilter === 'all' && !scopeAll && manualCount === 0 && (
        <div className="card aw-section" style={{ marginBottom: 12, padding: '10px 14px' }}>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <b style={{ fontSize: 13 }}>浪费类型</b>
            {Object.entries(summary.by_type).map(([wt, n]) => (
              <span key={wt} className="tag t-gray">{wt} × {n}</span>
            ))}
            {Object.keys(summary.by_type).length === 0 && <span className="muted">暂无浪费点分布</span>}
            <span className="spacer" />
            <span className="muted">涉及 <b>{involvedTotal}</b> s · CT <b>{involvedPct}</b>%</span>
          </div>
        </div>
      )}

      {/* ---------- 问题清单：默认复核优先；证据与 5W2H 按需展开 ---------- */}
      {issueRows.length > 0 && (
        <div className="card aw-section" style={{ marginBottom: 14 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0 }}>识别问题（{issueRows.length}）</h3>
            <span className="muted" style={{ fontSize: 12 }}>
              {needsReviewCount > 0 ? `${needsReviewCount} 项待现场复核 · ` : ''}
              展开“依据与记录”查看证据和 5W2H。
            </span>
          </div>
          {selectableIssueRows.length > 0 && (
            <div className="aw-bulk-toolbar">
              <label>
                <input
                  type="checkbox"
                  checked={allVisibleSelectableIssuesSelected}
                  disabled={bulkIssueBusy || issueActionBusyId !== null}
                  aria-label="选择当前筛选下所有可批量处理的问题"
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setBulkIssueSelections((current) => {
                      const next = { ...current };
                      for (const { issue } of selectableIssueRows) {
                        if (checked) next[issue.issue_id] = next[issue.issue_id] ?? { action: null };
                        else delete next[issue.issue_id];
                      }
                      return next;
                    });
                    setBulkIssueErrors({});
                  }}
                />
                当前筛选下可批量处理 {selectableIssueRows.length} 项
              </label>
              <span className="muted">
                已选 {selectedVisibleBulkCount} 项 · 已指定处理方式 {configuredBulkCount} 项
              </span>
              <button
                type="button"
                className="btn sm primary"
                disabled={bulkIssueBusy || issueActionBusyId !== null
                  || selectedBulkCount === 0 || configuredBulkCount !== selectedBulkCount}
                onClick={() => void submitBulkIssueActions()}
              >
                {bulkIssueBusy
                  ? `批量处理中 ${bulkIssueProgress?.completed ?? 0}/${bulkIssueProgress?.total ?? selectedBulkCount}`
                  : `提交选中项（${selectedBulkCount}）`}
              </button>
            </div>
          )}
          <div className="table-scroll aw-issue-table-scroll" style={{ marginTop: 10 }}>
            <table className="dash-table aw-issue-table">
              <colgroup>
                <col style={{ width: '4%' }} />
                <col style={{ width: '4%' }} />
                <col style={{ width: '27%' }} />
                <col style={{ width: '21%' }} />
                <col style={{ width: '21%' }} />
                <col style={{ width: '23%' }} />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">选择</th>
                  <th scope="col">编号</th>
                  <th>{issueSortButton('problem', '识别问题')}</th>
                  <th>依据与记录</th>
                  <th>改善线索</th>
                  <th>{issueSortButton('review', '状态 / 操作')}</th>
                </tr>
              </thead>
              <tbody>
                {sortedIssueRows.map(({ issue, questions, linkedFinding, ruleEvidence, segmentAttribution }, rowIndex) => {
                  const actionCues = actionEconomyCues(issue.five_w?.action_economy);
                  const bulkSelection = bulkIssueSelections[issue.issue_id];
                  const bulkActions = bulkActionsForIssue(issue);
                  return (
                    <tr key={issue.issue_id}
                      className={issue.status === '已确认' || issue.status === '已忽略' ? 'aw-issue-row-decided' : ''}>
                      <td className="aw-issue-select">
                        {bulkActions.length > 0 && (
                          <input
                            type="checkbox"
                            checked={Boolean(bulkSelection)}
                            disabled={bulkIssueBusy || issueActionBusyId !== null}
                            aria-label={`选择问题 ${rowIndex + 1}：${issue.problem}`}
                            onChange={(event) => {
                              const checked = event.target.checked;
                              setBulkIssueSelections((current) => {
                                const next = { ...current };
                                if (checked) next[issue.issue_id] = next[issue.issue_id] ?? { action: null };
                                else delete next[issue.issue_id];
                                return next;
                              });
                              setBulkIssueErrors((current) => {
                                const next = { ...current };
                                delete next[issue.issue_id];
                                return next;
                              });
                            }}
                          />
                        )}
                      </td>
                      <td className="aw-issue-number">{rowIndex + 1}</td>
                      <td className="aw-issue-problem-cell" title={issue.problem}>
                        <span className="tag t-gray aw-issue-type">{issue.waste_type}</span>
                        {issue.problem?.trim() || <span className="muted">待补充问题描述</span>}
                      </td>
                      <td>
                        <details className="aw-issue-details">
                          <summary>查看证据</summary>
                          <div className="aw-issue-evidence">
                            <div><span className="tag t-blue">来源段</span><span>{segmentAttribution}</span></div>
                            {issue.five_w?.evidence && (
                              <div><span className="tag t-blue">要素原文</span><span>{issue.five_w.evidence}</span></div>
                            )}
                            {linkedFinding && (
                              <div><span className="tag t-blue">浪费证据</span><span>{linkedFinding.evidence || '待补充证据'}</span></div>
                            )}
                            {ruleEvidence.map((w, index) => (
                              <div key={`${w.id}-${index}`}>
                                <span className="tag t-red">规则信号</span><span>{w.evidence || '待补充证据'}</span>
                                <span className="muted mono">#{w.seqs.join(', ')}</span>
                              </div>
                            ))}
                            {!linkedFinding && ruleEvidence.length === 0 && !issue.five_w?.evidence && (
                              <div className="muted">当前没有关联证据；后台校验仍要求证据锚点。</div>
                            )}
                          </div>
                        </details>
                        <details className="aw-issue-details">
                          <summary>查看 5W2H{issue.five_w?._draft ? ' · 草稿待补充' : ''}</summary>
                          <div className="aw-issue-fivew">
                            {humanReviewReason(issue) && (
                              <div className="aw-review-note">{humanReviewReason(issue)}</div>
                            )}
                            <div className="aw-issue-questions">{questions}</div>
                            {issue.status === '已复核' && issue.five_w?.assessment_status === 'needs_confirmation' && (
                              <div className="tag t-teal">人工已核实问题成立；改善措施需在闭环中补充。</div>
                            )}
                            {issue.status === '待处理' && issue.requires_manual_review && (
                              <div className="tag t-amber">
                                {issue.five_w?.assessment_status === 'needs_confirmation'
                                  ? '证据不足，需现场确认后再形成改善措施'
                                  : '存在待复核校验信号，请先确认问题是否成立。'}
                              </div>
                            )}
                            <div className="aw-fivew-grid">
                              {FIVE_W_FIELDS.map((field) => {
                                const value = String(issue.five_w?.[field.key] ?? '').trim();
                                return (
                                  <div key={field.key} className={`aw-fivew-item${value ? '' : ' missing'}`}>
                                    <b>{field.label}</b><div>{value || '待补充'}</div>
                                  </div>
                                );
                              })}
                            </div>
                            {issue.five_w?.feasibility_basis && (
                              <div className="muted">可行性依据：{issue.five_w.feasibility_basis}</div>
                            )}
                          </div>
                        </details>
                        <details className="aw-issue-details">
                          <summary>来源信息</summary>
                          <div className="aw-issue-provenance">
                            {issue.origin === 'manual' ? '人工补充' : 'AI 识别'}
                            {' · '}v{issue.version} · 批次 {issue.batch_id?.slice(0, 8) ?? '人工'}
                            {issue.status === '已复核' && (
                              <div>{issue.reviewed_by ?? '人工'} · {issue.reviewed_at
                                ? String(issue.reviewed_at).slice(0, 16).replace('T', ' ')
                                : '已记录'}</div>
                            )}
                          </div>
                        </details>
                      </td>
                      <td>
                        <div className="aw-action-cues">
                          {actionCues.length > 0 ? actionCues.map(({ label, value }) => (
                            <span className="aw-action-cue" key={label}><b>{label}</b>{value}</span>
                          )) : <span className="muted">暂无明确方向</span>}
                          {issue.five_w?.feasibility && (
                            <span className="tag t-gray aw-feasibility-tag">
                              {FEASIBILITY_LABEL[issue.five_w.feasibility]}
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="aw-issue-actions">
                          <span className={`tag ${issue.status === '已确认' || issue.status === '已复核'
                            ? 't-teal' : issue.status === '已忽略' ? 't-gray' : 't-amber'}`}>
                            {issue.status === '待处理' && issue.requires_manual_review
                              ? '待现场复核' : issue.status === '已复核' ? '人工已核实' : issue.status}
                          </span>
                          {bulkSelection ? (
                            <div className="aw-bulk-row-actions">
                              <select
                                aria-label={`问题 ${rowIndex + 1} 的批量处理方式`}
                                value={bulkSelection.action ?? ''}
                                disabled={bulkIssueBusy}
                                onChange={(event) => {
                                  const action = event.target.value as BulkIssueAction | '';
                                  if (action && !bulkActions.includes(action)) return;
                                  setBulkIssueSelections((current) => ({
                                    ...current,
                                    [issue.issue_id]: {
                                      action: action || null,
                                      reason_code: action === 'reject'
                                        ? current[issue.issue_id]?.reason_code
                                        : undefined,
                                    },
                                  }));
                                  setBulkIssueErrors((current) => {
                                    const next = { ...current };
                                    delete next[issue.issue_id];
                                    return next;
                                  });
                                }}
                              >
                                <option value="">选择处理方式…</option>
                                {bulkActions.map((action) => (
                                  <option key={action} value={action}>
                                    {action === 'transfer' ? '转入改善'
                                      : action === 'confirm_and_transfer' ? '确认成立并转入改善'
                                        : action === 'reject' ? '不成立（选原因）'
                                          : '忽略（不记录原因）'}
                                  </option>
                                ))}
                              </select>
                              {bulkSelection.action === 'reject' && (
                                <select
                                  aria-label={`问题 ${rowIndex + 1} 的不成立原因`}
                                  value={bulkSelection.reason_code ?? ''}
                                  disabled={bulkIssueBusy}
                                  onChange={(event) => {
                                    const reasonCode = event.target.value as AiWasteReviewReasonCode | '';
                                    setBulkIssueSelections((current) => ({
                                      ...current,
                                      [issue.issue_id]: {
                                        ...current[issue.issue_id],
                                        reason_code: reasonCode || undefined,
                                      },
                                    }));
                                  }}
                                >
                                  <option value="">选择不成立原因…</option>
                                  {REVIEW_REASON_OPTIONS.map((option) => (
                                    <option key={option.code} value={option.code}>{option.label}</option>
                                  ))}
                                </select>
                              )}
                              {bulkIssueErrors[issue.issue_id] && (
                                <span className="aw-bulk-row-error" role="alert">
                                  {bulkIssueErrors[issue.issue_id]}
                                </span>
                              )}
                            </div>
                          ) : issue.status === '待处理' && issue.requires_manual_review ? (
                            <>
                              <button type="button" className="btn sm primary"
                                disabled={issueActionBusyId !== null || bulkIssueBusy}
                                onClick={() => void reviewIssue(issue, 'confirmed')}>
                                确认问题成立
                              </button>
                              <button type="button" className="btn sm ghost"
                                disabled={issueActionBusyId !== null || bulkIssueBusy}
                                onClick={() => void reviewIssue(issue, 'rejected')}
                                title="判定该待复核问题识别不成立：必须选择原因并写入人工复核轨迹；状态会变为已忽略，不创建改善项。">
                                不成立
                              </button>
                            </>
                          ) : issue.status === '已复核' ? (
                            <button type="button" className="btn sm primary"
                              disabled={issueActionBusyId !== null || bulkIssueBusy}
                              onClick={() => void transferIssue(issue)}>
                              转入改善
                            </button>
                          ) : issue.status === '待处理' ? (
                            <>
                              <button type="button" className="btn sm primary"
                                disabled={issueActionBusyId !== null || bulkIssueBusy}
                                onClick={() => void transferIssue(issue)}>
                                转入改善
                              </button>
                              <button type="button" className="btn sm ghost"
                                disabled={issueActionBusyId !== null || bulkIssueBusy}
                                title="不作成立/不成立判断，直接忽略；不记录复核原因，也不会创建改善项。"
                                onClick={() => void ignoreIssue(issue)}>忽略问题</button>
                            </>
                          ) : <span className="muted">—</span>}
                          {!bulkSelection && bulkIssueErrors[issue.issue_id] && (
                            <span className="aw-bulk-row-error" role="alert">
                              {bulkIssueErrors[issue.issue_id]}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {findings.length > 0 && issues.length === 0 && (
        <div className="card empty" style={{ marginBottom: 14 }}>
          已找到 {findings.length} 条浪费证据，但尚无对应问题；可在“诊断与历史”查看证据明细。
        </div>
      )}
      <div className="aw-next-step">
        <span className="muted">确认问题后，可转入改善闭环继续补充和审核措施。</span>
        <a className="btn primary sm" href={taskRouteHref(`#/cases/${encodeURIComponent(stationId)}`)}>打开改善闭环 →</a>
        <a className="btn sm" href={taskRouteHref(`#/ai-suggestions/${encodeURIComponent(stationId)}${source ? `?source=${source}` : ''}`)}>查看 AI 建议</a>
      </div>
      </section>

      <section id="aw-section-diagnostics" className="aw-tab-panel"
        hidden={activeSection !== 'diagnostics'}>
      <div className="aw-diagnostics-head">
        <h2>诊断与历史</h2>
        <span className="muted">规则信号、置信度、浪费证据与批次记录</span>
      </div>
      {(itemsData?.calibration_summary || data?.calibration_summary) && (
        <div className="card aw-section" style={{ marginBottom: 12, padding: '10px 14px' }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <b style={{ fontSize: 13 }}>置信度与审核信号</b>
            {(itemsData?.calibration_summary || data?.calibration_summary)?.note && (
              <span className="muted" style={{ fontSize: 12 }}>
                {(itemsData?.calibration_summary || data?.calibration_summary)?.note}
              </span>
            )}
            {Object.entries((itemsData?.calibration_summary || data?.calibration_summary)?.by_waste_type ?? {}).map(([wasteType, calibration]) => (
              <span
                key={wasteType}
                className={`tag ${calibration.status === 'calibrating' ? 't-teal' : 't-amber'}`}
                title={`采纳 ${calibration.accepted_count} / 拒绝 ${calibration.rejected_count}；忽略项不计入样本`}
              >
                {wasteType} · {calibration.sample_count}/{(itemsData?.calibration_summary || data?.calibration_summary)?.minimum_samples ?? 5} 条
              </span>
            ))}
          </div>
          {(itemsData?.cycle_confidence_context || data?.cycle_confidence_context)?.required_count !== null && (
            <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
              循环样本：
              {(itemsData?.cycle_confidence_context || data?.cycle_confidence_context)?.sample_count ?? 0}/
              {(itemsData?.cycle_confidence_context || data?.cycle_confidence_context)?.required_count ?? '—'}
              {(itemsData?.cycle_confidence_context || data?.cycle_confidence_context)?.cv != null
                ? ` · CV ${(Number((itemsData?.cycle_confidence_context || data?.cycle_confidence_context)?.cv) * 100).toFixed(1)}%`
                : ''}
            </div>
          )}
        </div>
      )}
      {/* ---------- 规则浪费基线（第 1 步触发器输出，本页在此之上叠加 AI/人工） ---------- */}
      {ruleWastes !== null && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0 }}>规则浪费基线（确定性规则 · {ruleWastes.length} 条）</h3>
            <button type="button" className="btn sm ghost" aria-expanded={ruleBaselineOpen}
              aria-controls="aw-rule-baseline-body" onClick={() => setRuleBaselineOpen((open) => !open)}>
              {ruleBaselineOpen ? '收起详情' : `展开详情（${ruleWastes.length}）`}
            </button>
            <a className="btn sm ghost" href={taskRouteHref(`#/analysis/${encodeURIComponent(stationId)}${source ? `?source=${source}` : ''}`)}>回分析结果 →</a>
          </div>
          <div id="aw-rule-baseline-body" hidden={!ruleBaselineOpen}>
            <div className="muted" style={{ fontSize: 12, margin: '6px 0 8px' }}>
              基线由规则触发器生成，不使用 LLM；与 AI 识别结果分开展示，可复算、可追溯。
            </div>
            {ruleWastes.length === 0 ? (
              <div className="muted">当前来源线未触发规则浪费。</div>
            ) : (
              <div className="table-scroll aw-rule-table-scroll">
              <table className="aw-rule-table">
                <colgroup>
                  <col style={{ width: '15%' }} />
                  <col style={{ width: '10%' }} />
                  <col style={{ width: '8%' }} />
                  <col style={{ width: '8%' }} />
                  <col style={{ width: '39%' }} />
                  <col style={{ width: '20%' }} />
                </colgroup>
                <thead><tr><th>浪费类型</th><th>级别</th><th className="num">涉及s</th><th className="num">占CT</th><th>证据</th><th>要素</th></tr></thead>
                <tbody>
                  {ruleWastes.map((w) => (
                    <tr key={`${w.id}-${w.element_ids.join(',')}`}>
                      <td><span className="tag t-red">{w.waste}</span></td>
                      <td>{w.level === 'element' ? '要素级' : '工位级'}</td>
                      <td className="num">{w.involved_s}</td>
                      <td className="num">{w.pct}%</td>
                      <td className="aw-rule-evidence">{w.evidence}</td>
                      <td className="aw-rule-elements">
                        {w.seqs.length <= 8 ? (
                          <div className="aw-rule-seq-list">
                            {w.seqs.map((seq) => <span className="aw-rule-seq-chip" key={seq}>#{seq}</span>)}
                          </div>
                        ) : (
                          <details className="aw-rule-seq-details">
                            <summary>{w.seqs.length} 个要素 · 查看序号</summary>
                            <div className="aw-rule-seq-list">
                              {w.seqs.map((seq) => <span className="aw-rule-seq-chip" key={seq}>#{seq}</span>)}
                            </div>
                          </details>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ---------- 浪费点列表 ---------- */}
      {findings.length > 0 && (
        <div className="card aw-section" style={{ marginBottom: 12 }}>
          <h3 style={{ margin: '0 0 8px' }}>浪费点（{findings.length}）</h3>
          <div className="table-scroll">
            <table className="dash-table">
              <thead>
                <tr>
                  <th style={{ width: 90 }}>浪费类型</th>
                  <th style={{ width: 90 }}>严重度</th>
                  <th style={{ width: 110 }}>涉及时长</th>
                  <th style={{ width: 90 }}>占 CT</th>
                  <th>证据</th>
                  <th style={{ width: 170 }}>要素 seq / 来源段</th>
                  <th style={{ width: 140 }}>版本 / 批次</th>
                  {/* v3.51：来源列追加在末列——既有 UI 回归按 td[0..3] 取数，插在前面会错位 */}
                  <th style={{ width: 120 }}>来源</th>
                  {/* v3.57：路由列（finding=确定性命中计收益 / pool=待标定观察）追加在来源之后 */}
                  <th style={{ width: 130 }}>路由</th>
                  <th style={{ width: 110 }}>置信度</th>
                </tr>
              </thead>
              <tbody>
                {findings.map((f: AiWasteFinding) => {
                  const promptVersion = f.prompt_version
                    ?? (f.batch_id === data?.batch_id ? data?.prompt_version : null);
                  const segmentAttribution = segmentAttributionFor(f.element_seqs, promptVersion, f.origin, bySeq);
                  return (
                    <tr key={f.finding_id}>
                      <td><span className="tag t-gray">{f.waste_type}</span></td>
                      <td><span className={`tag ${AW_SEV_META[f.severity]?.cls ?? 't-gray'}`}>{AW_SEV_META[f.severity]?.label ?? f.severity}</span></td>
                      <td className="num">{f.involved_s} s</td>
                      <td className="num">{f.pct_of_ct}%</td>
                      <td className="muted">{f.evidence}</td>
                      <td className="mono">
                        {f.element_seqs.join(', ')}
                        <div className="muted" style={{ fontSize: 11 }}>{segmentAttribution}</div>
                      </td>
                      <td className="muted mono">v{f.version} · {f.batch_id?.slice(0, 8) ?? '人工录入'}</td>
                      <td>
                        <span className={`tag ${f.origin === 'manual' ? 't-amber' : 't-blue'}`}
                          title={f.origin === 'manual' ? '人工录入（可编辑/删除）' : 'AI 识别产出（不可编辑）'}>
                          {f.origin === 'manual' ? '人工' : 'AI'}
                        </span>
                        {f.origin === 'manual' && (
                          <span style={{ marginLeft: 4 }}>
                            <button type="button" className="btn sm ghost"
                              onClick={() => setForm({ kind: 'finding', editing: f })}>编辑</button>
                            <button type="button" className="btn sm ghost"
                              onClick={() => void removeFinding(f)}>删除</button>
                          </span>
                        )}
                      </td>
                      <td>
                        <span className={`tag ${(f.route ?? 'finding') === 'pool' ? 't-amber' : 't-teal'}`}
                          title={(f.route ?? 'finding') === 'pool'
                            ? '待标定观察项：仍进清单，收益待现场标定后计值'
                            : '确定性命中：计收益、参与优先级排序'}>
                          {(f.route ?? 'finding') === 'pool' ? '待标定' : '确定性'}
                        </span>
                      </td>
                      <td>
                        {f.origin !== 'manual' && f.confidence ? (
                          <span
                            className={`tag ${AW_CONFIDENCE_META[f.confidence.level]?.cls ?? 't-gray'}`}
                            title={`${f.confidence.reasons.join('；')}。${f.confidence.calibration_hint}`}
                          >
                            {f.confidence.label}
                          </span>
                        ) : (
                          <span className="muted">人工条目</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ---------- 批次历史（只读溯源；按当前页签 source 隔离，含来源列） ---------- */}
      {data && data.batch !== null && (
        <div style={{ marginTop: 12 }}>
          <button className="btn sm ghost" onClick={() => void toggleBatches()}>
            {batchesOpen ? '收起批次历史' : '查看批次历史'}
          </button>
          {batchesOpen && (
            <div className="table-scroll" style={{ marginTop: 6 }}>
              <table className="dash-table">
                <thead>
                  <tr>
                    <th style={{ width: 100 }}>状态</th><th style={{ width: 90 }}>来源</th><th style={{ width: 60 }}>版本</th>
                    <th style={{ width: 90 }}>要素数</th><th style={{ width: 90 }}>浪费点</th>
                    <th style={{ width: 90 }}>问题数</th><th style={{ width: 100 }}>tokens</th>
                    <th>模型</th><th style={{ width: 150 }}>识别时间</th><th>错误详情</th>
                  </tr>
                </thead>
                <tbody>
                  {batches.map((b) => (
                    <tr key={b.batch_id}>
                      <td><span className={`tag ${AW_BATCH_META[b.status]?.cls ?? 't-gray'}`}>{AW_BATCH_META[b.status]?.label ?? b.status}</span></td>
                      <td><span className="tag t-gray" title={AW_SOURCE_META[b.element_source === 'manual' ? 'manual' : 'ai_assisted'].title}>
                        {AW_SOURCE_META[b.element_source === 'manual' ? 'manual' : 'ai_assisted'].label}
                      </span></td>
                      <td className="mono">v{b.version}</td>
                      <td className="num">{b.element_count}</td>
                      <td className="num">{b.finding_count}</td>
                      <td className="num">{b.issue_count}</td>
                      <td className={Number(b.tokens_used ?? 0) > 0 ? 'num' : 'num muted'}>{Number(b.tokens_used ?? 0).toLocaleString()}</td>
                      <td className="mono">{b.model ?? '—'}</td>
                      <td className="muted">{b.completed_at ? String(b.completed_at).slice(0, 19).replace('T', ' ') : '—'}</td>
                      <td>
                        {b.error ? (
                          <details>
                            <summary className="muted">查看错误</summary>
                            <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{b.error}</pre>
                          </details>
                        ) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      </section>
    </div>
  );
}
