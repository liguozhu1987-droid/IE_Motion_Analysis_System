import { useEffect, useMemo, useRef, useState } from 'react';
import {
  api, ApiError, type LineAnalysis, type TaskLineBalanceSuggestionResult, type TaskStationLink,
} from '../api';
import { useAuth } from '../auth';
import YamazumiChart from './YamazumiChart';

interface Props {
  taskId: string;
  lineId: string;
  taskLinks?: TaskStationLink[];
  initialAnalysis?: LineAnalysis | null;
  analysisLoading?: boolean;
  analysisError?: string | null;
  showActualCharts?: boolean;
  presentation?: 'inline' | 'dialog';
  triggerClassName?: string;
}

type DialogView = 'closed' | 'chart' | 'suggestions';

const METHOD_LABEL: Record<TaskLineBalanceSuggestionResult['suggestions'][number]['method'], string> = {
  E: '取消',
  C: '合并',
  R: '重排',
  S: '简化',
  BALANCE: '工位再平衡',
};

function balanceLabel(value: number): string {
  if (value >= 85) return '相对较均衡';
  if (value >= 70) return '存在不均衡';
  return '优先评估改善';
}

export default function TaskLineBalancePanel({
  taskId,
  lineId,
  taskLinks,
  initialAnalysis,
  analysisLoading = false,
  analysisError = null,
  showActualCharts = true,
  presentation = 'inline',
  triggerClassName = 'btn sm',
}: Props) {
  const { can } = useAuth();
  const canGenerate = can('suggestion:generate');
  const [fetchedAnalysis, setFetchedAnalysis] = useState<LineAnalysis | null>(null);
  const [fetchedLoading, setFetchedLoading] = useState(false);
  const [fetchedError, setFetchedError] = useState<string | null>(null);
  const [dialogView, setDialogView] = useState<DialogView>('closed');
  const [generation, setGeneration] = useState<TaskLineBalanceSuggestionResult | null>(null);
  const [generating, setGenerating] = useState(false);
  const [generationError, setGenerationError] = useState<string | null>(null);
  const [generationMessage, setGenerationMessage] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const generationSequence = useRef(0);
  const analysis = initialAnalysis !== undefined ? initialAnalysis : fetchedAnalysis;
  const loading = initialAnalysis !== undefined ? analysisLoading : fetchedLoading;
  const error = initialAnalysis !== undefined ? analysisError : fetchedError;
  const dialogOpen = presentation === 'dialog'
    ? dialogView !== 'closed'
    : dialogView === 'suggestions';

  useEffect(() => {
    if (initialAnalysis !== undefined || (presentation === 'dialog' && dialogView !== 'chart')) return;
    let active = true;
    setFetchedLoading(true);
    setFetchedError(null);
    api.lineAnalysis(lineId, taskId)
      .then((result) => { if (active) setFetchedAnalysis(result); })
      .catch((err: unknown) => {
        if (active) setFetchedError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err));
      })
      .finally(() => { if (active) setFetchedLoading(false); });
    return () => { active = false; };
  }, [dialogView, initialAnalysis, lineId, presentation, taskId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (dialogOpen && !dialog.open) dialog.showModal();
    else if (!dialogOpen && dialog.open) dialog.close();
  }, [dialogOpen]);

  useEffect(() => {
    generationSequence.current += 1;
    setGeneration(null);
    setGenerationError(null);
    setGenerationMessage(null);
    setDialogView('closed');
  }, [taskId]);

  const rows = useMemo(
    () => [...(analysis?.rows ?? [])].sort((a, b) => a.seq_no - b.seq_no),
    [analysis?.rows],
  );
  const commonAtt = useMemo(() => {
    if (rows.length === 0 || rows[0].tt_s <= 0) return null;
    const first = rows[0].tt_s;
    return rows.every((row) => row.tt_s > 0 && Math.abs(row.tt_s - first) < 0.01) ? first : null;
  }, [rows]);
  const missingNames = useMemo(() => {
    const names = new Map((taskLinks ?? []).map((link) => [
      link.station_id,
      `${link.station_code_snapshot || link.station_id} · ${link.station_name_snapshot}`,
    ]));
    return (analysis?.missing_station_ids ?? []).map((id) => names.get(id) ?? id);
  }, [analysis?.missing_station_ids, taskLinks]);
  const expectedStationCount = analysis?.expected_station_count
    ?? taskLinks?.filter((link) => link.membership_status === 'active').length
    ?? analysis?.station_count
    ?? 0;
  const operatorRows = useMemo(() => {
    const maxCt = Math.max(0, ...rows.map((row) => row.operator_ct_s));
    return rows.map((row) => ({
      ...row,
      ct_s: row.operator_ct_s,
      va_s: row.operator_va_s,
      rnva_s: row.operator_rnva_s,
      nva_s: row.operator_nva_s,
      va_pct: row.operator_va_pct,
      is_bottleneck: maxCt > 0 && Math.abs(row.operator_ct_s - maxCt) < 1e-6,
    }));
  }, [rows]);
  const maxCtRow = rows.reduce((max, row) => row.ct_s > (max?.ct_s ?? 0) ? row : max, rows[0]);
  const overAttCount = rows.filter((row) => row.tt_s > 0 && row.ct_s > row.tt_s).length;
  const maxOperatorCtRow = operatorRows.reduce((max, row) => row.ct_s > (max?.ct_s ?? 0) ? row : max, operatorRows[0]);
  const operatorOverAttCount = operatorRows.filter((row) => row.tt_s > 0 && row.ct_s > row.tt_s).length;

  const generate = async () => {
    const requestId = ++generationSequence.current;
    setGenerating(true);
    setGenerationError(null);
    setGenerationMessage(null);
    try {
      const result = await api.generateTaskLineBalanceSuggestions(taskId);
      if (requestId !== generationSequence.current) return;
      setGeneration(result);
      setGenerationMessage(result.suggestions.length > 0
        ? `已生成 ${result.suggestions.length} 条待评估建议。`
        : '本次未生成有充分依据的建议。');
      setDialogView('suggestions');
    } catch (err) {
      if (requestId !== generationSequence.current) return;
      setGenerationError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err));
    } finally {
      if (requestId === generationSequence.current) setGenerating(false);
    }
  };

  const renderChart = () => {
    if (loading) return <div className="task-empty" role="status">正在加载任务工位分析…</div>;
    if (error) return <div className="task-error" role="alert">任务线平衡加载失败：{error}</div>;
    if (!analysis || rows.length === 0) {
      return <div className="task-empty">任务中暂无已分解工位数据，完成工位分解后即可计算线平衡。</div>;
    }

    return (
      <>
        <h3 className="task-lb-subheading">工位 Line Balance</h3>
        <div className="task-lb-kpis">
          <div className="task-lb-kpi">
            <span>线平衡率</span>
            <strong>{analysis.balance_rate.toFixed(1)}%</strong>
            <small>{balanceLabel(analysis.balance_rate)} · 系统提示档</small>
          </div>
          <div className="task-lb-kpi">
            <span>参与计算工位</span>
            <strong>{analysis.station_count}/{expectedStationCount}</strong>
            <small>无分解数据工位不计入平衡率</small>
          </div>
          <div className="task-lb-kpi">
            <span>最大工位 CT</span>
            <strong>{maxCtRow ? `${maxCtRow.ct_s.toFixed(2)}s` : '—'}</strong>
            <small>{maxCtRow ? `${maxCtRow.station_code ?? maxCtRow.station_id} · ${maxCtRow.name}` : '暂无瓶颈数据'}</small>
          </div>
          <div className="task-lb-kpi">
            <span>超过工位 ATT</span>
            <strong>{rows.some((row) => row.tt_s > 0) ? overAttCount : '—'}</strong>
            <small>CT 与任务快照中的工位 ATT 对照</small>
          </div>
        </div>
        <p className="task-lb-note">
          工位平衡率 = Σ工位 CT ÷（最大工位 CT × 参与工位数）。系统提示档沿用现有界面参考区间（&lt;70%、70–&lt;85%、≥85%），不是行业统一标准；
          它衡量负荷相对均匀度，不等同于产能达标。行业节拍应依据可用生产时间和客户需求确认，
          <a href="https://www.lean.org/lexicon-terms/takt-time/" target="_blank" rel="noreferrer">Lean Enterprise Institute：Takt Time</a>；
          工位工作要素相对节拍的分配可参考
          <a href="https://www.lean.org/lexicon-terms/operator-balance-chart/" target="_blank" rel="noreferrer">Operator Balance Chart</a>。
        </p>
        {analysis.station_count < expectedStationCount && (
          <div className="task-context-banner" role="note">
            当前是部分数据：{analysis.station_count}/{expectedStationCount} 个活动工位参与计算。
            {missingNames.length > 0 && <> 尚缺：{missingNames.join('、')}。</>}
            未分解工位不计入该比率，补齐后再将其作为任务整体结论。
          </div>
        )}
        {commonAtt === null && rows.some((row) => row.tt_s > 0) && (
          <p className="task-lb-note">各工位 ATT 不一致或未全部设置，因此不绘制单一共同 ATT 线；下方表格保留各工位任务快照 ATT。</p>
        )}
        <figure className="task-lb-figure">
          <div className="task-lb-chart-scroll" role="region" aria-label="任务各工位山积图" tabIndex={0}>
            <YamazumiChart
              rows={rows}
              referenceValue={commonAtt}
              referenceLabel="ATT"
              balanceBenchmarkCt={maxCtRow?.ct_s ?? null}
              warningLabel="瓶颈工位 / 警戒线"
              peakLabel="瓶颈"
              ariaLabel="按任务工序顺序排列的工位工时堆积图，显示公式汇总 CT、共同瓶颈负荷率、瓶颈警戒线和 ATT"
            />
          </div>
          <figcaption>
            按任务工序顺序显示各工位 VA/RNVA/NVA 工时构成；柱顶为 CT 汇总值，柱下负荷率按共同瓶颈工位 CT 计算，红色虚线为瓶颈/警戒线，蓝色点线为 ATT；异常要素不计入 CT。
            {commonAtt === null ? ' ATT 差异见数值表。' : ''}
          </figcaption>
        </figure>
        <section className="task-lb-comparison-section">
          <h3 className="task-lb-subheading">作业人员 Line Balance</h3>
          <p className="task-lb-note">
            以每个纳入分析的工位作为一个作业人员统计单元（当前任务数据未记录人员与工位的独立配属或多人配置）。
            人员净作业时间 = 工位 CT − 等待时间；等待按动作标准 v{analysis.rule_versions.motion_standard} 中
            <code>time_bucket=wait</code> 的动作类型识别，不按描述猜测。
          </p>
          <div className="task-lb-kpis">
            <div className="task-lb-kpi">
              <span>人员线平衡率</span>
              <strong>{analysis.operator_balance_rate.toFixed(1)}%</strong>
              <small>{balanceLabel(analysis.operator_balance_rate)} · 系统提示档</small>
            </div>
            <div className="task-lb-kpi">
              <span>参与工位（人员代理）</span>
              <strong>{analysis.station_count}/{expectedStationCount}</strong>
              <small>未分解工位不计入平衡率</small>
            </div>
            <div className="task-lb-kpi">
              <span>最大人员净作业时间</span>
              <strong>{maxOperatorCtRow ? `${maxOperatorCtRow.ct_s.toFixed(2)}s` : '—'}</strong>
              <small>{maxOperatorCtRow ? `${maxOperatorCtRow.station_code ?? maxOperatorCtRow.station_id} · ${maxOperatorCtRow.name}` : '暂无人员负荷数据'}</small>
            </div>
            <div className="task-lb-kpi">
              <span>超过 ATT 的人员代理</span>
              <strong>{operatorRows.some((row) => row.tt_s > 0) ? operatorOverAttCount : '—'}</strong>
              <small>净作业时间与任务 ATT 快照对照</small>
            </div>
          </div>
          <p className="task-lb-note">
            人员平衡率 = Σ人员净作业时间 ÷（最大工位 CT × 参与工位数）；两种平衡率共用瓶颈工位 CT 作基准，人员警戒线则按最大人员净作业时间绘制。
          </p>
          <figure className="task-lb-figure">
            <div className="task-lb-chart-scroll" role="region" aria-label="任务作业人员净作业时间山积图" tabIndex={0}>
              <YamazumiChart
                rows={operatorRows}
                referenceValue={commonAtt}
                referenceLabel="ATT"
                balanceBenchmarkCt={maxCtRow?.ct_s ?? null}
                warningLabel="人员最大工时 / 警戒线"
                peakLabel="人员最大"
                ariaLabel="按任务工序顺序排列并排除等待时间的作业人员工时堆积图，显示公式汇总工时、共同瓶颈负荷率、人员警戒线和 ATT"
              />
            </div>
            <figcaption>
              仅从人员作业时间中扣除等待动作，其余 VA/RNVA/NVA 构成与工位图使用相同口径；柱顶为净作业工时汇总值，柱下负荷率仍按共同瓶颈工位 CT 计算，红色虚线为最大人员工时警戒线，蓝色点线为 ATT。
              {commonAtt === null ? ' ATT 差异见下方数值表。' : ''}
            </figcaption>
          </figure>
        </section>
        <div className="task-lb-table-wrap" role="region" aria-label="任务工位与作业人员线平衡数值对照表" tabIndex={0}>
          <table className="task-table">
            <caption>任务工位与作业人员 CT、等待时间及动作构成（秒）</caption>
            <thead>
              <tr>
                <th scope="col">顺序</th><th scope="col">工位</th><th scope="col">版本</th>
                <th scope="col">工位 CT</th><th scope="col">等待</th><th scope="col">人员净作业</th>
                <th scope="col">ATT 快照</th><th scope="col">工位 CT−ATT</th><th scope="col">人员−ATT</th>
                <th scope="col">工位 VA / RNVA / NVA</th><th scope="col">人员 VA / RNVA / NVA</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.station_id}>
                  <td>{row.seq_no}</td>
                  <th scope="row">{row.station_code ?? row.station_id} · {row.name}</th>
                  <td>v{row.version}</td>
                  <td>{row.ct_s.toFixed(2)}</td>
                  <td>{row.wait_s.toFixed(2)}</td>
                  <td>{row.operator_ct_s.toFixed(2)}</td>
                  <td>{row.tt_s > 0 ? row.tt_s.toFixed(2) : '—'}</td>
                  <td>{row.tt_s > 0 ? `${row.ct_s > row.tt_s ? '+' : ''}${(row.ct_s - row.tt_s).toFixed(2)}` : '—'}</td>
                  <td>{row.tt_s > 0 ? `${row.operator_ct_s > row.tt_s ? '+' : ''}${(row.operator_ct_s - row.tt_s).toFixed(2)}` : '—'}</td>
                  <td>VA {row.va_s.toFixed(2)} / RNVA {row.rnva_s.toFixed(2)} / NVA {row.nva_s.toFixed(2)}</td>
                  <td>VA {row.operator_va_s.toFixed(2)} / RNVA {row.operator_rnva_s.toFixed(2)} / NVA {row.operator_nva_s.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  };

  const renderSuggestions = () => (
    <>
      <div className="task-lb-dialog-head">
        <div>
          <h1 id="task-lb-dialog-title">AI 线平衡优化建议</h1>
          <p>任务级建议仅供 IE/工艺/质量/安全责任人评估，不代表已批准方案，也不会自动进入改善闭环。</p>
        </div>
        <button type="button" className="btn ghost sm" onClick={() => setDialogView(presentation === 'dialog' ? 'chart' : 'closed')}>
          {presentation === 'dialog' ? '返回图表' : '关闭'}
        </button>
      </div>
      {generationError && <div className="task-error" role="alert">{generationError}</div>}
      {generationMessage && <div className="task-message" role="status">{generationMessage}</div>}
      {generation?.discarded_count ? (
        <div className="task-context-banner" role="note">
          有 {generation.discarded_count} 条模型输出因引用的工位/动作序号无效而被丢弃；请以已校验建议为准。
        </div>
      ) : null}
      {!generation ? (
        <div className="task-empty">尚未生成建议。返回图表后点击“生成 AI 建议”。</div>
      ) : generation.suggestions.length === 0 ? (
        <div className="task-empty">本次没有生成有充分依据的建议；可先补齐工位分解数据或核查 ATT/工时依据。</div>
      ) : (
        <ol className="task-lb-suggestion-list">
          {generation.suggestions.map((suggestion, index) => (
            <li className="task-lb-suggestion" key={`${generation.generated_at}-${index}`}>
              <div className="task-lb-suggestion-title">
                <strong>{suggestion.title}</strong>
                <span className="task-status">{METHOD_LABEL[suggestion.method]}</span>
              </div>
              <p><b>问题依据：</b>{suggestion.problem}</p>
              <p><b>措施：</b>{suggestion.measure}</p>
              <p><b>预期效果：</b>{suggestion.expected_effect}</p>
              <p><b>风险/前提：</b>{suggestion.risk}</p>
              <p><b>验证：</b>{suggestion.verification}</p>
              <div className="task-lb-references">
                <b>涉及任务动作：</b>
                {suggestion.references.map((reference) => (
                  <div key={reference.station_id}>
                    <strong>{reference.station_code} · {reference.station_name} · v{reference.version}</strong>
                    <ul>
                      {reference.elements.map((element) => (
                        <li key={`${reference.station_id}-${element.seq}`}>
                          {element.segment_name ? `${element.segment_name} · ` : ''}#{element.seq}
                          {element.segment_seq ? `（段内 ${element.segment_seq}）` : ''} · {element.desc}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </li>
          ))}
        </ol>
      )}
      {generation && (
        <p className="task-lb-note">模型：{generation.model} · 生成于 {new Date(generation.generated_at).toLocaleString()}</p>
      )}
    </>
  );

  return (
    <>
      {presentation === 'inline' ? (
        <section className="task-card task-lb-panel">
          <div className="task-list-head">
            <div>
              <h2>{showActualCharts ? '任务 Line Balance' : 'AI 线平衡建议'}</h2>
              <p className="muted">
                {showActualCharts
                  ? '按此任务工位及锁定分析版本并列展示工位负荷与扣除等待后的人员净作业负荷。'
                  : '保留任务级建议入口；旧版实际线平衡图暂不显示，规划图在上方查看。'}
              </p>
            </div>
            <div className="task-lb-actions">
              {canGenerate && (
                <button type="button" className="btn sm" disabled={generating || loading || rows.length === 0} onClick={() => void generate()}>
                  {generating ? '正在生成…' : generation ? '重新生成 AI 建议' : '生成 AI 建议'}
                </button>
              )}
              <button type="button" className="btn ghost sm" disabled={!generation} onClick={() => setDialogView('suggestions')}>
                查看建议清单{generation ? `（${generation.suggestions.length}）` : ''}
              </button>
            </div>
          </div>
          {generationError && <div className="task-error" role="alert">{generationError}</div>}
          {generationMessage && <div className="task-message" role="status">{generationMessage}</div>}
          {showActualCharts ? renderChart() : (
            <>
              {loading && <p className="task-empty" role="status">正在加载任务建议依据…</p>}
              {!loading && error && <div className="task-error" role="alert">AI 建议依据加载失败：{error}</div>}
              {!loading && !error && rows.length === 0 && (
                <p className="task-empty">当前任务暂无可用于生成 AI 线平衡建议的已分解数据。</p>
              )}
            </>
          )}
          {!canGenerate && (
            <p className="task-lb-note">
              {showActualCharts ? '当前账号没有 AI 建议生成权限，仍可查看任务线平衡分析。' : '当前账号没有 AI 建议生成权限。'}
            </p>
          )}
        </section>
      ) : (
        <button type="button" className={triggerClassName} onClick={() => setDialogView('chart')}>
          任务 Line Balance
        </button>
      )}
      <dialog
        ref={dialogRef}
        className="task-lb-dialog"
        aria-labelledby="task-lb-dialog-title"
        onClose={() => setDialogView('closed')}
      >
        {dialogView === 'suggestions' ? renderSuggestions() : (
          <>
            <div className="task-lb-dialog-head">
              <div>
                <h1 id="task-lb-dialog-title">任务 Line Balance</h1>
                <p>任务 {taskId} · 产线 {lineId}</p>
              </div>
              <button type="button" className="btn ghost sm" onClick={() => setDialogView('closed')}>关闭</button>
            </div>
            {renderChart()}
            <div className="task-lb-actions">
              {canGenerate ? (
                <button type="button" className="btn sm" disabled={generating || loading || rows.length === 0} onClick={() => void generate()}>
                  {generating ? '正在生成…' : generation ? '重新生成 AI 建议' : '生成 AI 建议'}
                </button>
              ) : <span className="muted">当前账号没有 AI 建议生成权限。</span>}
              <button type="button" className="btn ghost sm" disabled={!generation} onClick={() => setDialogView('suggestions')}>
                查看建议清单{generation ? `（${generation.suggestions.length}）` : ''}
              </button>
              {generationError && <span className="task-error-inline" role="alert">{generationError}</span>}
              {generationMessage && <span className="muted" role="status">{generationMessage}</span>}
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
