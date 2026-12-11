import { useCallback, useEffect, useState } from 'react';
import {
  api, ApiError, type Station, type StationAnalysis,
} from '../api';
import { useAuth } from '../auth';
import SelectMenu from '../components/SelectMenu';
import PieChart from '../components/PieChart';
import HandsChart from '../components/HandsChart';
import { VA_COLOR } from '../constants';
import { getCurrentTaskId, taskRouteHref } from '../taskContext';

export default function AnalysisPage({
  stationId,
  taskId: initialTaskId,
  initialSource,
}: {
  stationId: string;
  taskId?: string;
  initialSource?: 'manual' | 'ai_assisted';
}) {
  const { can } = useAuth();
  const [station, setStation] = useState<Station | null>(null);
  const [analysis, setAnalysis] = useState<StationAnalysis | null>(null);
  const [sourceCounts, setSourceCounts] = useState<{ manual: number; ai_assisted: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [vaEdit, setVaEdit] = useState<{ element_id: string; value: string; reason: string; desc: string } | null>(null);
  /** 混合来源版本必须明确选一条线；单一来源可直接默认到该来源。 */
  const [source, setSource] = useState<'manual' | 'ai_assisted' | ''>(initialSource ?? '');
  const taskId = initialTaskId || getCurrentTaskId() || undefined;

  const canGenerate = can('suggestion:generate');
  const canVaOverride = can('element:va-override');

  const load = useCallback(async () => {
    const s = await api.station(stationId);
    const overview = await api.analysis(stationId, taskId);
    const counts = overview.source_counts ?? { manual: 0, ai_assisted: 0 };
    setSourceCounts(counts);
    setStation(overview.station ?? s);
    if (source) {
      if (counts[source] === 0) {
        setSource('');
        setAnalysis(null);
        return;
      }
      setAnalysis(await api.analysis(stationId, taskId, source));
      return;
    }
    if (counts.manual > 0 && counts.ai_assisted > 0) {
      setAnalysis(null);
      return;
    }
    const onlySource = counts.manual > 0 ? 'manual' : counts.ai_assisted > 0 ? 'ai_assisted' : '';
    if (onlySource) {
      setSource(onlySource);
      setAnalysis(await api.analysis(stationId, taskId, onlySource));
      return;
    }
    setAnalysis(overview);
  }, [stationId, taskId, source]);

  useEffect(() => { load().catch((err) => setError(err.message)); }, [load]);

  useEffect(() => { setSource(initialSource ?? ''); }, [stationId, initialSource, initialTaskId]);

  const applyVa = async () => {
    if (!vaEdit) return;
    setBusy(true); setError(null);
    try {
      if (vaEdit.reason.trim().length >= 5) {
        await api.vaOverride(stationId, vaEdit.element_id, { va_class: vaEdit.value, reason: vaEdit.reason.trim() }, taskId);
        setMsg('已改判并写入标记');
      } else {
        await api.vaConfirm(stationId, vaEdit.element_id, { va_class: vaEdit.value }, taskId);
        setMsg('已确认暂定归类');
      }
      setVaEdit(null);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.hint) setError(`${err.message}（${err.hint}）`);
      else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!station) return <div className="card empty">{error ?? '加载中…'}</div>;

  const counts = sourceCounts ?? analysis?.source_counts ?? { manual: 0, ai_assisted: 0 };
  const mixedSourceNeedsChoice = !source && counts.manual > 0 && counts.ai_assisted > 0;
  const taskLabel = analysis?.task_scope?.task_no ?? taskId ?? '历史/自动解析';
  const sourceLabel = source === 'manual' ? '手工分解' : source === 'ai_assisted' ? 'AI 自动分解' : '未选择';
  const lineAnalysisHref = `#/line-analysis/${encodeURIComponent(station.line_id)}${taskId ? `?task_id=${encodeURIComponent(taskId)}${source ? `&source=${source}` : ''}` : source ? `?source=${source}` : ''}`;
  const sourcePicker = (className = 'filter-bar no-print') => (
    <div className={className}>
      <div className="filter-item">
        <span>分析来源线</span>
        <button type="button" className={`btn sm${source === 'manual' ? ' primary' : ''}`}
          disabled={counts.manual === 0 || busy} onClick={() => setSource('manual')}>
          手工分解（{counts.manual}）
        </button>
        <button type="button" className={`btn sm${source === 'ai_assisted' ? ' primary' : ''}`}
          disabled={counts.ai_assisted === 0 || busy} onClick={() => setSource('ai_assisted')}>
          AI 自动分解（{counts.ai_assisted}）
        </button>
      </div>
      <span className="muted" style={{ fontSize: 12 }}>来源线分别分析，不混合；跨来源结果不可比</span>
    </div>
  );
  if (!analysis) {
    return (
      <div>
        <div className="page-head">
          <h1>{station.name} · 分析结果</h1>
          <span className="sub mono">{station.station_code ?? station.station_id} · v{station.version} · {station.line_id} · 任务 {taskLabel}</span>
          {can('analysis:read') && <a className="btn sm" href={lineAnalysisHref}>查看产线分析 →</a>}
        </div>
        {error && <div className="error-banner">{error}</div>}
        {sourcePicker()}
        {mixedSourceNeedsChoice
          ? <div className="note">当前任务版本同时含手工与 AI 要素。请选择一条来源线；未选择前不展示混合分析结果。</div>
          : <div className="card empty">{error ? '分析结果加载失败。' : '正在加载分析结果…'}</div>}
      </div>
    );
  }

  const m = analysis.metrics;
  const templateCoverage = analysis.template_coverage;
  const cycleActionOutliers = analysis.cycle_action_outliers ?? [];
  const wasteGroups = Object.values((analysis.wastes ?? []).reduce<Record<string, { type: string; count: number; involved_s: number; pct: number; evidences: string[] }>>(
    (acc, w) => {
      const cur = acc[w.waste] ?? { type: w.waste, count: 0, involved_s: 0, pct: 0, evidences: [] };
      cur.count += 1;
      cur.involved_s = Math.round((cur.involved_s + w.involved_s) * 100) / 100;
      cur.pct = Math.max(cur.pct, w.pct);
      cur.evidences.push(w.evidence);
      acc[w.waste] = cur;
      return acc;
    }, {}));
  /** 对象敏感类型：增值与否取决于操作对象；自动判定为 high 置信时仍需人工确认 */
  const OBJECT_SENSITIVE = ['按', '压', '推', '拉', '插', '拔', '拿取', '放置'];
  const pendingIds = new Set((analysis.pending ?? []).map((x) => x.element_id));
  const detailSegmentKeys = new Set((analysis.detail ?? []).map((row) => {
    const id = String(row.segment_id ?? '').trim();
    if (id) return `id:${id}`;
    const number = Number(row.segment_no);
    if (Number.isInteger(number) && number > 0) return `number:${number}`;
    const name = String(row.segment_name ?? '').trim();
    return name ? `name:${name}` : 'unsegmented';
  }));
  const showSegmentColumn = detailSegmentKeys.size > 1;
  const objectSensitive = (analysis.elements as any[])
    .filter((e) => Number(e.outlier_flag) === 0)
    .filter((e) => OBJECT_SENSITIVE.includes(String(e.type)))
    .filter((e) => String(e.va_confidence ?? '') !== 'human' && !pendingIds.has(e.element_id));

  return (
    <div>
      <div className="page-head">
        <h1>{station.name} · 分析结果</h1>
        <span className="sub mono">{station.station_code ?? station.station_id} · {station.line_id} · 任务 {taskLabel} · v{station.version} · {sourceLabel}</span>
        <span className="tag t-blue">第 1 步 / 5</span>
        <span className="muted" style={{ fontSize: 12 }}>产出：CT / VA / 规则浪费 · 下一步 → 浪费识别</span>
        <div className="spacer" />
        <a className="btn sm" href={lineAnalysisHref}>查看产线分析 →</a>
        {canGenerate && <a className="btn" href={taskRouteHref(`#/cases/${encodeURIComponent(station.station_id)}`, taskId)}>去改善闭环 →</a>}
      </div>

      {error && <div className="error-banner">{error}</div>}
      {msg && <div className="success-banner">{msg}</div>}

      {/* v3.61：AI 调用全局横幅（统一反馈件；结果落在下方对应卡片） */}

      {(counts.manual > 0 || counts.ai_assisted > 0) && sourcePicker()}

      <div className="metrics" style={{ marginBottom: 14 }}>
        <div className="metric"><div className={`v ${m.ct > m.tt ? 'red' : 'teal'}`}>{m.ct}s</div><div className="l">工位工时 CT（Σ生效非异常ST）</div></div>
        <div className="metric"><div className="v">{m.tt}s</div><div className="l">TT（IE主管配置）</div></div>
        <div className="metric"><div className={`v ${m.tt_gap > 0 ? 'red' : 'teal'}`}>{m.tt_gap > 0 ? '+' : ''}{m.tt_gap}s</div><div className="l">CT−TT 差</div></div>
        <div className="metric"><div className="v teal">{m.va_pct}%</div><div className="l">VA占比</div></div>
        <div className="metric"><div className="v amber">{m.rnva_pct}%</div><div className="l">RNVA占比</div></div>
        <div className="metric"><div className="v red">{m.nva_pct}%</div><div className="l">NVA占比</div></div>
        <div className="metric"><div className="v amber">{m.outlier_count}</div><div className="l">异常要素（不计入ST）</div></div>
      </div>

      {templateCoverage && (
        <div className="card" style={{ marginBottom: 14 }}>
          <h3>模板动作覆盖率</h3>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <span className="tag t-blue">
              总覆盖率 {(templateCoverage.coverage_pct * 100).toFixed(1)}%
            </span>
            <span className="tag t-blue">有效观测 {templateCoverage.observed_action_samples}/{templateCoverage.expected_action_samples}</span>
            <span className="tag t-gray">模板动作 {templateCoverage.action_count} 项</span>
          </div>
          <div className="table-scroll" style={{ marginTop: 10 }}>
            <table>
              <thead><tr>
                <th className="num">步序</th><th>类型</th><th>模板动作</th>
                <th>有效样本</th><th>覆盖率</th><th>缺失循环</th><th>统计异常循环</th>
              </tr></thead>
              <tbody>
                {templateCoverage.actions.map((action) => (
                  <tr key={action.template_element_id}>
                    <td className="num">{action.step_no}</td>
                    <td>{action.type}</td>
                    <td>{action.desc}</td>
                    <td>{action.effective_sample_count}</td>
                    <td>{action.coverage_cycle_count}/{action.eligible_cycle_count} ({(action.coverage_pct * 100).toFixed(0)}%)</td>
                    <td>{action.missing_cycle_numbers.length
                      ? action.missing_cycle_numbers.map((cycleNo) => `循环${cycleNo}`).join('、')
                      : '—'}</td>
                    <td>{action.statistical_outlier_cycle_numbers.length
                      ? action.statistical_outlier_cycle_numbers.map((cycleNo) => `循环${cycleNo}`).join('、')
                      : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
            覆盖率以正常纳入统计循环为分母；异常值样本保留在记录中，但不计入有效样本与标准工时。
          </div>
        </div>
      )}

      {cycleActionOutliers.length > 0 && (
        <details className="card" style={{ marginBottom: 14 }}>
          <summary><b>统计异常值动作样本（{cycleActionOutliers.length} 个动作）</b></summary>
          <div className="table-scroll" style={{ marginTop: 10 }}>
            <table>
              <thead><tr>
                <th className="num">#</th><th>类型</th><th>动作</th><th>剔除循环</th><th>保留有效样本</th>
              </tr></thead>
              <tbody>
                {cycleActionOutliers.map((action) => (
                  <tr key={action.element_id}>
                    <td className="num">{action.seq}</td>
                    <td>{action.type}</td>
                    <td>{action.desc}</td>
                    <td>{action.statistical_outlier_cycle_numbers.map((cycleNo) => `循环${cycleNo}`).join('、')}</td>
                    <td>{action.effective_sample_count}/{action.eligible_cycle_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      <div className="card" style={{ marginBottom: 14 }}>
        <h3>VA / RNVA / NVA <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>RNVA = Required Non-Value Added（必要非增值）</span></h3>
        <div className="row" style={{ justifyContent: 'center' }}>
          <PieChart size={200} centerValue={`${m.ct}s`} centerLabel="CT"
            segments={[
              { label: 'VA', value: m.va, color: VA_COLOR.VA },
              { label: 'RNVA', value: m.rnva, color: VA_COLOR.RNVA },
              { label: 'NVA', value: m.nva, color: VA_COLOR.NVA },
            ]} />
        </div>
        <div className="va-note">
          判定总纲（动素三分法）：<b>VA</b> = 有效动素，改变产品形态或性能；<b>RNVA</b>（Required Non-Value Added，必要非增值）= 辅助动素，当前工艺条件下必需——有规范依据的检查、物流所必需的移物、人机配合所需的等待，只能压缩不能直接删；<b>NVA</b> = 无效动素，纯浪费。
          <span className="va-note-flow">改善优先序：<b>删 NVA → 压 RNVA → 简 VA</b></span>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>规则浪费信号（{analysis.wastes.length} 条 · 确定性触发器）</h3>
          <a className="btn sm" href={taskRouteHref(`#/ai-waste/${encodeURIComponent(station.station_id)}${source ? `?source=${source}` : ''}`, taskId)}>去浪费识别深化 →</a>
        </div>
        <div className="muted" style={{ fontSize: 12, margin: '6px 0 8px' }}>
          这些是第 1 步从事实自动触发的浪费信号，是第 2 步「浪费识别」的输入；完整证据、问题清单与人工/AI 条目在第 2 步查看。
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {wasteGroups.length === 0
            ? <span className="muted">本工位未触发浪费规则。</span>
            : wasteGroups.map((g) => (
              <span key={g.type} className="tag t-red" title={g.evidences.slice(0, 3).join('；')}>
                {g.type} ×{g.count} · {g.involved_s}s · {g.pct}%
              </span>
            ))}
        </div>
      </div>

      {/* 事实表只保留要素属性、ST 与 VA 归属；浪费和措施在后续工作流处理。 */}
      {analysis.detail && analysis.detail.length > 0 && (
        <div className="card" style={{ marginBottom: 14 }}>
          <h3>动作要素明细（{analysis.detail.length} 个生效要素 · 事实层）</h3>
          <div className="table-scroll">
            <table aria-label="动作要素明细">
              <thead><tr>
                <th className="num" style={{ width: 40 }}>#</th>
                {showSegmentColumn && <th style={{ width: 190 }}>作业段 / 段内序号</th>}
                <th style={{ width: 90 }}>类型</th>
                <th>作业内容</th>
                <th className="num" style={{ width: 64 }}>ST(s)</th>
                <th style={{ width: 84 }}>分类</th>
              </tr></thead>
              <tbody>
                {analysis.detail.map((row) => (
                  <tr key={row.element_id}>
                    <td className="num">{row.seq}</td>
                    {showSegmentColumn && (
                      <td>
                        <div>第 {row.segment_no ?? '—'} 段{row.segment_name ? ` · ${row.segment_name}` : ''}</div>
                        <div className="muted">段内序号 {row.segment_seq ?? '—'}</div>
                      </td>
                    )}
                    <td>{row.type}</td>
                    <td>{row.desc}{row.is_cycle_variation && <span className="tag t-amber" style={{ marginLeft: 6 }}>循环变体</span>}</td>
                    <td className="num">{row.std_time}</td>
                    <td><span className={`tag ${row.va_class === 'VA' ? 't-teal' : row.va_class === 'RNVA' ? 't-amber' : 't-red'}`}>{row.va_class}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
            {showSegmentColumn
              ? '多段结果中的 # 为工位级连续序号；段内序号保留各作业段内部顺序。浪费证据和改善措施分别在后续步骤处理。'
              : '本页只呈现事实：类型、作业内容、ST 与 VA 归属。浪费证据和改善措施分别在后续步骤处理。'}
          </div>
        </div>
      )}

      <div className="card" style={{ marginBottom: 14 }}>
        <h3>待复核队列（低置信度 {analysis.pending.length} 条）</h3>
        {analysis.pending.length === 0 ? (
          <div className="empty">无需复核：当前来源线没有低置信度待办。</div>
        ) : (
          <div className="queue">
            {analysis.pending.map((item) => (
              <div key={item.element_id} className="row" style={{ justifyContent: 'space-between', borderBottom: '1px dashed var(--line)', padding: '6px 0' }}>
                <div>
                  <b>#{item.seq} {item.desc}</b>
                  <div className="muted">{item.type} · 暂定 {item.va_effective} · {item.va_reason}</div>
                </div>
                {canVaOverride && (
                  <button className="btn sm" onClick={() => setVaEdit({ element_id: item.element_id, value: item.va_effective, reason: '', desc: item.desc })}>确认/改判</button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {analysis.outliers.length > 0 && (
        <details className="card" style={{ marginBottom: 14 }}>
          <summary><b>异常要素（{analysis.outliers.length} 条 · 不计入 ST）</b></summary>
          <div className="table-scroll" style={{ marginTop: 10 }}>
            <table>
              <thead><tr><th className="num">#</th><th>类型</th><th>描述</th><th>原因</th><th className="num">时长(s)</th></tr></thead>
              <tbody>
                {analysis.outliers.map((o) => (
                  <tr key={o.element_id}><td className="num">{o.seq}</td><td>{o.type}</td><td>{o.desc}</td><td>{o.reason}</td><td className="num">{o.dur_s}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      {objectSensitive.length > 0 && (
        <details className="card" style={{ marginBottom: 14, borderLeft: '3px solid var(--amber)' }}>
          <summary><b>可选核实：对象敏感要素（{objectSensitive.length} 条）</b></summary>
          <div className="muted" style={{ fontSize: 12, margin: '8px 0' }}>
            增值性取决于操作对象。此区仅供核实，不属于待办，也不阻塞后续流程。
          </div>
          <div className="queue">
            {objectSensitive.map((e) => (
              <div key={e.element_id} className="row" style={{ justifyContent: 'space-between', borderBottom: '1px dashed var(--line)', padding: '6px 0' }}>
                <div>
                  <b>#{e.seq} {e.desc}</b>
                  <div className="muted">{e.type} · 自动判定 {e.va_effective ?? e.va_class}</div>
                </div>
                {canVaOverride && (
                  <button className="btn sm" onClick={() => setVaEdit({ element_id: e.element_id, value: e.va_effective ?? e.va_class, reason: '', desc: e.desc })}>确认/改判</button>
                )}
              </div>
            ))}
          </div>
        </details>
      )}

      <details className="card" style={{ marginBottom: 14 }}>
        <summary><b>双手作业图（辅助参考）</b></summary>
        <div className="muted" style={{ fontSize: 12, margin: '8px 0' }}>
          未拆分左右手的双手要素只供参考，不代表真实双手负荷。
        </div>
        <HandsChart hands={analysis.hands} />
      </details>

      {vaEdit && (
        <div className="modal-mask" onClick={() => setVaEdit(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>确认 / 改判 VA归类</h3>
            <p className="muted">#{vaEdit.desc}</p>
            <div className="form">
              <div className="field">
                <label>VA类别</label>
                {/* v3.59.1 SelectMenu 自绘，根治原生 popup 漂移飞走 */}
                <SelectMenu ariaLabel="VA 类别"
                  value={vaEdit.value}
                  onChange={(v) => setVaEdit({ ...vaEdit, value: v })}
                  options={[
                    { value: 'VA', label: 'VA' },
                    { value: 'RNVA', label: 'RNVA' },
                    { value: 'NVA', label: 'NVA' },
                  ]} />
              </div>
              <div className="field">
                <label>改判理由（≥5字；留空=直接确认暂定归类）</label>
                <input value={vaEdit.reason} onChange={(e) => setVaEdit({ ...vaEdit, reason: e.target.value })} placeholder="如：治具已定向，预对可消除" />
              </div>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn" onClick={() => setVaEdit(null)}>取消</button>
                <button className="btn primary" disabled={busy} onClick={applyVa}>确认</button>
              </div>
            </div>
          </div>
        </div>
      )}


    </div>
  );
}
