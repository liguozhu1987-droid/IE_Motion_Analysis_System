import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError, STATION_OPERATION_MODE_LABELS, type Improvement, type LineAnalysis, type LineBalancePlanBundle, type Station, type StationOperationMode, type TaskDetail, type TaskMember, type TaskMemberCandidate, type TaskStationCandidate, type TaskStationLink } from '../api';
import { useAuth } from '../auth';
import BatchExportDialog from '../components/BatchExportDialog';
import CreateStationWizard from '../components/CreateStationWizard';
import VaAnalysisExportDialog from '../components/VaAnalysisExportDialog';
import TaskLineBalancePanel from '../components/TaskLineBalancePanel';
import LineBalancePlanCharts from '../components/LineBalancePlanCharts';
import SelectMenu from '../components/SelectMenu';
import { setCurrentTaskId } from '../taskContext';

interface Props {
  taskId: string;
  stations: Station[];
  company: string;
  region: string | null;
}

const STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  active: '进行中',
  closed: '已完成',
  archived: '已归档',
  legacy: '历史归集',
};

interface Progress {
  count: number | null;
  error: string | null;
}

export default function TaskDetailPage({ taskId, stations, company, region }: Props) {
  const { can } = useAuth();
  const canWrite = can('element:write');
  const canReadImprovements = can('suggestion:generate');
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [lineAnalysis, setLineAnalysis] = useState<LineAnalysis | null>(null);
  const [lineAnalysisLoading, setLineAnalysisLoading] = useState(false);
  const [lineAnalysisError, setLineAnalysisError] = useState<string | null>(null);
  const [publishedPlan, setPublishedPlan] = useState<LineBalancePlanBundle | null>(null);
  const [planningLoading, setPlanningLoading] = useState(false);
  const [planningError, setPlanningError] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [trackedImprovements, setTrackedImprovements] = useState<Improvement[]>([]);
  const [improvementsLoading, setImprovementsLoading] = useState(false);
  const [improvementsError, setImprovementsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [addSelected, setAddSelected] = useState('');
  const [actionStation, setActionStation] = useState('');
  const [withdrawReason, setWithdrawReason] = useState('');
  const [showExport, setShowExport] = useState(false);
  const [showVaAnalysisExport, setShowVaAnalysisExport] = useState(false);
  const [showLcaAnalysisExport, setShowLcaAnalysisExport] = useState(false);
  const [showBolCurrentExport, setShowBolCurrentExport] = useState(false);
  const [showStandardCycleExport, setShowStandardCycleExport] = useState(false);
  const [showCreateStation, setShowCreateStation] = useState(false);
  const [taskMembers, setTaskMembers] = useState<TaskMember[]>([]);
  const [memberCandidates, setMemberCandidates] = useState<TaskMemberCandidate[]>([]);
  const [memberUserId, setMemberUserId] = useState('');
  const [memberRole, setMemberRole] = useState<'viewer' | 'operator'>('viewer');
  const [newOwnerId, setNewOwnerId] = useState('');
  const [stationCandidates, setStationCandidates] = useState<TaskStationCandidate[]>([]);
  const [stationCandidatesLoading, setStationCandidatesLoading] = useState(false);
  const [stationCandidatesError, setStationCandidatesError] = useState<string | null>(null);
  const [pendingOperationModes, setPendingOperationModes] = useState<Record<string, StationOperationMode>>({});
  const [operationModeErrors, setOperationModeErrors] = useState<Record<string, string>>({});

  const loadDetail = useCallback(async () => {
    setError(null);
    try {
      const next = await api.taskDetail(taskId);
      setDetail(next);
      setPendingOperationModes({});
      setOperationModeErrors({});
      setCurrentTaskId(taskId);
      return next;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
      setDetail(null);
      return null;
    }
  }, [taskId]);

  useEffect(() => { void loadDetail(); }, [loadDetail]);
  useEffect(() => {
    if (!detail?.can_manage_task) {
      setStationCandidates([]);
      setStationCandidatesError(null);
      setStationCandidatesLoading(false);
      return;
    }
    let alive = true;
    setStationCandidates([]);
    setStationCandidatesLoading(true);
    setStationCandidatesError(null);
    api.taskStationCandidates(detail.line_id, taskId)
      .then((rows) => { if (alive) setStationCandidates(rows); })
      .catch((err: unknown) => {
        if (alive) setStationCandidatesError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err));
      })
      .finally(() => { if (alive) setStationCandidatesLoading(false); });
    return () => { alive = false; };
  }, [detail?.line_id, detail?.can_manage_task, taskId]);
  useEffect(() => {
    let alive = true;
    const loadMembers = async () => {
      try {
        const result = await api.taskMembers(taskId);
        if (alive) setTaskMembers(result.items);
      } catch (err) {
        if (alive) setError(`任务成员加载失败：${err instanceof ApiError ? err.message : (err as Error).message}`);
      }
      if (!detail?.can_manage_task || !canWrite) {
        if (alive) setMemberCandidates([]);
        return;
      }
      try {
        const result = await api.taskMemberCandidates(taskId);
        if (alive) setMemberCandidates(result.items);
      } catch (err) {
        if (alive) setError(`可邀请用户加载失败：${err instanceof ApiError ? err.message : (err as Error).message}`);
      }
    };
    void loadMembers();
    return () => { alive = false; };
  }, [taskId, detail?.can_manage_task, canWrite]);
  useEffect(() => {
    if (!detail) {
      setLineAnalysis(null);
      setLineAnalysisLoading(false);
      setLineAnalysisError(null);
      return;
    }
    let alive = true;
    setLineAnalysisLoading(true);
    setLineAnalysisError(null);
    api.lineAnalysis(detail.line_id, taskId)
      .then((result) => { if (alive) setLineAnalysis(result); })
      .catch((err: Error) => {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 404) {
          setLineAnalysis(null);
          return;
        }
        setLineAnalysisError(err.message);
      })
      .finally(() => { if (alive) setLineAnalysisLoading(false); });
    return () => { alive = false; };
  }, [detail, taskId]);

  useEffect(() => {
    if (!detail) {
      setPublishedPlan(null);
      setPlanningError(null);
      return;
    }
    let alive = true;
    setPlanningLoading(true);
    setPlanningError(null);
    api.lineBalancePlans(taskId)
      .then(async (result) => {
        const latestPublished = result.items
          .filter((plan) => plan.status === 'published')
          .sort((a, b) => String(b.published_at ?? '').localeCompare(String(a.published_at ?? '')))[0];
        if (!latestPublished) {
          if (alive) {
            setPublishedPlan(null);
          }
          return;
        }
        const plan = await api.lineBalancePlan(taskId, latestPublished.plan_id);
        if (alive) {
          setPublishedPlan(plan);
        }
      })
      .catch((cause: unknown) => {
        if (alive) {
          setPublishedPlan(null);
          setPlanningError(cause instanceof ApiError ? cause.message : cause instanceof Error ? cause.message : String(cause));
        }
      })
      .finally(() => { if (alive) setPlanningLoading(false); });
    return () => { alive = false; };
  }, [detail, taskId]);

  useEffect(() => {
    if (!detail) {
      setTrackedImprovements([]);
      setImprovementsError(null);
      return;
    }
    if (!canReadImprovements) {
      setTrackedImprovements([]);
      setImprovementsError(null);
      return;
    }

    let alive = true;
    setImprovementsLoading(true);
    setImprovementsError(null);
    api.improvements()
      .then((result) => {
        if (alive) setTrackedImprovements(result.improvements);
      })
      .catch((err) => {
        if (!alive) return;
        setTrackedImprovements([]);
        setImprovementsError(err instanceof ApiError ? err.message : (err as Error).message);
      })
      .finally(() => {
        if (alive) setImprovementsLoading(false);
      });
    return () => { alive = false; };
  }, [detail, taskId, canReadImprovements]);

  useEffect(() => {
    if (!detail) { setProgress({}); return; }
    let alive = true;
    const activeLinks = detail.stations.filter((link) => link.membership_status === 'active');
    Promise.all(activeLinks.map(async (link) => {
      try {
        const result = await api.elements(link.station_id, undefined, taskId);
        return [link.station_id, { count: result.elements.length, error: null }] as const;
      } catch (err) {
        return [link.station_id, {
          count: null,
          error: err instanceof ApiError ? err.message : (err as Error).message,
        }] as const;
      }
    })).then((rows) => {
      if (alive) setProgress(Object.fromEntries(rows));
    });
    return () => { alive = false; };
  }, [detail, taskId]);

  const linkedIds = useMemo(() => new Set(detail?.stations.map((link) => link.station_id) ?? []), [detail]);
  const availableStations = useMemo(() => stationCandidates
    .filter((station) => station.line_id === detail?.line_id && !linkedIds.has(station.station_id))
    .sort((a, b) => a.station_code.localeCompare(b.station_code)), [detail?.line_id, linkedIds, stationCandidates]);
  const stationOptions = availableStations.map((station) => ({
    value: station.station_id,
    label: `${station.station_code} · ${station.name}`,
  }));
  const stationMap = useMemo(() => new Map(
    [...stations, ...stationCandidates].map((station) => [station.station_id, station]),
  ), [stationCandidates, stations]);
  const orderedImprovements = useMemo(() => [...trackedImprovements].sort((a, b) =>
    a.station_id.localeCompare(b.station_id) || a.imp_id.localeCompare(b.imp_id)), [trackedImprovements]);
  const actualSavingTotal = trackedImprovements.reduce((total, item) =>
    total + (item.actual_save_s === null || item.actual_save_s === undefined ? 0 : Number(item.actual_save_s)), 0);
  const actualSavingCount = trackedImprovements.filter((item) =>
    item.actual_save_s !== null && item.actual_save_s !== undefined).length;

  const runTaskAction = async (action: 'start' | 'complete' | 'archive') => {
    if (!detail || busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (action === 'start') await api.startTask(taskId);
      else if (action === 'complete') await api.completeTask(taskId);
      else await api.archiveTask(taskId);
      await loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const deleteTask = async () => {
    if (!detail || busy || !window.confirm(
      `确定删除任务「${detail.task_no} · ${detail.name}」？\n只有没有分解、AI、改善或导出数据的任务可以删除，此操作不可恢复。`,
    )) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteTask(taskId);
      window.location.hash = '#/tasks';
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
      setBusy(false);
    }
  };

  const addStation = async () => {
    if (!addSelected || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.addTaskStations(taskId, [addSelected]);
      setAddSelected('');
      setMessage('工位已加入任务。');
      await loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removeStation = async (stationId: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.removeTaskStation(taskId, stationId);
      setMessage(`工位 ${stationId} 已从草稿任务移除。`);
      await loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const withdrawStation = async () => {
    if (!actionStation || !withdrawReason.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.withdrawTaskStation(taskId, actionStation, withdrawReason.trim());
      setActionStation('');
      setWithdrawReason('');
      setMessage(`工位 ${actionStation} 已退出任务，历史数据保留。`);
      await loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const addTaskMember = async () => {
    if (!memberUserId || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.addTaskMember(taskId, memberUserId, memberRole);
      setMemberUserId('');
      setMessage('任务成员已添加。');
      const result = await api.taskMembers(taskId);
      setTaskMembers(result.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const updateTaskMemberRole = async (target: TaskMember, role: 'viewer' | 'operator') => {
    if (busy || target.member_role === role) return;
    setBusy(true);
    setError(null);
    try {
      await api.updateTaskMemberRole(taskId, target.user_id, role);
      setTaskMembers((current) => current.map((member) => member.user_id === target.user_id
        ? { ...member, member_role: role }
        : member));
      setMessage(`${target.display_name} 的任务角色已更新。`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removeTaskMember = async (target: TaskMember) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.removeTaskMember(taskId, target.user_id);
      setTaskMembers((current) => current.filter((member) => member.user_id !== target.user_id));
      setMessage(`${target.display_name} 已从任务移除。`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const transferOwner = async () => {
    if (!newOwnerId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.transferTaskOwner(taskId, newOwnerId);
      setDetail(updated);
      setNewOwnerId('');
      setMessage('任务负责人已转交，操作已记入审计记录。');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const selectAnalysisVersion = async (stationId: string, bolVersion: number, elementSource: 'manual' | 'ai_assisted' | 'mixed') => {
    if (busy || elementSource === 'mixed') return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await api.selectTaskAnalysisVersion(taskId, stationId, bolVersion, elementSource);
      setMessage(`工位 ${stationId} 已将 v${bolVersion} 确认为本任务分析依据。`);
      await loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const updateStationOperationMode = async (
    stationId: string,
    bolVersion: number,
    operationMode: StationOperationMode,
  ) => {
    if (busy) return;
    setBusy(true);
    setOperationModeErrors((current) => ({ ...current, [stationId]: '' }));
    setError(null);
    setMessage(null);
    try {
      const result = await api.updateTaskStationOperationMode(taskId, stationId, bolVersion, operationMode);
      setMessage(`工位 ${stationId} 已设为${STATION_OPERATION_MODE_LABELS[operationMode]}；CT=${result.ct}s。`);
      await loadDetail();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : (err as Error).message;
      setOperationModeErrors((current) => ({ ...current, [stationId]: message }));
    } finally {
      setBusy(false);
    }
  };

  if (!detail) {
    return (
      <section className="task-page">
        <div className="task-page-head"><div><div className="eyebrow">Improvement Task</div><h1>任务详情</h1></div></div>
        {error ? <div className="task-error" role="alert">{error}</div> : <div className="task-empty">正在读取任务…</div>}
        <a className="btn ghost sm" href="#/tasks">返回任务列表</a>
      </section>
    );
  }

  const canManageTask = canWrite && detail.can_manage_task === true;
  const canOperateTask = canWrite && detail.can_operate_task === true;
  const canDeleteTask = canWrite && !detail.is_legacy
    && (detail.is_creator === true || detail.can_transfer_owner === true);
  const canEditMembers = canManageTask && ['draft', 'active'].includes(detail.status) && !detail.is_legacy;
  const lineName = lineAnalysis?.line_name ?? detail.line_id;

  return (
    <section className="task-page">
      <div className="task-page-head">
        <div>
          <div className="eyebrow">Improvement Task · {detail.task_no}</div>
          <h1>{detail.name}</h1>
          <p>{lineName} ({detail.line_id}) · {detail.period_start || '未设开始日期'} ~ {detail.period_end || '未设结束日期'}</p>
        </div>
        <div className="task-head-actions">
          <a className="btn ghost sm" href="#/tasks">返回任务列表</a>
          {can('compare:read') && detail.stations.some((station) => station.membership_status === 'active') && (
            <a className="btn primary sm" href={`#/task-compare/${encodeURIComponent(taskId)}`}>产线改善对比</a>
          )}
          <button className="btn sm" onClick={() => setShowExport(true)}>系统多表分析导出</button>
          <button className="btn sm" onClick={() => setShowStandardCycleExport(true)}>标准循环导出</button>
          {canReadImprovements && (
            <button className="btn sm" onClick={() => setShowVaAnalysisExport(true)}>VA/NVA分析导出</button>
          )}
          {canReadImprovements && (
            <button className="btn sm" onClick={() => setShowLcaAnalysisExport(true)}>动作分析表（LCA）</button>
          )}
          {canReadImprovements && (
            <button className="btn sm" onClick={() => setShowBolCurrentExport(true)}>BOL汇总表</button>
          )}
          {canManageTask && detail.status === 'draft' && (
            <button className="btn primary sm" disabled={busy} onClick={() => void runTaskAction('start')}>开始任务</button>
          )}
          {canManageTask && detail.status === 'active' && (
            <button className="btn sm" disabled={busy} onClick={() => void runTaskAction('complete')}>完成任务</button>
          )}
          {canManageTask && detail.status === 'closed' && (
            <button className="btn sm" disabled={busy} onClick={() => void runTaskAction('archive')}>归档任务</button>
          )}
          {canDeleteTask && (
            <button className="btn danger sm" disabled={busy} onClick={() => void deleteTask()}>删除任务</button>
          )}
        </div>
      </div>

      {error && <div className="task-error" role="alert">{error}</div>}
      {message && <div className="task-message" role="status">{message}</div>}

      <div className="task-summary-grid">
        <div className="task-summary"><span>状态</span><strong>{STATUS_LABEL[detail.status] ?? detail.status}</strong></div>
        <div className="task-summary"><span>活动工位</span><strong>{detail.stations.filter((link) => link.membership_status === 'active').length}</strong></div>
        <div className="task-summary"><span>轮次</span><strong>{detail.round_type} · {detail.round_no}</strong></div>
        <div className="task-summary"><span>基线任务</span><strong>{detail.baseline_task_id ?? '—'}</strong></div>
      </div>

      {detail.is_legacy && (
        <div className="task-context-banner" role="note">历史归集任务为只读，用于查询既有履历，不允许继续写入。</div>
      )}

      {(detail.can_manage_task || taskMembers.length > 0) && (
        <section className="task-card">
          <div className="task-list-head">
            <div><h2>任务成员</h2></div>
          </div>
          {canEditMembers && (
            <div className="task-member-toolbar">
              <SelectMenu ariaLabel="选择任务成员" value={memberUserId} onChange={setMemberUserId}
                options={[{ value: '', label: '选择同租户用户' }, ...memberCandidates
                  .filter((candidate) => !taskMembers.some((member) => member.user_id === candidate.user_id))
                  .map((candidate) => ({ value: candidate.user_id, label: `${candidate.display_name} (${candidate.username})` }))]}
                disabled={busy} />
              <SelectMenu ariaLabel="新成员角色" value={memberRole}
                options={[{ value: 'viewer', label: '查看者' }, { value: 'operator', label: '参与者' }]}
                onChange={(value) => setMemberRole(value as 'viewer' | 'operator')}
                disabled={busy} triggerStyle={{ minWidth: 150 }} />
              <button className="btn sm" onClick={() => void addTaskMember()} disabled={!memberUserId || busy}>添加成员</button>
            </div>
          )}
          {taskMembers.length === 0 ? (
            <div className="task-empty">暂无其他任务成员。</div>
          ) : (
            <div className="task-member-list">
              {taskMembers.map((member) => (
                <div className="task-member-row" key={member.user_id}>
                  <div><strong>{member.display_name}</strong><span className="muted">{member.username}</span></div>
                  {canEditMembers ? (
                    <SelectMenu ariaLabel={`${member.display_name}的任务角色`} value={member.member_role}
                      options={[{ value: 'viewer', label: '查看者' }, { value: 'operator', label: '参与者' }]}
                      disabled={busy}
                      onChange={(value) => void updateTaskMemberRole(member, value as 'viewer' | 'operator')}
                      triggerStyle={{ width: '100%' }} />
                  ) : <span className="task-status">{member.member_role === 'operator' ? '参与者' : '查看者'}</span>}
                  {canEditMembers && <button className="btn ghost sm" disabled={busy} onClick={() => void removeTaskMember(member)}>移除</button>}
                </div>
              ))}
            </div>
          )}
          {detail.can_transfer_owner && canWrite && !detail.is_legacy && (
            <div className="task-transfer-owner">
              <label className="task-field">
                <span>管理员转交负责人</span>
                <SelectMenu ariaLabel="新任务负责人" value={newOwnerId} onChange={setNewOwnerId}
                  options={[{ value: '', label: '选择同租户用户' }, ...memberCandidates
                    .filter((candidate) => candidate.user_id !== detail.owner_user_id)
                    .map((candidate) => ({ value: candidate.user_id, label: `${candidate.display_name} (${candidate.username})` }))]}
                  disabled={busy} />
              </label>
              <button className="btn sm" disabled={!newOwnerId || busy} onClick={() => void transferOwner()}>转交负责人</button>
              <span className="muted">原负责人仅在仍是创建者或任务成员时保留任务访问权。</span>
            </div>
          )}
        </section>
      )}

      <section className="task-card">
        <div className="task-list-head">
          <div><h2>任务工位</h2><p className="muted">本任务按工位纳入时的分解版本分析；新一轮改善请新建任务。</p></div>
          {canEditMembers && (
            <div className="task-member-add">
              <SelectMenu ariaLabel="选择要纳入的工位" value={addSelected} onChange={setAddSelected}
                options={[{ value: '', label: stationCandidatesLoading ? '加载工位…' : stationOptions.length === 0 ? '本产线暂无可纳入工位' : '选择本产线工位' }, ...stationOptions]}
                disabled={stationCandidatesLoading || !!stationCandidatesError || stationOptions.length === 0 || busy} />
              <button className="btn sm" onClick={() => void addStation()} disabled={!addSelected || busy}>纳入任务</button>
              <button className="btn ghost sm" onClick={() => setShowCreateStation(true)}>新建工位</button>
            </div>
          )}
        </div>
        {canEditMembers && !stationCandidatesLoading && !stationCandidatesError && stationOptions.length === 0 && (
          <p className="muted">仅可纳入同租户、同产线且尚未关联到本任务的工位。请检查现有工位的产线归属。</p>
        )}
        {stationCandidatesError && <div className="task-error-inline" role="alert">
          工位候选加载失败：{stationCandidatesError}。请刷新任务后重试。
        </div>}
        {detail.stations.length === 0 ? (
          <div className="task-empty">当前任务尚未纳入工位。可从现有工位中选择，或在本任务下新建工位。</div>
        ) : (
          <div className="task-station-list">
            {detail.stations.map((link: TaskStationLink) => {
              const station = stationMap.get(link.station_id);
              const itemProgress = progress[link.station_id];
              const activeMember = link.membership_status === 'active';
              const pendingMode = pendingOperationModes[link.station_id] ?? link.operation_mode ?? 'person_only';
              return (
                <article className={`task-station-card${activeMember ? '' : ' withdrawn'}`} key={link.station_id}>
                  <div className="task-station-main">
                    <div className="task-station-title">
                      <strong className="mono">{station?.station_code ?? link.station_code_snapshot ?? link.station_id}</strong>
                      <span>{station?.name ?? link.station_name_snapshot}</span>
                      {!activeMember && <span className="task-status task-status-archived">已退出</span>}
                    </div>
                    <div className="muted">纳入版本 v{link.bol_version} · {activeMember ? '活动成员' : `退出原因：${link.withdrawal_reason || '未记录'}`}</div>
                  </div>
                  <div className="task-progress">
                    {itemProgress?.error ? <span className="task-error-inline">读取失败：{itemProgress.error}</span>
                      : itemProgress?.count === null ? <span>读取中…</span>
                        : itemProgress?.count === undefined ? <span>读取中…</span>
                          : <><strong>{itemProgress.count}</strong> 条要素{itemProgress.count ? ' · 已分解' : ' · 未分解'}</>}
                    {activeMember && (
                      <div className="task-revision-list">
                        {(link.analysis_revisions ?? []).map((revision) => (
                          <span className={`task-revision${revision.bol_version === link.bol_version ? ' selected' : ''}`} key={revision.bol_version}>
                            v{revision.bol_version}
                            {' · '}
                            {revision.element_source === 'ai_assisted' ? 'AI 候选/修订' : revision.element_source === 'manual' ? '人工修订' : '混合来源'}
                            {revision.bol_version === link.bol_version
                              ? ' · 当前分析依据'
                              : revision.element_source !== 'mixed'
                                && canOperateTask && detail.status === 'draft'
                                ? <button
                                    type="button"
                                    className="task-revision-select"
                                    disabled={busy}
                                    onClick={() => void selectAnalysisVersion(link.station_id, revision.bol_version, revision.element_source)}>
                                    确认为依据
                                  </button>
                                : null}
                          </span>
                        ))}
                      </div>
                    )}
                    {activeMember && (
                      <div className="task-operation-mode">
                        <label>
                          <span>作业模式</span>
                          <select
                            aria-label={`${link.station_code_snapshot || link.station_id} 作业模式`}
                            value={pendingMode}
                            disabled={!canOperateTask || !['draft', 'active'].includes(detail.status) || busy}
                            onChange={(event) => {
                              setPendingOperationModes((current) => ({
                                ...current,
                                [link.station_id]: event.target.value as StationOperationMode,
                              }));
                              setOperationModeErrors((current) => ({ ...current, [link.station_id]: '' }));
                            }}>
                            {Object.entries(STATION_OPERATION_MODE_LABELS).map(([value, label]) => (
                              <option key={value} value={value}>{label}</option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          className="btn sm"
                          disabled={!canOperateTask || !['draft', 'active'].includes(detail.status) || busy
                            || pendingMode === (link.operation_mode ?? 'person_only')}
                          onClick={() => void updateStationOperationMode(link.station_id, link.bol_version, pendingMode)}>
                          应用
                        </button>
                        <span className="muted">
                          纯设备按设备 CT；纯人工/人机联合按人工动作与等待计 CT。
                        </span>
                        {operationModeErrors[link.station_id] && (
                          <span className="task-error-inline" role="alert">{operationModeErrors[link.station_id]}</span>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="task-station-actions">
                    {detail.status === 'active' && activeMember && (
                      <a className="btn primary sm" href={`#/workbench/${encodeURIComponent(link.station_id)}?task_id=${encodeURIComponent(taskId)}`}>进入分解工作台</a>
                    )}
                    {canEditMembers && activeMember && (
                      <>
                        <button className="btn ghost sm" disabled={busy} onClick={() => void removeStation(link.station_id)}>移除</button>
                        <button className="btn ghost sm" disabled={busy} onClick={() => {
                          setActionStation(link.station_id);
                          setWithdrawReason('');
                        }}>退出并保留履历</button>
                      </>
                    )}
                  </div>
                  {actionStation === link.station_id && (
                    <div className="task-withdraw-form">
                      <label className="task-field"><span>退出原因（必填）</span>
                        <input value={withdrawReason} maxLength={256} onChange={(event) => setWithdrawReason(event.target.value)} />
                      </label>
                      <button className="btn sm" disabled={!withdrawReason.trim() || busy} onClick={() => void withdrawStation()}>确认退出</button>
                      <button className="btn ghost sm" onClick={() => setActionStation('')}>取消</button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="task-card task-line-balance-views">
        <div className="task-list-head">
          <div>
            <h2>产线平衡视图</h2>
            <p className="muted">有已发布规划时显示人员、工位规划图；旧版实际人员/工位图暂时隐藏。</p>
          </div>
          <div className="task-head-actions">
            <a className="btn sm" href={`#/line-balance-plan/${encodeURIComponent(taskId)}`}>打开规划方案</a>
          </div>
        </div>
        {planningError ? (
          <div className="task-error-inline" role="alert">规划方案加载失败：{planningError}</div>
        ) : planningLoading && !publishedPlan ? (
          <p className="muted" role="status">正在检查已发布规划…</p>
        ) : publishedPlan ? (
          <div className="task-planning-view">
            <p className="muted">
              当前默认规划：{publishedPlan.plan.plan_name} · v{publishedPlan.plan.version_no}
              {!publishedPlan.source_is_current && ' · 注意：来源动作分解已变化，此方案基于旧快照'}
            </p>
            <LineBalancePlanCharts
              analysis={publishedPlan.analysis}
              items={publishedPlan.items}
              stations={publishedPlan.stations}
              headingLevel={3}
            />
          </div>
        ) : (
          <div className="task-empty">
            尚无已发布的产线平衡规划方案。旧版实际人员/工位线平衡图暂不显示；方案发布后将在此展示规划图。
          </div>
        )}
        <TaskLineBalancePanel
          taskId={taskId}
          lineId={detail.line_id}
          taskLinks={detail.stations}
          initialAnalysis={lineAnalysis}
          analysisLoading={lineAnalysisLoading}
          analysisError={lineAnalysisError}
          showActualCharts={false}
        />
      </section>

      <section className="task-card">
        <div className="task-list-head">
          <div>
            <h2>跨工位措施跟踪</h2>
            <p className="muted">汇总本任务下已进入执行跟踪的措施；实际节省以改善闭环回填值为准。</p>
          </div>
        </div>
        {!canReadImprovements ? (
          <div className="task-empty">当前账号没有改善任务查看权限。</div>
        ) : improvementsError ? (
          <div className="task-error" role="alert">措施跟踪加载失败：{improvementsError}</div>
        ) : improvementsLoading ? (
          <div className="task-empty">正在加载本任务的措施跟踪…</div>
        ) : orderedImprovements.length === 0 ? (
          <div className="task-empty">本任务目前还没有进入执行跟踪的改善措施。</div>
        ) : (
          <>
            <div className="task-summary-grid" style={{ marginBottom: 14 }}>
              <div className="task-summary"><span>措施数</span><strong>{orderedImprovements.length}</strong></div>
              <div className="task-summary"><span>已验证</span><strong>{orderedImprovements.filter((item) => item.status === '已验证').length}</strong></div>
              <div className="task-summary"><span>已回填实际节省</span><strong>{actualSavingCount}</strong></div>
              <div className="task-summary"><span>实际节省合计</span><strong>{actualSavingCount ? `${actualSavingTotal.toFixed(2)} 秒` : '—'}</strong></div>
            </div>
            <div className="task-table-wrap">
              <table className="task-table">
                <thead>
                  <tr><th>工位</th><th>改善措施</th><th>责任人</th><th>状态</th><th>期限</th><th>实际节省(s)</th></tr>
                </thead>
                <tbody>
                  {orderedImprovements.map((item) => (
                    <tr key={item.imp_id}>
                      <td><strong>{stationMap.get(item.station_id)?.station_code ?? item.station_id}</strong>{item.station_name ? ` · ${item.station_name}` : ''}</td>
                      <td style={{ minWidth: 240, maxWidth: 440, whiteSpace: 'normal' }}>
                        {item.actual_measure || item.measure || '—'}
                      </td>
                      <td>{item.owner || '—'}</td>
                      <td>{item.status}</td>
                      <td>{item.due ? item.due.slice(0, 10) : '—'}</td>
                      <td>{item.actual_save_s === null || item.actual_save_s === undefined ? '—' : Number(item.actual_save_s).toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <BatchExportDialog open={showExport} lineId={detail.line_id} stations={stations}
        lineAnalysis={lineAnalysis} lockedTaskId={taskId}
        onClose={() => setShowExport(false)} onDone={setMessage} />

      <VaAnalysisExportDialog variant="standard" open={showStandardCycleExport} taskId={taskId} lineId={detail.line_id}
        onClose={() => setShowStandardCycleExport(false)} onDone={setMessage} />

      <VaAnalysisExportDialog open={showVaAnalysisExport} taskId={taskId}
        onClose={() => setShowVaAnalysisExport(false)} onDone={setMessage} />

      <VaAnalysisExportDialog variant="lca" open={showLcaAnalysisExport} taskId={taskId}
        onClose={() => setShowLcaAnalysisExport(false)} onDone={setMessage} />

      <VaAnalysisExportDialog variant="bol" open={showBolCurrentExport} taskId={taskId}
        onClose={() => setShowBolCurrentExport(false)} onDone={setMessage} />

      <CreateStationWizard open={showCreateStation} stations={stations} company={company} region={region}
        defaultLineId={detail.line_id} taskId={taskId}
        onClose={() => setShowCreateStation(false)}
        onCreated={() => {
          setShowCreateStation(false);
          window.dispatchEvent(new CustomEvent('stations:changed'));
          void loadDetail();
        }} />
    </section>
  );
}
