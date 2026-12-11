import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type BenefitParamsLine, type CompareResult, type DecompositionTask } from '../api';
import { useAuth } from '../auth';
import AiCallBanner from '../components/AiCallBanner';
import SelectMenu from '../components/SelectMenu';
import { getCurrentTaskId, taskRouteHref } from '../taskContext';

/**
 * 改善前后对比 + 收益参数设置（v3.0：benefit-params 按线 lines[] 整体读写）。
 * 保存策略：先拉全量 lines → 替换/追加本线条目 → 整体 POST（后端为整体替换语义）。
 * Phase 3 #107：可选对比任务上下文（compare?task_id=）；不传时行为逐字不变。
 */
export default function ComparePage({ stationId, taskId: initialTaskId }: { stationId: string; taskId?: string }) {
  const { can, user } = useAuth();
  const [data, setData] = useState<CompareResult | null>(null);
  const [needsRetest, setNeedsRetest] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lineId, setLineId] = useState('');
  const [form, setForm] = useState({ rate: '', output: '', realization: '' });
  const [configured, setConfigured] = useState<BenefitParamsLine | null>(null);
  const [interp, setInterp] = useState<{ interpretation: string; regressionWarnings: string[]; generated_by: string } | null>(null);
  /** AI 解读进行态（独立于共享 busy，只控制本按钮文案） */
  const [interpBusy, setInterpBusy] = useState(false);
  /* #107：本工位可参与的任务 + 当前对比任务（'' = 默认兼容模式） */
  const [tasks, setTasks] = useState<DecompositionTask[]>([]);
  const [taskId, setTaskId] = useState(initialTaskId ?? getCurrentTaskId());
  /** v3.67：对比来源线（'' = 自动选同一来源线内最近两版） */
  const [source, setSource] = useState<'manual' | 'ai_assisted' | ''>('');
  const [availableLines, setAvailableLines] = useState<NonNullable<CompareResult['available_lines']>>([]);
  /** 跨线/混合版本/无复测等来源线阻断：单独展示，不落到“只有 v1”空态 */
  const [blocked, setBlocked] = useState<{ code?: string; message: string } | null>(null);

  const canSaveParams = can('settings:benefit-write');

  useEffect(() => {
    setTaskId(initialTaskId ?? getCurrentTaskId());
  }, [initialTaskId, stationId]);

  useEffect(() => {
    let alive = true;
    api.listTasks({ station_id: stationId, limit: 100 })
      .then((ts) => { if (alive) setTasks(ts.items ?? []); })
      .catch(() => { /* 任务下拉是增强项，失败不打断对比页 */ });
    return () => { alive = false; };
  }, [stationId]);

  const load = useCallback(async () => {
    try {
      const res = await api.compare(stationId, undefined, undefined, taskId || undefined, source || undefined);
      setData(res);
      setLineId(res.station.line_id);
      setNeedsRetest(false);
      setBlocked(null);
      setAvailableLines(res.available_lines ?? []);
      const p = await api.benefitParams();
      const entry = p.lines.find((l) => l.line_id === res.station.line_id) ?? null;
      setConfigured(entry);
      setForm(entry ? {
        rate: String(entry.rate_yuan_per_hour),
        output: String(entry.daily_output),
        realization: String(entry.land_rate),
      } : { rate: '', output: '', realization: '' });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const code = err.code;
        if (code === 'CROSS_SOURCE_COMPARE' || code === 'MIXED_SOURCE_VERSION'
          || code === 'SOURCE_MISMATCH' || code === 'SOURCE_NO_RETEST' || code === 'SAME_VERSION') {
          const lines = (err.payload?.available_lines ?? []) as NonNullable<CompareResult['available_lines']>;
          if (Array.isArray(lines) && lines.length > 0) setAvailableLines(lines);
          setBlocked({ code, message: err.message });
          setData(null);
          setNeedsRetest(false);
          setError(null);
          return;
        }
        setNeedsRetest(true);
        setError(null);
        return;
      }
      setError((err as Error).message);
    }
  }, [stationId, taskId, source]);

  useEffect(() => {
    load().catch((err) => setError(err.message));
  }, [load]);

  const runInterpret = async () => {
    setInterpBusy(true); setError(null);
    try {
      // 与页面展示严格同一对版本/任务/来源线，避免解读对象错位
      setInterp(await api.interpret(
        stationId, data?.prev.version, data?.curr.version,
        taskId || undefined, source || undefined,
      ));
      setMsg('AI 差异解读完成：结果见下方「AI 差异解读」卡片（待审状态）');
    } catch (err) {
      setMsg(null);
      setError((err as Error).message);
    } finally {
      setInterpBusy(false);
    }
  };

  const saveParams = async () => {
    if (!lineId) return;
    const rate = Number(form.rate);
    const output = Number(form.output);
    const realization = Number(form.realization);
    if (!Number.isFinite(rate) || rate < 10 || rate > 500
      || !Number.isFinite(output) || output < 1 || output > 100000
      || !Number.isFinite(realization) || realization <= 0 || realization > 1) {
      setError('请填写有效参数：费率 10–500 元/工时、日产量 1–100000 件、落地率大于 0 且不超过 1。');
      return;
    }
    setBusy(true); setError(null);
    try {
      const current = await api.benefitParams();
      const next: BenefitParamsLine = {
        line_id: lineId,
        rate_yuan_per_hour: rate,
        daily_output: output,
        land_rate: realization,
        configured_by: user?.displayName || user?.username || 'IE主管',
        configured_at: new Date().toISOString().slice(0, 10),
      };
      const others = current.lines.filter((l) => l.line_id !== lineId);
      const res = await api.saveBenefitParams([...others, next]);
      setConfigured(res.lines.find((l) => l.line_id === lineId) ?? next);
      setMsg('收益参数已保存（按线一条，公式固定；其他产线参数不受影响）');
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.hint) setError(`${err.message}（${err.hint}）`);
      else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const taskSelector = tasks.length > 0 ? (
    <div className="row no-print" style={{ marginBottom: 10, alignItems: 'center', gap: 8 }}>
      <span className="muted">改善任务：</span>
      <SelectMenu ariaLabel="改善任务" value={taskId} onChange={(value) => {
        setTaskId(value);
        setData(null);
        setError(null);
        setInterp(null);
      }}
        options={[{ value: '', label: '请选择任务' }, ...tasks.map((t) => ({ value: t.task_id, label: `${t.task_no} ${t.name}` }))]} />
      {(() => {
        const selected = tasks.find((task) => task.task_id === taskId);
        const baseline = selected?.baseline_task_id
          ? tasks.find((task) => task.task_id === selected.baseline_task_id)
          : null;
        return baseline ? <span className="muted">基准任务：{baseline.task_no}</span> : null;
      })()}
    </div>
  ) : null;
  if (needsRetest) {
    return (
      <div>
        {taskSelector}
        <div className="page-head"><h1>改善前后对比</h1><div className="spacer" /><a className="btn" href="#/stations">← 工位清单</a></div>
        <div className="card empty">
          该工位尚无复测版本（只有v1），无法对比。<br />
          流程：改善实施 → 在分解工作台点“开始复测”（封存旧版）→ 提交复测分解 → 回到本页。
          <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
            <a className="btn primary" href={taskRouteHref(`#/workbench/${encodeURIComponent(stationId)}`, taskId)}>去开始复测</a>
          </div>
        </div>
      </div>
    );
  }

  if (blocked) {
    return (
      <div>
        {taskSelector}
        <div className="page-head"><h1>改善前后对比</h1><div className="spacer" /><a className="btn" href="#/stations">← 工位清单</a></div>
        <div className="card empty">
          <p style={{ marginBottom: 8 }}><b>无法对比：</b>{blocked.message}</p>
          <p className="muted">AI 自动分解与手工分解是两条并行的分解线，不能作为改善前后版本。对比只在同一来源线内、改善前后两个版本之间进行。</p>
          {availableLines.length > 0 && (
            <div className="row" style={{ justifyContent: 'center', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
              {availableLines.map((l) => (
                <button key={l.line} type="button" className={`btn sm${source === l.source ? ' primary' : ''}`}
                  disabled={l.count < 2}
                  title={l.count < 2 ? `${l.label}只有 ${l.count} 个版本，无法对比` : l.versions.map((v) => `v${v}`).join(' / ')}
                  onClick={() => setSource(l.source)}>
                  {l.label}（{l.count} 版）
                </button>
              ))}
            </div>
          )}
          <div className="row" style={{ justifyContent: 'center', marginTop: 14 }}>
            <a className="btn primary" href={taskRouteHref(`#/workbench/${encodeURIComponent(stationId)}`, taskId)}>去分解工作台</a>
          </div>
        </div>
      </div>
    );
  }

  if (!data) return <div>{taskSelector}<div className="card empty" role={error ? 'alert' : 'status'}>{error ?? '加载中…'}</div></div>;

  const delta = data.delta_ct;
  const deltaPct = data.prev.ct > 0 ? Math.round((delta / data.prev.ct) * 1000) / 10 : 0;
  const activeLine = data.source_line ?? (source === 'ai_assisted' ? 'ai' : source === 'manual' ? 'manual' : '');
  const lineLabel = activeLine === 'ai' ? 'AI 自动分解' : activeLine === 'manual' ? '手工分解' : '混合来源';

  return (
    <div>
      {taskSelector}
      <div className="page-head">
        <h1>{data.station.name} · 改善前后对比</h1>
        <span className="sub mono">{data.station.station_code ?? data.station.station_id} · v{data.prev.version} → v{data.curr.version} · {data.station.line_id} · {lineLabel}</span>
        <span className="tag t-blue">第 5 步 / 5</span>
        <span className="muted" style={{ fontSize: 12 }}>产出：同来源线前后验证 / 收益 · 闭环完成</span>
        <div className="spacer" />
        {taskId && <a className="btn sm" href={`#/task-compare/${encodeURIComponent(taskId)}`}>查看任务产线场景</a>}
        <a className="btn sm" href={taskRouteHref(`#/cases/${encodeURIComponent(stationId)}`, taskId)}>回改善闭环</a>
        <button className="btn" onClick={() => window.print()}>打印 / 导出PDF</button>
        {can('compare:read') && <button className="btn primary" disabled={busy || interpBusy} onClick={runInterpret}>{interpBusy ? '解读中…' : 'AI 解读差异'}</button>}
      </div>

      {/* v3.67：来源线选择（AI 与手工分开对比；默认自动选同线最近两版） */}
      {availableLines.length > 0 && (
        <div className="filter-bar no-print">
          <div className="filter-item">
            <span>对比来源线</span>
            {availableLines.map((l) => (
              <button key={l.line} type="button"
                className={`btn sm${activeLine === l.line ? ' primary' : ''}`}
                disabled={l.count < 2}
                title={l.count < 2 ? `${l.label}只有 ${l.count} 个版本，无法对比` : l.versions.map((v) => `v${v}`).join(' / ')}
                onClick={() => setSource(l.source)}>
                {l.label}（{l.count} 版）
              </button>
            ))}
          </div>
          <span className="muted" style={{ fontSize: 12 }}>AI 与手工为两条独立分解线，不做跨线对比</span>
        </div>
      )}

      {error && <div className="error-banner">{error}</div>}
      {msg && <div className="success-banner">{msg}</div>}
      {/* v3.61：AI 调用全局横幅（统一反馈件；结果落在下方「AI 差异解读」卡片） */}
      <AiCallBanner active={interpBusy} label="正在调用 AI 差异解读" phase="LLM 生成中，通常需要数十秒" />

      <div className="metrics" style={{ marginBottom: 14 }}>
        <div className="metric"><div className="v">v{data.prev.version}</div><div className="l">改善前 CT {data.prev.ct}s</div></div>
        <div className="metric"><div className="v">v{data.curr.version}</div><div className="l">改善后 CT {data.curr.ct}s</div></div>
        <div className="metric"><div className={`v ${delta > 0 ? 'teal' : 'red'}`}>{delta > 0 ? '−' : '+'}{Math.abs(delta)}s</div><div className="l">单件节省（{deltaPct}%）</div></div>
        <div className="metric"><div className="v amber">{data.pairing_rate}%</div><div className="l">要素配对率</div></div>
        <div className="metric">
          <div className={`v ${data.benefit ? 'teal' : 'red'}`}>
            {data.benefit ? `¥${data.benefit.annual_yuan.toLocaleString()}` : '未配置'}
          </div>
          <div className="l">年化收益（估算）</div>
        </div>
      </div>

      {data.warnings.length > 0 && <div className="note">{data.warnings.join('；')}</div>}

      <div className="split" style={{ marginBottom: 14 }}>
        <div className="card">
          <h3>收益估算（一行公式）</h3>
          {data.benefit ? (
            <>
              <div className="mono" style={{ background: '#f7f9fc', padding: 10, borderRadius: 8 }}>
                年化收益 = 节省秒数({data.benefit.saved_s_per_unit}) × 日产量({data.benefit.daily_output}) × 365 × 费率({data.benefit.rate_yuan_per_hour}元/工时) ÷ 3600 × 落地率({data.benefit.realization_rate})
                <br />= <b>¥{data.benefit.annual_yuan.toLocaleString()}/年</b>
              </div>
              <div className="muted" style={{ marginTop: 8 }}>参数配置人：{data.benefit.configured_by ?? '—'} · {data.benefit.configured_at ?? ''}（IE主管一次性写入，公式固定）</div>
            </>
          ) : (
            <div className="law"><b>参数未配置，不计算收益（不猜默认值）。</b>请在右侧填写综合费率与日产量。</div>
          )}
        </div>

        <div className="card no-print">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h3 style={{ margin: 0 }}>收益参数（线级：{lineId}）</h3>
            {canSaveParams && <a className="btn sm ghost" href="#/settings">全部产线 →</a>}
          </div>
          <form className="form" aria-label="收益参数配置" onSubmit={(event) => {
            event.preventDefault();
            void saveParams();
          }}>
            <div className="field"><label htmlFor="compare-rate">综合费率（元/工时，10~500，必填）</label><input id="compare-rate" name="rate" type="number" min="10" max="500" step="any" required value={form.rate} onChange={(e) => setForm({ ...form, rate: e.target.value })} /></div>
            <div className="field"><label htmlFor="compare-output">日产量（件/日，1~100000，必填）</label><input id="compare-output" name="daily-output" type="number" min="1" max="100000" step="1" required value={form.output} onChange={(e) => setForm({ ...form, output: e.target.value })} /></div>
            <div className="field"><label htmlFor="compare-realization">落地率（0~1，按已确认口径填写，必填）</label><input id="compare-realization" name="realization-rate" type="number" min="0.01" max="1" step="0.01" required value={form.realization} onChange={(e) => setForm({ ...form, realization: e.target.value })} /></div>
            {canSaveParams ? (
              <button type="submit" className="btn primary" disabled={busy}>保存参数</button>
            ) : (
              <div className="muted">当前角色无参数保存权限（settings:benefit-write）</div>
            )}
            {configured && <div className="muted">当前生效：{configured.rate_yuan_per_hour}元/h · {configured.daily_output}件/日 · {configured.land_rate}</div>}
          </form>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <h3>前后要素对比（{data.pairs.length} 组配对）</h3>
        <table>
          <thead>
            <tr>
              <th>#</th><th>改善前要素（v{data.prev.version}）</th><th className="num">ST</th>
              <th>改善后要素（v{data.curr.version}）</th><th className="num">ST</th>
              <th>配对</th><th className="num">ΔST</th>
            </tr>
          </thead>
          <tbody>
            {data.pairs.map((pair, index) => (
              <tr key={index}>
                <td className="num">{index + 1}</td>
                <td>{pair.prev ? `#${pair.prev.seq} ${pair.prev.desc}` : '—'}<div className="muted">{pair.prev?.type} {pair.referenced ? '· 有措施引用' : ''}</div></td>
                <td className="num">{pair.prev?.std_time ?? '—'}</td>
                <td>{pair.curr ? `#${pair.curr.seq} ${pair.curr.desc}` : <span className="muted">未匹配，待核对</span>}</td>
                <td className="num">{pair.curr?.std_time ?? '—'}</td>
                <td>
                  <span className={`tag ${pair.quality === 'success' ? 't-teal' : pair.quality === 'partial' ? 't-amber' : 't-gray'}`}>
                    {pair.quality === 'success' ? '匹配' : pair.quality === 'partial' ? '相似候选' : '未匹配'}
                  </span>
                </td>
                <td className="num" style={{ color: pair.delta_std > 0 ? 'var(--teal)' : pair.delta_std < 0 ? 'var(--red)' : undefined }}>
                  {pair.quality === 'unmatched' ? '—' : `${pair.delta_std > 0 ? '−' : pair.delta_std < 0 ? '+' : ''}${Math.abs(pair.delta_std)}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row" style={{ marginTop: 10, gap: 24 }}>
          <div><b>新增要素：</b>{data.added.length === 0 ? '无' : data.added.map((el) => `#${el.seq} ${el.desc}`).join('；')}</div>
          <div><b>前版未匹配：</b>{data.removed.length === 0 ? '无' : data.removed.map((el) => `#${el.seq} ${el.desc}`).join('；')}</div>
        </div>
      </div>

      <div className="card">
        <h3>版本信息与计算口径</h3>
        <table>
          <tbody>
            <tr><th style={{ width: 160 }}>工位</th><td>{data.station.name}（{data.station.station_id}）</td><th style={{ width: 120 }}>产线</th><td>{data.station.line_id}</td></tr>
            <tr><th>对比版本</th><td>v{data.prev.version}（{data.prev.element_count}要素, CT {data.prev.ct}s） → v{data.curr.version}（{data.curr.element_count}要素, CT {data.curr.ct}s）</td><th>TT</th><td>{data.station.tt_s}s</td></tr>
            <tr><th>VA占比</th><td>{data.prev.metrics.va_pct}% → {data.curr.metrics.va_pct}%</td><th>NVA占比</th><td>{data.prev.metrics.nva_pct}% → {data.curr.metrics.nva_pct}%</td></tr>
            <tr><th>生成日期</th><td>{new Date().toLocaleDateString()}</td><th>备注</th><td>未匹配项需核对，不自动认定为已消除</td></tr>
          </tbody>
        </table>
        <div className="muted" style={{ marginTop: 8 }}>
           ΔCT口径：工位级 CT 差为权威口径（CT=Σ生效且非异常要素ST）；要素级做归因。收益=节省秒数×日产量×365×费率÷3600×落地率，仅为估算，不进财务口径。
        </div>
      </div>

      {interp && (
        <div className="card" style={{ marginBottom: 14, borderLeft: '3px solid var(--blue)' }}>
          <h3>AI 差异解读（待审 · {interp.generated_by === 'ai' ? 'AI 生成' : '系统模板'}）</h3>
          <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', margin: 0 }}>{interp.interpretation}</pre>
          {interp.regressionWarnings.length > 0 && (
            <div className="note" style={{ marginTop: 8 }}>倒退预警：{interp.regressionWarnings.join('；')}</div>
          )}
          <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
            AI 文案仅供参考，定量结论以本页规则计算为准；采纳请人工研判。
          </div>
        </div>
      )}
    </div>
  );
}
