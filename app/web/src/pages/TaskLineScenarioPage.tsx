import { useEffect, useState } from 'react';
import { api, ApiError, type TaskDetail } from '../api';
import LineScenarioComparison from '../components/LineScenarioComparison';

interface Props {
  taskId: string;
}

export default function TaskLineScenarioPage({ taskId }: Props) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setDetail(null);
    setError(null);
    api.taskDetail(taskId)
      .then((next) => { if (alive) setDetail(next); })
      .catch((cause) => {
        if (alive) setError(cause instanceof ApiError ? cause.message : (cause as Error).message);
      });
    return () => { alive = false; };
  }, [taskId]);

  if (error) {
    return (
      <section className="task-page">
        <div className="task-error" role="alert">{error}</div>
        <a className="btn ghost sm" href={`#/tasks/${encodeURIComponent(taskId)}`}>返回任务详情</a>
      </section>
    );
  }

  if (!detail) {
    return <div className="card empty" role="status">正在读取任务产线场景…</div>;
  }

  const anchorStation = detail.stations.find((station) => station.membership_status === 'active');
  if (!anchorStation) {
    return (
      <section className="task-page">
        <div className="task-error" role="alert">该任务没有可用于产线对比的活动工位。</div>
        <a className="btn ghost sm" href={`#/tasks/${encodeURIComponent(taskId)}`}>返回任务详情</a>
      </section>
    );
  }

  return (
    <LineScenarioComparison
      anchorStationId={anchorStation.station_id}
      taskId={taskId}
      onBack={() => { window.location.hash = `/tasks/${encodeURIComponent(taskId)}`; }}
      backLabel="返回任务详情"
    />
  );
}
