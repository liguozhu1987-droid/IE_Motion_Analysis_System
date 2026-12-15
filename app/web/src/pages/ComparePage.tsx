import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type CompareResult, type DecompositionTask } from '../api';
import { useAuth } from '../auth';
import AiCallBanner from '../components/AiCallBanner';
import SelectMenu from '../components/SelectMenu';
import { getCurrentTaskId, taskRouteHref } from '../taskContext';
import '../styles/station-comparison-yamazumi.css';

const seconds = (value: number) => `${Number(value || 0).toFixed(1)}s`;

function StationYamazumi({ data }: { data: CompareResult }) {
  const maxCt = Math.max(data.prev.ct, data.curr.ct, 1);
  const sides = [
    { key: 'prev', label: `改善前 v${data.prev.version}`, metrics: data.prev.metrics },
    { key: 'curr', label: `改善后 v${data.curr.version}`, metrics: data.curr.metrics },
  ];
  const parts = [
    { key: 'va', label: 'VA', className: 'station-yamazumi-va' },
    { key: 'rnva', label: 'RNVA', className: 'station-yamazumi-rnva' },
    { key: 'nva', label: 'NVA', className: 'station-yamazumi-nva' },
  ] as const;

  return (
    <section className="card station-yamazumi" aria-labelledby="station-yamazumi-heading">
      <div className="station-yamazumi-head">
        <h3 id="station-yamazumi-heading">工位山积图（改善前 / 后）</h3>
        <div className="station-yamazumi-legend" aria-label="时间类别">
          {parts.map((part) => <span key={part.key}><i className={part.className} aria-hidden="true" />{part.label}</span>)}
        </div>
      </div>
      <figure aria-describedby="station-yamazumi-caption">
        <figcaption id="station-yamazumi-caption" className="muted">
          同一 CT 刻度；柱段表示 VA、RNVA、NVA 标准工时。
        </figcaption>
        <div className="station-yamazumi-plot" role="img" aria-label={`改善前 CT ${seconds(data.prev.ct)}，改善后 CT ${seconds(data.curr.ct)}；各柱堆叠显示 VA、RNVA、NVA`}>
          <div className="station-yamazumi-axis" aria-hidden="true">
            <span>{seconds(maxCt)}</span><span>0s</span>
          </div>
          <div className="station-yamazumi-columns" aria-hidden="true">
            {sides.map((side) => (
              <div className="station-yamazumi-column" key={side.key}>
                <strong>{seconds(side.metrics.ct)}</strong>
                <div className="station-yamazumi-track">
                  <div className="station-yamazumi-bar" style={{ height: `${side.metrics.ct / maxCt * 100}%` }}>
                    {parts.map((part) => (
                      <span
                        key={part.key}
                        className={part.className}
                        style={{ height: `${side.metrics.ct > 0 ? Math.max(0, side.metrics[part.key] / side.metrics.ct * 100) : 0}%` }}
                        title={`${part.label} ${seconds(side.metrics[part.key])}`}
                      />
                    ))}
                  </div>
                </div>
                <span>{side.label}</span>
              </div>
            ))}
          </div>
        </div>
      </figure>
      <div className="station-yamazumi-table-wrap" role="region" aria-labelledby="station-yamazumi-table-caption" tabIndex={0}>
        <table>
          <caption id="station-yamazumi-table-caption">改善前后工位 CT 构成（秒）</caption>
          <thead>
            <tr><th scope="col">项目</th>{sides.map((side) => <th scope="col" key={side.key}>{side.label}</th>)}</tr>
          </thead>
          <tbody>
            <tr><th scope="row">CT</th>{sides.map((side) => <td key={side.key}>{seconds(side.metrics.ct)}</td>)}</tr>
            {parts.map((part) => (
              <tr key={part.key}>
                <th scope="row">{part.label}</th>
                {sides.map((side) => <td key={side.key}>{seconds(side.metrics[part.key])}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/**
 * 单工位改善前后 CT 与要素对比；货币收益仅在任务级产线场景计算。
 * Phase 3 #107：可选对比任务上下文（compare?task_id=）；不传时行为逐字不变。
 */
export default function ComparePage({ stationId, taskId: initialTaskId }: { stationId: string; taskId?: string }) {
  const { can } = useAuth();
  const [data, setData] = useState<CompareResult | null>(null);
  const [needsRetest, setNeedsRetest] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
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
      setNeedsRetest(false);
      setBlocked(null);
      setAvailableLines(res.available_lines ?? []);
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
        <span className="muted" style={{ fontSize: 12 }}>本站 CT 与要素对比；收益仅在任务级产线场景计算</span>
        <div className="spacer" />
        {taskId && <a className="btn sm" href={`#/task-compare/${encodeURIComponent(taskId)}`}>查看任务产线场景</a>}
        <a className="btn sm" href={taskRouteHref(`#/cases/${encodeURIComponent(stationId)}`, taskId)}>回改善闭环</a>
        <button className="btn" onClick={() => window.print()}>打印 / 导出PDF</button>
        {can('compare:read') && <button className="btn primary" disabled={interpBusy} onClick={runInterpret}>{interpBusy ? '解读中…' : 'AI 解读差异'}</button>}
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
      </div>

      {data.warnings.length > 0 && <div className="note">{data.warnings.join('；')}</div>}

      <StationYamazumi data={data} />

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
          ΔCT 为本站 CT 差（CT=Σ生效且非异常要素 ST）；本页不计算单工位货币收益。任务级收益按全线改善前后瓶颈 CT 差、工厂小时费率和任务项目下一自然年 CBCO Volume 计算。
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
