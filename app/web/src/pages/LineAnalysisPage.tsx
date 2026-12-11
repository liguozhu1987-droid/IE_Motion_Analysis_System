import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type DecompositionTask, type LineAnalysis, type Station } from '../api';
import SelectMenu from '../components/SelectMenu';
import YamazumiChart from '../components/YamazumiChart';
import { getCurrentTaskId } from '../taskContext';

type Source = 'manual' | 'ai_assisted';
type SourceSummary = {
  expected: number;
  counts: { manual: number; ai_assisted: number };
  missing: { manual: string[]; ai_assisted: string[] };
  taskNo: string | null;
};

const sourceName: Record<Source, string> = {
  manual: '手工分解',
  ai_assisted: 'AI 自动分解',
};

function sourceSummary(result: LineAnalysis): SourceSummary {
  if (!result.source_station_counts || !result.source_missing_station_ids) {
    throw new Error(
      '产线分析 API 版本不匹配：响应缺少来源完整性字段。请构建并重启 app/api 后刷新；如已重启，请确认前后端连接的是同一环境。',
    );
  }
  return {
    expected: result.expected_station_count ?? result.station_count,
    counts: result.source_station_counts,
    missing: result.source_missing_station_ids,
    taskNo: result.task_scope?.task_no ?? null,
  };
}

function completeSources(summary: SourceSummary): Source[] {
  return (['manual', 'ai_assisted'] as Source[])
    .filter((source) => summary.expected > 0 && summary.counts[source] === summary.expected);
}

