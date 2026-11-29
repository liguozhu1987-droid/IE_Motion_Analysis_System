import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, type LineSummaryRow, type Station, type WorkbenchDigestPreference, type WorkbenchResponse, type WorkbenchTask, type WorkbenchTodo } from '../api';
import { useAuth } from '../auth';
import SelectMenu from '../components/SelectMenu';
import { setCurrentTaskId } from '../taskContext';

interface Props {
  lines: LineSummaryRow[];
  stations: Station[];
}

const STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  active: '进行中',
  closed: '已完成',
  archived: '已归档',
  legacy: '历史归集',
};

const PAGE_SIZE = 20;

export default function MyWorkbenchPage({ lines, stations }: Props) {
  const { can } = useAuth();
  const [scope, setScope] = useState<'owned' | 'participating' | 'all'>('owned');
  const [queryInput, setQueryInput] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<WorkbenchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [digestError, setDigestError] = useState<string | null>(null);
  const [digestPreference, setDigestPreference] = useState<WorkbenchDigestPreference | null>(null);
  const [digestBusy, setDigestBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [taskName, setTaskName] = useState('');
  const [lineId, setLineId] = useState('');
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [stationIds, setStationIds] = useState<Set<string>>(new Set());
  const createDialogRef = useRef<HTMLDialogElement>(null);

  const lineOptions = useMemo(() => {
    const available = new Set(stations.map((station) => station.line_id));
    return lines.filter((line) => available.has(line.line_id))
      .map((line) => ({ value: line.line_id, label: `${line.line_name} (${line.line_id})` }));
  }, [lines, stations]);
  const lineStations = useMemo(
    () => stations.filter((station) => station.line_id === lineId)
      .sort((a, b) => a.station_id.localeCompare(b.station_id)),
    [lineId, stations],
  );

  useEffect(() => {
    const dialog = createDialogRef.current;
    if (!dialog) return;
    if (createOpen && !dialog.open) dialog.showModal();
    else if (!createOpen && dialog.open) dialog.close();
  }, [createOpen]);

  useEffect(() => {
    if (!lineId && lineOptions[0]) setLineId(lineOptions[0].value);
  }, [lineId, lineOptions]);

  useEffect(() => {
    setStationIds(new Set());
  }, [lineId]);

  useEffect(() => {
    let alive = true;
    api.workbenchDigestPreference()
      .then((preference) => { if (alive) setDigestPreference(preference); })
      .catch((err: unknown) => {
        if (alive) setDigestError(err instanceof ApiError ? err.message : (err as Error).message);
      });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    api.myWorkbench({ scope, q: query, page, limit: PAGE_SIZE })
      .then((response) => { if (alive) setResult(response); })
      .catch((err: unknown) => {
        if (alive) {
          setError(err instanceof ApiError ? err.message : (err as Error).message);
          setResult(null);
        }
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [scope, query, page]);

  const lineNames = useMemo(() => new Map(lines.map((line) => [line.line_id, line.line_name])), [lines]);
  const totalPages = Math.max(1, Math.ceil((result?.total ?? 0) / PAGE_SIZE));
  const todos = (result?.items ?? []).flatMap((task) =>
    task.todo_items.map((todo) => ({ task, todo }))).slice(0, 5);

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPage(1);
    setQuery(queryInput.trim());
  };

  const toggleStation = (id: string) => {
    setStationIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const createTask = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!taskName.trim() || !lineId || createBusy) return;
    if (periodStart && periodEnd && periodStart > periodEnd) {
      setCreateError('观测时间段起始日不能晚于结束日');
      return;
    }
    setCreateBusy(true);
    setCreateError(null);
    try {
      const created = await api.createTask({
        line_id: lineId,
        name: taskName.trim(),
        period_start: periodStart || undefined,
        period_end: periodEnd || undefined,
        station_ids: [...stationIds],
      });
      setCurrentTaskId(created.task_id);
      window.location.hash = `#/tasks/${encodeURIComponent(created.task_id)}`;
    } catch (err) {
      setCreateError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setCreateBusy(false);
    }
  };

  const updateDigestPreference = async (enabled: boolean) => {
    if (digestBusy) return;
    setDigestBusy(true);
    setDigestError(null);
    try {
      setDigestPreference(await api.setWorkbenchDigestPreference(enabled));
    } catch (err) {
      setDigestError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setDigestBusy(false);
    }
  };

  const roleLabel = (task: WorkbenchTask) => {
    if (task.is_owner) return '负责人';
    if (task.is_creator) return '创建者';
    if (task.is_legacy) return '历史归集';
    return task.member_role === 'operator' ? '参与者' : '查看者';
  };

  const todoLink = (task: WorkbenchTask, todo: WorkbenchTodo) => (
    <a className="btn primary sm" href={todo.href} key={`${task.task_id}:${todo.kind}`}>
      {todo.label}
    </a>
  );

  return (
    <section className="my-workbench">
      <header className="my-workbench-head">
        <div>
          <div className="eyebrow">My Workspace</div>
          <h1>我的工作台</h1>
          <p>从你创建、负责或参与的任务继续工作；工位数据仍受原有权限控制。</p>
        </div>
        {can('element:write') && (
          <button className="btn primary" type="button" onClick={() => setCreateOpen(true)}>创建改善任务</button>
        )}
      </header>

      <section className="my-workbench-guide">
        <strong>从这里开始</strong>
        <span>创建或打开任务</span><b aria-hidden="true">→</b>
        <span>纳入有权限的工位并完成分解</span><b aria-hidden="true">→</b>
        <span>查看分析与改善待办</span>
      </section>

      <section className="my-workbench-digest">
        <div>
          <strong>每周邮件摘要</strong>
          <p>每周一 09:00（北京时间）发送带明确截止日期的任务待办，不包含工位或 Case 明细。</p>
          {digestPreference?.email_configured === false && <small>账号尚未登记邮箱，请联系管理员补充后订阅。</small>}
          {digestPreference?.delivery_ready === false && <small>服务器邮件通道或工作台登录地址尚未配置；正式配置完成后才会发送。</small>}
          {digestError && <small className="task-error-inline" role="alert">{digestError}</small>}
        </div>
        <label className="my-workbench-digest-toggle">
          <input type="checkbox" checked={digestPreference?.enabled ?? false}
            disabled={!digestPreference || !digestPreference.email_configured || digestBusy}
            onChange={(event) => void updateDigestPreference(event.target.checked)} />
          <span>{digestPreference?.enabled ? '已订阅' : '未订阅'}</span>
        </label>
      </section>

      <section className="my-workbench-summary" aria-label="任务汇总">
        <div className="task-summary"><span>匹配任务</span><strong>{result?.summary.task_count ?? '—'}</strong></div>
        <div className="task-summary"><span>本页待办</span><strong>{result?.summary.todo_count_on_page ?? '—'}</strong></div>
        <div className="task-summary"><span>本页进行中</span><strong>{result?.summary.active_count_on_page ?? '—'}</strong></div>
        <div className="task-summary"><span>本页草稿</span><strong>{result?.summary.draft_count_on_page ?? '—'}</strong></div>
      </section>

      <section className="task-card">
        <div className="my-workbench-controls">
          <div className="my-workbench-tabs" role="tablist" aria-label="任务范围">
            <button type="button" role="tab" aria-selected={scope === 'owned'}
              className={scope === 'owned' ? 'active' : ''} onClick={() => { setScope('owned'); setPage(1); }}>
              我创建 / 负责的
            </button>
            <button type="button" role="tab" aria-selected={scope === 'participating'}
              className={scope === 'participating' ? 'active' : ''} onClick={() => { setScope('participating'); setPage(1); }}>
              我参与的
            </button>
            <button type="button" role="tab" aria-selected={scope === 'all'}
              className={scope === 'all' ? 'active' : ''} onClick={() => { setScope('all'); setPage(1); }}>
              全部可见（含历史）
            </button>
          </div>
          <form className="my-workbench-search" onSubmit={submitSearch}>
            <input aria-label="搜索任务" value={queryInput} maxLength={64}
              placeholder="按任务名称或编号搜索"
              onChange={(event) => setQueryInput(event.target.value)} />
            <button className="btn sm" type="submit">搜索</button>
          </form>
        </div>

        {error && <div className="task-error" role="alert">{error}</div>}
        {loading ? (
          <div className="task-empty">正在读取任务…</div>
        ) : !result || result.items.length === 0 ? (
          <div className="my-workbench-empty">
            <h2>{scope === 'owned' ? '还没有创建或负责的任务' : scope === 'participating' ? '暂无参与中的任务' : '暂无可见任务'}</h2>
            <p>{scope === 'owned'
              ? '创建第一项改善任务后，可以在这里集中查看进度与下一步待办。'
              : scope === 'participating' ? '任务负责人邀请你加入后，相关任务会显示在这里。' : '你有权限访问的任务和历史归集会显示在这里。'}</p>
            {scope === 'owned' && can('element:write') && (
              <button className="btn primary" type="button" onClick={() => setCreateOpen(true)}>创建第一项任务</button>
            )}
          </div>
        ) : (
          <>
            <div className="my-workbench-todo-list">
              <div className="my-workbench-section-title">
                <h2>优先处理</h2><span className="muted">最多显示当前页前 5 项</span>
              </div>
              {todos.length === 0 ? (
                <div className="task-empty">当前页没有待办，可打开任务查看进展。</div>
              ) : todos.map(({ task, todo }) => (
                <article className="my-workbench-todo" key={`${task.task_id}:${todo.kind}`}>
                  <div>
                    <a href={`#/tasks/${encodeURIComponent(task.task_id)}`}><strong>{task.task_no}</strong> · {task.name}</a>
                    <span>{todo.label}{todo.count && todo.count > 1 ? ` · ${todo.count} 个工位/事项` : ''}</span>
                    {todo.due_date && <small>截止：{todo.due_date}</small>}
                  </div>
                  {todoLink(task, todo)}
                </article>
              ))}
            </div>

            <div className="my-workbench-task-list">
              <div className="my-workbench-section-title">
                <h2>任务</h2><span className="muted">{result.total} 项</span>
              </div>
              {result.items.map((task) => (
                <article className="my-workbench-task" key={task.task_id}>
                  <div className="my-workbench-task-main">
                    <div className="my-workbench-task-title">
                      <a href={`#/tasks/${encodeURIComponent(task.task_id)}`}>
                        <strong>{task.task_no}</strong><span>{task.name}</span>
                      </a>
                      <span className={`task-status task-status-${task.status}`}>{STATUS_LABEL[task.status] ?? task.status}</span>
                      <span className="task-status">{roleLabel(task)}</span>
                    </div>
                    <div className="muted">
                      {lineNames.get(task.line_id) ?? task.line_id} · {task.period_start || '未设开始日期'} ~ {task.period_end || '未设结束日期'}
                    </div>
                    <div className="my-workbench-progress">
                      可访问工位 {task.station_count} · 已有分解 {task.decomposed_station_count}
                      {task.pending_case_count > 0 && ` · 待审改善项 ${task.pending_case_count}`}
                    </div>
                  </div>
                  <div className="my-workbench-task-actions">
                    {task.todo_items.length > 0
                      ? task.todo_items.slice(0, 2).map((todo) => todoLink(task, todo))
                      : <a className="btn ghost sm" href={`#/tasks/${encodeURIComponent(task.task_id)}`}>查看任务</a>}
                  </div>
                </article>
              ))}
            </div>

            <footer className="my-workbench-pagination">
              <span className="muted">第 {page} / {totalPages} 页</span>
              <div>
                <button className="btn ghost sm" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>上一页</button>
                <button className="btn ghost sm" disabled={page >= totalPages} onClick={() => setPage((current) => current + 1)}>下一页</button>
              </div>
            </footer>
          </>
        )}
      </section>

      <dialog className="task-create-dialog" ref={createDialogRef}
        aria-labelledby="task-create-title" onClose={() => setCreateOpen(false)}
        onClick={(event) => { if (event.target === event.currentTarget) setCreateOpen(false); }}>
        <form className="task-create-form" onSubmit={(event) => void createTask(event)}>
          <header className="task-create-head">
            <div>
              <h2 id="task-create-title">新建改善任务</h2>
              <p>先选择活动产线；工位可现在纳入，也可创建后再添加。任务默认保存为草稿。</p>
            </div>
            <button className="btn ghost sm" type="button" aria-label="关闭" onClick={() => setCreateOpen(false)}>关闭</button>
          </header>
          <div className="task-form-grid">
            <label className="task-field">
              <span>任务名称 <b aria-hidden="true">*</b></span>
              <input autoFocus value={taskName} maxLength={64} placeholder="例如：2026年8月 SHFA9 线改善"
                onChange={(event) => setTaskName(event.target.value)} />
            </label>
            <label className="task-field">
              <span>活动产线 <b aria-hidden="true">*</b></span>
              <SelectMenu ariaLabel="活动产线" value={lineId} onChange={setLineId}
                options={lineOptions} disabled={lineOptions.length === 0} />
            </label>
            <label className="task-field">
              <span>开始日期</span>
              <input type="date" value={periodStart} onChange={(event) => setPeriodStart(event.target.value)} />
            </label>
            <label className="task-field">
              <span>结束日期</span>
              <input type="date" value={periodEnd} onChange={(event) => setPeriodEnd(event.target.value)} />
            </label>
          </div>
          <div className="task-station-picker">
            <div className="task-picker-head">
              <strong>纳入工位</strong>
              <span className="muted">已选 {stationIds.size} / {lineStations.length} · 可稍后在任务详情维护</span>
            </div>
            {lineStations.length === 0 ? (
              <div className="task-empty">该产线暂无可见工位，需先在产线总览创建工位。</div>
            ) : (
              <div className="task-station-grid">
                {lineStations.map((station) => (
                  <label key={station.station_id} className="task-check-row">
                    <input type="checkbox" checked={stationIds.has(station.station_id)}
                      onChange={() => toggleStation(station.station_id)} />
                    <span className="mono">{station.station_id}</span>
                    <span>{station.name}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
          {createError && <div className="task-error" role="alert">{createError}</div>}
          <div className="task-form-foot">
            <span className="muted">未勾选工位时创建空任务，不会自动纳入整条产线。</span>
            <div className="task-create-actions">
              <button className="btn" type="button" onClick={() => setCreateOpen(false)}>取消</button>
              <button className="btn primary" type="submit"
                disabled={createBusy || !taskName.trim() || !lineId}>
                {createBusy ? '创建中…' : '创建草稿任务'}
              </button>
            </div>
          </div>
        </form>
      </dialog>
    </section>
  );
}
