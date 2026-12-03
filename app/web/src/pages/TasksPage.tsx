import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, type DecompositionTask, type LineSummaryRow } from '../api';
import { getRecentTaskId } from '../taskContext';

interface Props {
  lines: LineSummaryRow[];
}

const STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  active: '进行中',
  closed: '已完成',
  archived: '已归档',
  legacy: '历史归集',
};

export default function TasksPage({ lines }: Props) {
  const [tasks, setTasks] = useState<DecompositionTask[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lineNames = useMemo(() => new Map(lines.map((line) => [line.line_id, line.line_name])), [lines]);

  const loadTasks = async () => {
    setError(null);
    try {
      const result = await api.listTasks({ limit: 100 });
      setTasks(result.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
      setTasks([]);
    }
  };

  useEffect(() => { void loadTasks(); }, []);

  const recentTaskId = getRecentTaskId();

  return (
    <section className="task-page">
      <div className="task-page-head">
        <div>
          <div className="eyebrow">Improvement Tasks</div>
          <h1>改善任务</h1>
          <p>每轮改善活动独立管理产线、工位、分解版本、分析与改善履历。</p>
        </div>
        <button className="btn ghost sm" onClick={() => void loadTasks()}>刷新</button>
      </div>

      <section className="task-card">
        <div className="task-list-head">
          <h2>任务履历</h2>
          <span className="muted">{tasks?.length ?? 0} 项</span>
        </div>
        {error && <div className="task-error" role="alert">{error}</div>}
        {tasks === null ? (
          <div className="task-empty">正在读取任务…</div>
        ) : tasks.length === 0 ? (
          <div className="task-empty">暂无改善任务。创建任务后，每轮活动的数据将与其他轮次隔离。</div>
        ) : (
          <div className="task-table-wrap">
            <table className="task-table">
              <thead>
                <tr><th>任务</th><th>产线</th><th>周期</th><th>轮次</th><th>工位</th><th>状态</th><th /></tr>
              </thead>
              <tbody>
                {tasks.map((task) => (
                  <tr key={task.task_id} className={task.task_id === recentTaskId ? 'task-recent' : ''}>
                    <td>
                      <a className="task-link" href={`#/tasks/${encodeURIComponent(task.task_id)}`}>
                        <strong>{task.task_no}</strong><span>{task.name}</span>
                      </a>
                    </td>
                    <td>{lineNames.get(task.line_id) ?? task.line_id}</td>
                    <td className="mono">{task.period_start || '—'} ~ {task.period_end || '—'}</td>
                    <td>{task.round_type} · {task.round_no}</td>
                    <td>{task.station_count}</td>
                    <td><span className={`task-status task-status-${task.status}`}>{STATUS_LABEL[task.status] ?? task.status}</span></td>
                    <td><a className="btn ghost sm" href={`#/tasks/${encodeURIComponent(task.task_id)}`}>打开</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