export default function LineAnalysisPage({
  lineId,
  stations,
  initialTaskId,
  initialSource,
}: {
  lineId: string;
  stations: Station[];
  initialTaskId?: string;
  initialSource?: Source;
}) {
  const [tasks, setTasks] = useState<DecompositionTask[]>([]);
  const [taskId, setTaskId] = useState('');
  const [source, setSource] = useState<Source | ''>('');
  const [availability, setAvailability] = useState<SourceSummary | null>(null);
  const [analysis, setAnalysis] = useState<LineAnalysis | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const lineStations = useMemo(() => stations.filter((station) => station.line_id === lineId), [stations, lineId]);
  const operation = useRef(0);

  const inspect = useCallback(async (selectedTaskId: string, preferredSource: Source | undefined, requestId: number) => {
    const task = selectedTaskId || undefined;
    const overview = await api.lineAnalysis(lineId, task);
    if (requestId !== operation.current) return;
    const summary = sourceSummary(overview);
    setAvailability(summary);
    setTaskId(selectedTaskId);

    if (preferredSource) {
      const selected = await api.lineAnalysis(lineId, task, preferredSource);
      if (requestId === operation.current) {
        setSource(preferredSource);
        setAnalysis(selected);
      }
      return;
    }

    const complete = completeSources(summary);
    if (complete.length === 1) {
      const selected = await api.lineAnalysis(lineId, task, complete[0]);
      if (requestId === operation.current) {
        setSource(complete[0]);
        setAnalysis(selected);
      }
      return;
    }
    if (requestId === operation.current) {
      setSource('');
      setAnalysis(null);
    }
  }, [lineId]);

  useEffect(() => {
    let alive = true;
    const requestId = ++operation.current;
    const initialize = async () => {
      setLoading(true);
      setError(null);
      setTaskId('');
      setSource('');
      setAvailability(null);
      setAnalysis(null);
      try {
        const response = await api.listTasks({ line_id: lineId, limit: 50 });
        if (!alive) return;
        const availableTasks = response.items;
        setTasks(availableTasks);

        const preferredTaskId = initialTaskId
          || availableTasks.find((task) => task.task_id === getCurrentTaskId())?.task_id
          || '';
        if (preferredTaskId) {
          await inspect(preferredTaskId, initialSource, requestId);
          return;
        }

        if (availableTasks.length === 0) {
          await inspect('', initialSource, requestId);
          return;
        }

        let latestPartial: { taskId: string; summary: SourceSummary } | null = null;
        for (const task of availableTasks) {
          if (!alive) return;
          try {
            const overview = await api.lineAnalysis(lineId, task.task_id);
            if (requestId !== operation.current) return;
            const summary = sourceSummary(overview);
            if (!latestPartial) latestPartial = { taskId: task.task_id, summary };
            const complete = completeSources(summary);
            if (complete.length === 1) {
              await inspect(task.task_id, complete[0], requestId);
              return;
            }
            if (complete.length > 1) {
              if (requestId !== operation.current) return;
              setTaskId(task.task_id);
              setAvailability(summary);
              setSource('');
              setAnalysis(null);
              return;
            }
          } catch (candidateError) {
            if (!(candidateError instanceof ApiError) || candidateError.status !== 404) throw candidateError;
          }
        }

        if (latestPartial) {
          if (requestId !== operation.current) return;
          setTaskId(latestPartial.taskId);
          setAvailability(latestPartial.summary);
          setSource('');
          setAnalysis(null);
          return;
        }
      } catch (loadError) {
        if (alive && requestId === operation.current) setError((loadError as Error).message);
      } finally {
        if (alive && requestId === operation.current) setLoading(false);
      }
    };
    void initialize();
    return () => { alive = false; operation.current += 1; };
  }, [initialSource, initialTaskId, inspect, lineId]);

  const selectTask = async (nextTaskId: string) => {
    const requestId = ++operation.current;
    setLoading(true);
    setError(null);
    setAvailability(null);
    setAnalysis(null);
    setSource('');
    try {
      await inspect(nextTaskId, undefined, requestId);
    } catch (loadError) {
      if (requestId === operation.current) setError((loadError as Error).message);
    } finally {
      if (requestId === operation.current) setLoading(false);
    }
  };

  const selectSource = async (nextSource: Source) => {
    const requestId = ++operation.current;
    setLoading(true);
    setError(null);
    try {
      const selected = await api.lineAnalysis(lineId, taskId || undefined, nextSource);
      if (requestId === operation.current) {
        setSource(nextSource);
        setAnalysis(selected);
      }
    } catch (loadError) {
      if (requestId === operation.current) {
        setAnalysis(null);
        setError((loadError as Error).message);
      }
    } finally {
      if (requestId === operation.current) setLoading(false);
    }
  };

  const sourceLabel = source ? sourceName[source] : '请选择来源线';
  const taskLabel = availability?.taskNo
    ? `${availability.taskNo} · 工位任务快照`
    : taskId ? taskId : '历史兼容数据';
  const lineName = analysis?.line_name ?? lineStations[0]?.line_id ?? lineId;
  const missingNames = (analysis?.missing_station_ids ?? []).map((id) =>
    lineStations.find((station) => station.station_id === id)?.name ?? id);
  const bottlenecks = (analysis?.rows ?? [])
    .filter((row) => row.ct_s > row.tt_s)
    .sort((a, b) => (b.ct_s - b.tt_s) - (a.ct_s - a.tt_s))
    .slice(0, 5);
  const maxCt = Math.max(0, ...(analysis?.rows ?? []).map((row) => row.ct_s));
  const taskOptions = [
    { value: '', label: '历史兼容数据（无任务选择）' },
    ...tasks.map((task) => ({
      value: task.task_id,
      label: `${task.task_no} · ${task.name} · ${task.station_count} 工位${task.is_legacy ? ' · 历史' : ''}`,
    })),
  ];

  const stationAnalysisHref = (stationId: string) => {
    const params = new URLSearchParams();
    if (taskId) params.set('task_id', taskId);
    if (source) params.set('source', source);
    const query = params.toString();
    return `#/analysis/${encodeURIComponent(stationId)}${query ? `?${query}` : ''}`;
  };

  return (
    <div>
      <div className="page-head">
        <h1>{lineName} · 产线分析</h1>
        <span className="sub mono">{lineId} · {taskLabel} · {sourceLabel}</span>
        <span className="tag t-blue">线级分析</span>
      </div>

      <div className="filter-bar no-print">
        <div className="filter-item">
          <span>分析任务</span>
          <SelectMenu
            ariaLabel="选择产线分析任务"
            value={taskId}
            onChange={(value) => { void selectTask(value); }}
            options={taskOptions}
            triggerStyle={{ minWidth: 250 }}
          />
        </div>
        <div className="filter-item">
          <span>来源线</span>
          {(['manual', 'ai_assisted'] as Source[]).map((value) => (
            <button
              key={value}
              type="button"
              className={`btn sm${source === value ? ' primary' : ''}`}
              disabled={!availability || availability.counts[value] === 0 || loading}
              onClick={() => { void selectSource(value); }}
            >
              {sourceName[value]}（{availability?.counts[value] ?? '—'} 个工位）
            </button>
          ))}
        </div>
        <span className="muted" style={{ fontSize: 12 }}>
          同一任务内按各工位锁定版本分析；手工与 AI 来源不混合。
        </span>
      </div>

      {error && <div className="error-banner">{error}</div>}
      {loading && <div className="card empty">正在加载产线分析…</div>}
      {!loading && availability && !source && (
        <div className="card empty">
          {completeSources(availability).length > 1
            ? '该任务同时存在完整的手工与 AI 来源，请明确选择一条来源线。'
            : '没有完整的单一来源数据。请选择来源线查看部分结果；系统会标出缺失工位，不会拼接其他任务。'}
        </div>
      )}
      {!loading && availability && !availability.taskNo && !taskId && (
        <div className="note">
          历史兼容数据：按各工位当前有效版本计算，不代表同一任务快照；建立分解任务后，系统将优先使用任务锁定版本。
        </div>
      )}
      {!loading && !availability && !analysis && !error && (
        <div className="card empty">
          当前没有可自动使用的完整任务。可选择具体任务与来源线；如需查看历史兼容数据，请在任务下拉框中主动选择。
        </div>
      )}

      {!loading && analysis && (
        <>
          {missingNames.length > 0 && (
            <div className="note">
              当前为部分产线视图：{analysis.station_count}/{analysis.expected_station_count ?? analysis.station_count} 个工位有「{source ? sourceName[source] : '选定来源'}」结果；
              缺少 {missingNames.join('、')}。未从其他任务补取数据。
            </div>
          )}

          <div className="metrics" style={{ marginBottom: 14 }}>
            <div className="metric"><div className="v">{analysis.balance_rate}%</div><div className="l">线平衡率</div></div>
            <div className="metric"><div className="v">{analysis.tt_s}s</div><div className="l">TT</div></div>
            <div className="metric"><div className="v">{analysis.station_count}</div><div className="l">参与分析工位数</div></div>
            <div className="metric"><div className="v">{maxCt}s</div><div className="l">瓶颈 CT（最大工位 CT）</div></div>
          </div>

          <div className="card" style={{ marginBottom: 14 }}>
            <h3>山积图（按任务工序顺序）</h3>
            <YamazumiChart
              rows={analysis.rows}
              referenceValue={analysis.tt_s}
              referenceLabel="TT"
              referenceColor="#b3372f"
              referenceDashArray="6 4"
              balanceBenchmarkCt={maxCt}
              warningValue={null}
              warningLabel="瓶颈 CT"
              peakLabel="瓶颈"
              secondaryMetric="va"
            />
            <div className="legend">
              <span><i style={{ background: 'var(--teal)' }} />VA</span>
              <span><i style={{ background: 'var(--amber)' }} />RNVA</span>
              <span><i style={{ background: 'var(--red)' }} />NVA</span>
              <span className="muted">虚线=TT · 红字=瓶颈 · 异常要素不计入 CT</span>
            </div>
          </div>

          <div className="card" style={{ marginBottom: 14 }}>
            <h3>超节拍瓶颈（Top 5 · CT &gt; TT）</h3>
            {bottlenecks.length === 0 ? <div className="empty">当前来源线没有工位超过 TT。</div> : (
              <div className="table-scroll">
                <table>
                  <thead><tr><th>工位</th><th className="num">CT</th><th className="num">TT</th><th className="num">超出</th><th /></tr></thead>
                  <tbody>
                    {bottlenecks.map((row) => (
                      <tr key={row.station_id}>
                        <td>{row.name}<span className="muted mono"> {row.station_code ?? row.station_id}</span></td>
                        <td className="num">{row.ct_s}s</td>
                        <td className="num">{row.tt_s}s</td>
                        <td className="num" style={{ color: 'var(--red)' }}>+{(row.ct_s - row.tt_s).toFixed(2)}s</td>
                        <td><a className="btn sm" href={stationAnalysisHref(row.station_id)}>查看工位分析</a></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card">
            <h3>全工位数值（{analysis.station_count} 个参与工位）</h3>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th className="num">工序</th><th>工位</th><th className="num">版本</th>
                    <th className="num">CT</th><th className="num">TT</th><th className="num">CT−TT</th>
                    <th className="num">VA</th><th className="num">RNVA</th><th className="num">NVA</th>
                  </tr>
                </thead>
                <tbody>
                  {analysis.rows.map((row) => (
                    <tr key={row.station_id}>
                      <td className="num">{row.seq_no}</td>
                      <td><a href={stationAnalysisHref(row.station_id)}>{row.name}</a><span className="muted mono"> {row.station_code ?? row.station_id}</span></td>
                      <td className="num">v{row.version}</td>
                      <td className="num">{row.ct_s}s</td>
                      <td className="num">{row.tt_s}s</td>
                      <td className="num" style={{ color: row.ct_s > row.tt_s ? 'var(--red)' : 'var(--teal)' }}>
                        {row.ct_s > row.tt_s ? '+' : ''}{(row.ct_s - row.tt_s).toFixed(2)}s
                      </td>
                      <td className="num">{row.va_s}s</td>
                      <td className="num">{row.rnva_s}s</td>
                      <td className="num">{row.nva_s}s</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
