import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type CaseFiveW, type CaseRejectSummary, type ImprovementCaseVo } from '../api';
import { useAuth } from '../auth';
import SelectMenu from '../components/SelectMenu';
import { getCurrentTaskId, taskRouteHref } from '../taskContext';

/**
 * 改善闭环（#/cases/:stationId · 阶段 1 新页签）。
 *
 * 三条生产者 → 统一 Case → 人工补全/审核 → 实施回填 → 人工效果确认；
 * 复测 CT 验证在任务产线改善对比中按版本和要素映射完成。
 * 来源线隔离：列表默认显示全部，但生成/提升必须落在单一 manual / ai_assisted。
 */

const ECRS_OPTIONS = [
  { value: 'E', label: 'E 取消' },
  { value: 'C', label: 'C 合并' },
  { value: 'R', label: 'R 重排' },
  { value: 'S', label: 'S 简化' },
];

const ME_OPTIONS = [
  ['ME1', '双手同时'], ['ME2', '对称反向'], ['ME3', '圆滑曲线'], ['ME4', '重力惯性'], ['ME5', '作业范围'],
  ['ME6', '固定定位'], ['ME7', '治具替代'], ['ME8', '节奏自动化'], ['ME9', '减少视线'], ['ME10', '合并简化'],
] as const;

const REJECT_OPTIONS = [
  { value: 'R1', label: 'R1 证据不足' },
  { value: 'R2', label: 'R2 措施不可行' },
  { value: 'R3', label: 'R3 成本过高' },
  { value: 'R4', label: 'R4 影响品质' },
  { value: 'R5', label: 'R5 违反工艺/安全' },
  { value: 'R6', label: 'R6 已有措施' },
  { value: 'R7', label: 'R7 收益不实' },
  { value: 'R8', label: 'R8 其他' },
];

const AI_WASTE_REJECT_OPTIONS = [
  { value: 'AW1', label: 'AW1 浪费类型误判' },
  { value: 'AW2', label: 'AW2 证据不支持' },
  { value: 'AW3', label: 'AW3 要素引用错误' },
  { value: 'AW4', label: 'AW4 VA/RNVA/NVA 分类不当' },
  { value: 'AW5', label: 'AW5 循环或异常混淆' },
  { value: 'AW6', label: 'AW6 改善方向不适用' },
  { value: 'AW7', label: 'AW7 信息不足' },
  { value: 'AW8', label: 'AW8 其他' },
];

const STATUS_META: Record<string, { label: string; cls: string }> = {
  pending: { label: '待审', cls: 't-amber' },
  accepted: { label: '已采纳', cls: 't-teal' },
  rejected: { label: '已拒绝', cls: 't-red' },
  ignored: { label: '已忽略', cls: 't-gray' },
};

const PRODUCER_LABEL: Record<string, string> = {
  rule: '规则候选',
  ai_suggest: 'AI 建议',
  ai_waste: '浪费识别',
  manual: '人工',
};

const ORIGIN_META: Record<string, { label: string; cls: string }> = {
  rule: { label: '规则', cls: 't-gray' },
  ai_suggest: { label: 'AI', cls: 't-blue' },
  ai_waste: { label: 'AI', cls: 't-blue' },
  manual: { label: '人工', cls: 't-amber' },
};

const SOURCE_LABEL: Record<string, string> = { manual: '手工分解', ai_assisted: 'AI 分解' };

export default function CasesPage({ stationId }: { stationId: string }) {
  const { can } = useAuth();
  const canGenerate = can('suggestion:generate');
  const canDecide = can('suggestion:status');

  const [items, setItems] = useState<ImprovementCaseVo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<'all' | 'pending' | 'accepted' | 'rejected' | 'ignored'>('all');
  const [currentLine, setCurrentLine] = useState<'manual' | 'ai_assisted'>('manual');

  const [detail, setDetail] = useState<ImprovementCaseVo | null>(null);
  const [editFive, setEditFive] = useState<CaseFiveW>({});
  const [editWasteType, setEditWasteType] = useState('');
  const [editMeasure, setEditMeasure] = useState('');
  const [editEcrs, setEditEcrs] = useState('S');
  const [editMe, setEditMe] = useState<string[]>([]);
  const [editDifficulty, setEditDifficulty] = useState(1);

  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectCode, setRejectCode] = useState('R2');
  const [rejectText, setRejectText] = useState('');
  const [reviewDecision, setReviewDecision] = useState<'rejected' | 'ignored'>('rejected');

  const [actOwner, setActOwner] = useState('');
  const [actDue, setActDue] = useState('');
  const [actMeasure, setActMeasure] = useState('');
  const [actCompleted, setActCompleted] = useState('');
  const [actSave, setActSave] = useState('');

  const [summaryOpen, setSummaryOpen] = useState(false);

  /* 人工措施录入（原浪费识别页「＋措施」迁至此） */
  const [manualOpen, setManualOpen] = useState(false);
  const [mSeqs, setMSeqs] = useState('');
  const [mWaste, setMWaste] = useState('');
  const [mEcrs, setMEcrs] = useState('S');
  const [mMeasure, setMMeasure] = useState('');
  const [mDiff, setMDiff] = useState(2);
  const [mMe, setMMe] = useState<string[]>([]);
  const [mFive, setMFive] = useState({ what: '', why: '', where: '', when: '', who: '', how: '', how_much: '' });
  const [summary, setSummary] = useState<CaseRejectSummary | null>(null);

  const genSource = currentLine;

  useEffect(() => {
    api.stationVersions(stationId)
      .then((vs) => {
        const cur = vs.find((v) => v.is_current);
        if (cur) setCurrentLine(cur.line === 'ai' ? 'ai_assisted' : 'manual');
      })
      .catch(() => { /* 版本线是增强项 */ });
  }, [stationId]);

  const load = useCallback(async () => {
    if (!canGenerate) { setLoading(false); return; }
    setLoading(true);
    try {
      const res = await api.cases.list(stationId, {
        status: status === 'all' ? undefined : status,
      });
      setItems(res.items);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [stationId, canGenerate, status]);

  useEffect(() => { void load(); }, [load]);

  const runProducer = async (label: string, fn: () => Promise<{ created: number; skipped: number; awaiting_confirmation?: number }>) => {
    setBusy(true); setError(null); setMsg(null);
    try {
      const r = await fn();
      setMsg(`${label}：新增 ${r.created} 条，跳过 ${r.skipped} 条（已提升过的不会重复）${r.awaiting_confirmation ? `；另有 ${r.awaiting_confirmation} 条待现场确认，未转入改善闭环` : ''}`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError && err.hint ? `${err.message}（${err.hint}）` : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const createManual = async () => {
    const seqs = mSeqs.split(/[,，\s]+/).map(Number).filter((n) => Number.isFinite(n) && n > 0);
    if (seqs.length === 0) { setError('请填写要素序号（如 3,4,7）'); return; }
    if (!mWaste.trim()) { setError('请填写浪费类型'); return; }
    if (mMeasure.trim().length < 10) { setError('措施文案至少 10 字'); return; }
    if ([mFive.what, mFive.why, mFive.how].some((v) => v.trim().length < 8)) { setError('5W1H 的 what/why/how 各至少 8 字'); return; }
    setBusy(true); setError(null); setMsg(null);
    try {
      await api.cases.create(stationId, {
        element_source: genSource,
        producer: 'manual',
        element_seqs: seqs,
        waste_type: mWaste.trim(),
        ecrs: mEcrs,
        motion_economy: mMe,
        measure: mMeasure.trim(),
        difficulty: mDiff,
        five_w: { ...mFive, _draft: false, _source: 'manual' },
      });
      await api.cases.rescore(stationId);
      setManualOpen(false);
      setMSeqs(''); setMWaste(''); setMMeasure(''); setMMe([]);
      setMFive({ what: '', why: '', where: '', when: '', who: '', how: '', how_much: '' });
      setMsg('已创建人工措施 Case（pending，待审核）');
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const rescore = async () => {
    setBusy(true); setError(null); setMsg(null);
    try {
      const r = await api.cases.rescore(stationId);
      setMsg(`已重算 ${r.updated} 条 pending Case 的优先级`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openDetail = async (id: string) => {
    setBusy(true); setError(null); setMsg(null); setRejectOpen(false);
    try {
      const c = await api.cases.detail(id);
      setDetail(c);
      setEditFive(c.five_w ?? {});
      setEditWasteType(c.waste_type ?? '');
      setEditMeasure(c.measure ?? '');
      setEditEcrs(c.ecrs ?? 'S');
      setEditMe(c.motion_economy ?? []);
      setEditDifficulty(c.difficulty || 1);
      setRejectCode(c.producer === 'ai_waste' ? 'AW2' : 'R2');
      setActOwner(c.owner ?? '');
      setActDue((c.due ?? '').slice(0, 10));
      setActMeasure(c.actual_measure ?? '');
      setActCompleted((c.actual_completed_at ?? '').slice(0, 10));
      setActSave(c.actual_save_s == null ? '' : String(c.actual_save_s));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const refreshDetail = async (id: string) => {
    const c = await api.cases.detail(id);
    setDetail(c);
    await load();
    return c;
  };

  const saveDraft = async () => {
    if (!detail) return;
    setBusy(true); setError(null); setMsg(null);
    try {
      await api.cases.update(detail.case_id, {
        five_w: { ...editFive, _draft: false },
        waste_type: editWasteType,
        measure: editMeasure,
        ecrs: editEcrs,
        motion_economy: editMe,
        difficulty: editDifficulty,
      });
      await refreshDetail(detail.case_id);
      setMsg('已保存修正后的识别类型 / 5W1H / 措施 / 动作经济原则；来源和版本保持不变');
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'FIVE_W_INCOMPLETE'
        ? `${err.message}（缺失：${(err.payload?.missing as string[] | undefined)?.join(' / ') ?? '—'}）`
        : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const decide = async (decision: 'accepted' | 'rejected' | 'ignored') => {
    if (!detail) return;
    setBusy(true); setError(null); setMsg(null);
    try {
      await api.cases.review(detail.case_id, decision === 'rejected'
        ? { decision, reject_code: rejectCode, reject_reason: rejectText }
        : decision === 'ignored' ? { decision, decision_reason: rejectText } : { decision });
      await refreshDetail(detail.case_id);
      setRejectOpen(false);
      setMsg(decision === 'accepted' ? '已采纳：已写入改善任务（t_improvement）' : decision === 'rejected' ? '已拒绝：原因已计入汇总' : '已忽略：说明已留档');
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'FIVE_W_INCOMPLETE'
        ? `${err.message}（缺失：${(err.payload?.missing as string[] | undefined)?.join(' / ') ?? '—'}）`
        : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveActuals = async () => {
    if (!detail) return;
    setBusy(true); setError(null); setMsg(null);
    try {
      await api.cases.actuals(detail.case_id, {
        owner: actOwner,
        due: actDue,
        actual_measure: actMeasure,
        actual_completed_at: actCompleted,
        ...(actSave !== '' ? { actual_save_s: Number(actSave) } : {}),
      });
      await refreshDetail(detail.case_id);
      setMsg('实施回填已保存；实际节省只与预估效果对账，不会作为工位 CT。');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    if (!detail) return;
    setBusy(true); setError(null); setMsg(null);
    try {
      await api.cases.verify(detail.case_id, {});
      await refreshDetail(detail.case_id);
      setMsg('人工效果确认已记录；未写入复测 CT，也未将改善任务标记为“已验证”。');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleSummary = async () => {
    const next = !summaryOpen;
    setSummaryOpen(next);
    if (next) {
      try { setSummary(await api.cases.rejectSummary(stationId)); }
      catch (err) { setError((err as Error).message); }
    }
  };

  if (!canGenerate) {
    return <div className="card empty">当前角色无改善闭环权限（缺少 suggestion:generate）。</div>;
  }

  return (
    <div>
      <div className="page-head">
        <h1>改善闭环</h1>
        <span className="sub">
          识别依据 → 问题与措施 → 审核 → 实施 → 实际节省 · {items.length} 条
        </span>
        <span className="tag t-blue">第 4 步 / 5</span>
        <span className="muted" style={{ fontSize: 12 }}>产出：采纳/实施/实际节省 · 下一步 → 改善对比</span>
        <div className="spacer" />
        <a className="btn sm" href={taskRouteHref(`#/compare/${encodeURIComponent(stationId)}`, getCurrentTaskId())}>改善对比 →</a>
        <button className="btn sm" disabled={busy} onClick={toggleSummary}>
          {summaryOpen ? '收起拒绝汇总' : '拒绝原因汇总'}
        </button>
        <button className="btn sm" disabled={busy} onClick={() => void rescore()}>
          重算优先级
        </button>
      </div>

      {error && <div className="error-banner">{error}</div>}
      {msg && <div className="success-banner" role="status" aria-live="polite">{msg}</div>}

      <div className="filter-bar no-print">
        <div className="filter-item">
          <span>导入依据要素</span>
          {(['manual', 'ai_assisted'] as const).map((s) => (
            <button key={s} type="button" className={`btn sm${currentLine === s ? ' primary' : ''}`} onClick={() => setCurrentLine(s)}>
              {SOURCE_LABEL[s]}
            </button>
          ))}
        </div>
        <div className="filter-item">
          <span>状态</span>
          {(['all', 'pending', 'accepted', 'rejected', 'ignored'] as const).map((s) => (
            <button key={s} type="button" className={`btn sm${status === s ? ' primary' : ''}`} onClick={() => setStatus(s)}>
              {s === 'all' ? '全部' : STATUS_META[s].label}
            </button>
          ))}
        </div>
        <span className="muted" style={{ fontSize: 12 }}>
          上方选择只影响候选导入；下方 Case 清单统一展示全部来源
        </span>
      </div>

      <div className="row" style={{ gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <span className="muted" style={{ fontSize: 12 }}>加入统一闭环清单：</span>
        <button className="btn sm" disabled={busy} onClick={() => void runProducer('导入规则候选', () => api.cases.fromRule(stationId, genSource))}>
          导入规则候选
        </button>
        <button className="btn sm" disabled={busy} onClick={() => void runProducer('导入 AI 识别问题', () => api.cases.promote(stationId, { producer: 'ai_waste', element_source: genSource }))}>
          导入 AI 识别问题
        </button>
        <button className="btn sm" disabled={busy} onClick={() => { setManualOpen(true); setError(null); }}>＋手工新增措施</button>
        <span className="muted" style={{ fontSize: 12 }}>5W1H 为草稿时，请打开 Case 补全后再采纳。</span>
      </div>

      {summaryOpen && summary && (
        <div className="card" style={{ marginBottom: 12 }}>
          <h3 style={{ marginTop: 0 }}>拒绝原因汇总（{summary.total} 条）</h3>
          {summary.rows.length === 0 ? <div className="muted">暂无拒绝记录。</div> : (
            <div className="table-scroll">
              <table>
                <thead><tr><th>原因码</th><th>浪费类型</th><th>ECRS</th><th className="num">次数</th></tr></thead>
                <tbody>
                  {summary.rows.map((r, i) => (
                    <tr key={i}>
                      <td className="mono">{r.reject_code}</td>
                      <td>{r.waste_type ?? '—'}</td>
                      <td>{r.ecrs ?? '—'}</td>
                      <td className="num">{r.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="card">
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>状态</th><th>来源</th><th>浪费</th><th>措施</th>
                <th>5W1H</th><th>ECRS/ME</th><th className="num">预估s</th><th className="num">优先级</th><th>实际/效果</th>
              </tr>
            </thead>
            <tbody>
              {items.map((c) => (
                <tr key={c.case_id} className="pick" onClick={() => void openDetail(c.case_id)}>
                  <td><span className={`tag ${STATUS_META[c.status]?.cls ?? 't-gray'}`}>{STATUS_META[c.status]?.label ?? c.status}</span></td>
                  <td><span className={`tag ${ORIGIN_META[c.producer]?.cls ?? 't-gray'}`}
                    title={`${PRODUCER_LABEL[c.producer] ?? c.producer} · ${SOURCE_LABEL[c.element_source] ?? c.element_source}`}>
                    {ORIGIN_META[c.producer]?.label ?? '其他'}
                  </span>
                    <span className="muted mono" style={{ marginLeft: 4, fontSize: 11 }}>v{c.bol_version}</span>
                    {c.needs_review && <span className="tag t-amber" title={`依据 v${c.bol_version}，当前选定 v${c.selected_bol_version}`}>待复核</span>}</td>
                  <td>{c.waste_type ?? '—'}</td>
                  <td title={c.measure}>{c.measure.length > 36 ? `${c.measure.slice(0, 36)}…` : c.measure}</td>
                  <td>{c.five_w ? (c.five_w._draft ? <span className="tag t-amber">草稿</span> : <span className="tag t-teal">已填</span>) : <span className="tag t-red">缺失</span>}</td>
                  <td>{c.ecrs ?? '—'} {c.motion_economy.length > 0 ? `· ${c.motion_economy.join(',')}` : ''}</td>
                  <td className="num">{c.est_save_s}</td>
                  <td className="num">{c.priority}{c.tier ? ` ${c.tier}` : ''}</td>
                  <td>{c.actual_save_s == null ? '—' : `${c.actual_save_s}s`}
                    {c.effect_ratio != null && <span className="muted" style={{ marginLeft: 4, fontSize: 11 }}>{Math.round(c.effect_ratio * 100)}%</span>}</td>
                </tr>
              ))}
              {items.length === 0 && (
                <tr><td colSpan={9} className="empty">
                  {loading ? '加载中…' : '暂无 Case。已在「AI 建议」页送入闭环的条目会自动显示，无需再次导入；也可导入规则候选或浪费识别问题。'}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {manualOpen && (
        <div className="ai-modal-mask" role="dialog" aria-modal="true">
          <div className="card ai-modal cases-modal" style={{ maxWidth: 760, maxHeight: '88vh', overflow: 'auto' }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0 }}>新增改善措施</h3>
              <button className="btn sm ghost" onClick={() => setManualOpen(false)}>关闭</button>
            </div>
            <div className="grid cols2" style={{ marginTop: 10 }}>
              <label className="field"><span>要素序号（逗号分隔）</span>
                <input value={mSeqs} onChange={(e) => setMSeqs(e.target.value)} placeholder="3,4,7" />
              </label>
              <label className="field"><span>浪费类型</span>
                <input value={mWaste} onChange={(e) => setMWaste(e.target.value)} placeholder="持住 / 搬运 / 动作浪费…" />
              </label>
              <label className="field"><span>ECRS</span>
                <SelectMenu ariaLabel="ECRS" value={mEcrs} onChange={setMEcrs} options={ECRS_OPTIONS} />
              </label>
              <label className="field"><span>难度 1–3</span>
                <input type="number" min={1} max={3} value={mDiff} onChange={(e) => setMDiff(Number(e.target.value) || 1)} />
              </label>
            </div>
            <div className="row tight" style={{ flexWrap: 'wrap', marginTop: 8 }}>
              {ME_OPTIONS.map(([code, label]) => (
                <label key={code} className="row tight" style={{ fontSize: 12, marginRight: 8 }}>
                  <input type="checkbox" checked={mMe.includes(code)}
                    onChange={(e) => setMMe(e.target.checked ? [...mMe, code] : mMe.filter((x) => x !== code))} />
                  {code} {label}
                </label>
              ))}
            </div>
            <label className="field" style={{ marginTop: 8 }}><span>措施文案（≥10 字）</span>
              <textarea rows={2} value={mMeasure} onChange={(e) => setMMeasure(e.target.value)} />
            </label>
            <div className="grid cols2" style={{ marginTop: 8 }}>
              {([['what', 'What 问题是什么'], ['why', 'Why 为什么存在'], ['how', 'How 如何发生'], ['where', 'Where 发生在哪里'], ['when', 'When 何时发生'], ['who', 'Who 谁执行/影响']] as const).map(([k, label]) => (
                <label key={k} className="field"><span>{label}</span>
                  <textarea rows={2} value={(mFive as any)[k]}
                    onChange={(e) => setMFive({ ...mFive, [k]: e.target.value })} />
                </label>
              ))}
            </div>
            <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>what / why / how 各至少 8 字；创建后即为非草稿 5W1H，可直接进入审核。</div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
              <button className="btn sm" onClick={() => setManualOpen(false)}>取消</button>
              <button className="btn sm primary" disabled={busy} onClick={() => void createManual()}>创建 Case</button>
            </div>
          </div>
        </div>
      )}

      {detail && (
        <div className="ai-modal-mask" role="dialog" aria-modal="true">
          <div className="card ai-modal cases-modal" style={{ maxWidth: 860, maxHeight: '88vh', overflow: 'auto' }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0 }}>
                Case <span className="mono">{detail.case_id.slice(0, 8)}</span>
              </h3>
              <div className="row" style={{ gap: 8 }}>
                <span className={`tag ${STATUS_META[detail.status]?.cls ?? 't-gray'}`}>{STATUS_META[detail.status]?.label ?? detail.status}</span>
                {detail.needs_review && <span className="tag t-amber" title={`依据 v${detail.bol_version}，当前选定 v${detail.selected_bol_version}`}>旧版本待复核</span>}
                <button className="btn sm ghost" onClick={() => setDetail(null)}>关闭</button>
              </div>
            </div>

            <div className="grid cols2 case-detail-summary">
              <div>
                <div className="muted" style={{ fontSize: 12 }}>溯源</div>
                <table>
                  <tbody>
                    <tr>
                      <td>来源标记</td>
                      <td><span className={`tag ${ORIGIN_META[detail.producer]?.cls ?? 't-gray'}`}>
                        {ORIGIN_META[detail.producer]?.label ?? '其他'}
                      </span></td>
                    </tr>
                    <tr><td>任务 / 版本</td><td>{detail.task_id ?? 'legacy'} · v{detail.bol_version}</td></tr>
                    <tr><td>要素 seq</td><td className="mono">{detail.element_seqs.join(', ') || '—'}</td></tr>
                  </tbody>
                </table>
                <details style={{ marginTop: 6 }}>
                  <summary className="muted" style={{ cursor: 'pointer', fontSize: 12 }}>查看来源与规则详情</summary>
                  <table>
                    <tbody>
                      <tr><td>要素来源</td><td>{SOURCE_LABEL[detail.element_source]}</td></tr>
                      <tr><td>生产者</td><td>{PRODUCER_LABEL[detail.producer]}{detail.source_ref ? ` · ${detail.source_ref.slice(0, 18)}` : ''}</td></tr>
                      <tr><td>规则 / 提示词</td><td className="mono" style={{ fontSize: 11 }}>{detail.rule_versions ?? '—'}{detail.prompt_version ? ` · ${detail.prompt_version}` : ''}</td></tr>
                    </tbody>
                  </table>
                </details>
                <div className="muted" style={{ fontSize: 12, marginTop: 8 }}>浪费依据</div>
                {detail.status === 'pending' ? (
                  <label className="field" style={{ marginTop: 6 }}>
                    <span>浪费类型（审核前可修正）</span>
                    <input maxLength={16} value={editWasteType}
                      onChange={(event) => setEditWasteType(event.target.value)} />
                  </label>
                ) : <div>{detail.waste_type ?? '—'}</div>}
                <div className="muted" style={{ fontSize: 12 }}>{detail.waste_evidence ?? '—'}</div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 12 }}>评分 / 效果</div>
                <table className="case-score-table">
                  <tbody>
                    <tr><td>预估节省</td><td className="num">{detail.est_save_s}s</td></tr>
                    <tr><td>优先级</td><td className="num">{detail.priority} {detail.tier ?? ''}</td></tr>
                    <tr><td>难度</td><td className="num">{detail.difficulty}/3</td></tr>
                    <tr><td>实际节省</td><td className="num">{detail.actual_save_s == null ? '待回填' : `${detail.actual_save_s}s`}</td></tr>
                    <tr><td>效果差 / 达成率</td><td className="num">{detail.effect_gap ?? '—'} / {detail.effect_ratio == null ? '—' : `${Math.round(detail.effect_ratio * 100)}%`}</td></tr>
                    <tr><td>确认类型</td><td>{detail.after_ct !== null
                      ? `复测验证 · v${detail.after_bol_version ?? '—'} · CT ${detail.after_ct}s`
                      : detail.verified_at
                        ? `人工效果确认 · ${detail.verified_at.slice(0, 10)}`
                        : '待确认'}</td></tr>
                    <tr><td>执行任务</td><td className="mono">{detail.imp_id ?? '—'}</td></tr>
                  </tbody>
                </table>
                {detail.reject_code && (
                  <div className="note" style={{ marginTop: 8 }}>拒绝：{detail.reject_code} · {detail.reject_reason ?? ''}</div>
                )}
                {detail.status === 'ignored' && detail.decision_reason && (
                  <div className="note" style={{ marginTop: 8 }}>忽略说明：{detail.decision_reason}</div>
                )}
              </div>
            </div>

            <h4 style={{ marginTop: 14 }}>5W1H</h4>
            <div className="grid cols2">
              {([
                ['what', 'What 问题是什么'], ['why', 'Why 为什么存在'], ['where', 'Where 发生在哪里'],
                ['when', 'When 何时发生'], ['who', 'Who 谁执行/影响'], ['how', 'How 如何发生'], ['how_much', 'How much 量化'],
              ] as const).map(([key, label]) => (
                <label key={key} className="field">
                  <span>{label}</span>
                  <textarea rows={2} value={String((editFive as any)[key] ?? '')}
                    disabled={detail.status !== 'pending'}
                    onChange={(e) => setEditFive({ ...editFive, [key]: e.target.value })} />
                </label>
              ))}
            </div>

            <h4 style={{ marginTop: 14 }}>措施</h4>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <label className="field" style={{ minWidth: 150 }}>
                <span>ECRS</span>
                <SelectMenu ariaLabel="ECRS" value={editEcrs} onChange={setEditEcrs} options={ECRS_OPTIONS} />
              </label>
              <label className="field" style={{ width: 90 }}>
                <span>难度</span>
                <input type="number" min={1} max={3} value={editDifficulty}
                  disabled={detail.status !== 'pending'}
                  onChange={(e) => setEditDifficulty(Number(e.target.value) || 1)} />
              </label>
            </div>
            <div className="row tight" style={{ flexWrap: 'wrap', marginTop: 8 }}>
              {ME_OPTIONS.map(([code, label]) => (
                <label key={code} className="row tight" style={{ fontSize: 12, marginRight: 8 }}>
                  <input type="checkbox" checked={editMe.includes(code)}
                    disabled={detail.status !== 'pending'}
                    onChange={(e) => setEditMe(e.target.checked ? [...editMe, code] : editMe.filter((x) => x !== code))} />
                  {code} {label}
                </label>
              ))}
            </div>
            <label className="field" style={{ marginTop: 8 }}>
              <span>措施文案（≥10 字）</span>
              <textarea rows={2} value={editMeasure} disabled={detail.status !== 'pending'}
                onChange={(e) => setEditMeasure(e.target.value)} />
            </label>

            {detail.status === 'pending' && (
              <>
                <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                  <button className="btn sm" disabled={busy} onClick={() => void saveDraft()}>保存补全</button>
                  {canDecide && (
                    <>
                      <button className="btn sm primary" disabled={busy} onClick={() => void decide('accepted')}>采纳</button>
                      <button className="btn sm danger" disabled={busy} onClick={() => {
                        setReviewDecision('rejected'); setRejectText(''); setRejectOpen(true);
                      }}>拒绝</button>
                      <button className="btn sm ghost" disabled={busy} onClick={() => {
                        setReviewDecision('ignored'); setRejectText(''); setRejectOpen(true);
                      }}>忽略</button>
                    </>
                  )}
                </div>
                {rejectOpen && (
                  <div className="card" style={{ marginTop: 10 }}>
                    <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                      {reviewDecision === 'rejected' && (
                        <label className="field" style={{ minWidth: 170 }}>
                          <span>拒绝原因</span>
                          <SelectMenu ariaLabel="拒绝原因"
                            value={rejectCode} onChange={setRejectCode}
                            options={detail.producer === 'ai_waste' ? AI_WASTE_REJECT_OPTIONS : REJECT_OPTIONS} />
                        </label>
                      )}
                      <label className="field" style={{ flex: 1, minWidth: 240 }}>
                        <span>{reviewDecision === 'rejected' ? '拒绝说明（≥4 字）' : '忽略说明（≥4 字）'}</span>
                        <textarea rows={2} value={rejectText} onChange={(e) => setRejectText(e.target.value)} />
                      </label>
                    </div>
                    <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                      <button className="btn sm" onClick={() => setRejectOpen(false)}>取消</button>
                      <button className="btn sm danger" disabled={busy || rejectText.trim().length < 4}
                        onClick={() => void decide(reviewDecision)}>
                        {reviewDecision === 'rejected' ? '确认拒绝' : '确认忽略'}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            {detail.status === 'accepted' && (
              <div style={{ marginTop: 14 }}>
                <h4>实施回填</h4>
                <div className="grid cols2">
                  <label className="field"><span>责任人</span>
                    <input value={actOwner} onChange={(e) => setActOwner(e.target.value)} />
                  </label>
                  <label className="field"><span>截止日期</span>
                    <input type="date" value={actDue} onChange={(e) => setActDue(e.target.value)} />
                  </label>
                  <label className="field"><span>实际措施</span>
                    <textarea rows={2} value={actMeasure} onChange={(e) => setActMeasure(e.target.value)} />
                  </label>
                  <label className="field"><span>完成日期</span>
                    <input type="date" value={actCompleted} onChange={(e) => setActCompleted(e.target.value)} />
                  </label>
                  <label className="field"><span>实际节省秒数</span>
                    <input type="number" min={0} step="0.01" value={actSave} onChange={(e) => setActSave(e.target.value)} />
                  </label>
                </div>
                <div className="row" style={{ gap: 8, marginTop: 8 }}>
                  <button type="button" className="btn sm primary" disabled={busy} onClick={() => void saveActuals()}>保存回填</button>
                  {detail.after_ct === null && (
                    <button type="button" className="btn sm" disabled={busy || !detail.actual_measure?.trim()
                      || !detail.actual_completed_at || detail.actual_save_s === null}
                      onClick={() => void verify()}>
                      {detail.verified_at ? '重新确认人工效果' : '人工确认效果'}
                    </button>
                  )}
                  <span className="muted" style={{ fontSize: 12 }}>
                    先保存实际措施、完成日期和实际节省再确认。人工确认不产生工位 CT；复测 CT 需在产线改善对比中按复测版本和要素映射计算。
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}