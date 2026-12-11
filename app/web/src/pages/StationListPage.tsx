import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type LineLite, type Station } from '../api';
import { useAuth } from '../auth';
import CreateStationWizard from '../components/CreateStationWizard';
import ShareDialog from '../components/ShareDialog';
import SelectMenu from '../components/SelectMenu';

interface Props {
  /** 全量工位（App 持有，对象树与本页共用）；本页按 lineId 过滤 */
  stations: Station[];
  /** 当前选中的产线（由左侧对象树驱动） */
  lineId: string;
  /** 产线切换回调（供卡片空态/快捷入口使用） */
  onLineChange: (line: string) => void;
  /** 外壳（对象树/顶栏）请求打开新建向导的信号；每次递增触发 */
  createSignal?: number;
  /** 新建向导需要的工厂上下文 */
  company?: string;
  region?: string | null;
}

type ScopeTab = 'mine' | 'shared' | 'all';

/** 产线总览：维护工位主数据；任务分析与改善履历从改善任务进入 */
export default function StationListPage({ stations, lineId, onLineChange, createSignal = 0, company = '', region = null }: Props) {
  const { can, user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const highlightRef = useRef<HTMLDivElement | null>(null);

  /* v3.42 个人工作台视角：我的 / 共享给我 / 全部（全部仅 admin 可见） */
  const isAdmin = user?.roles.includes('sys_admin') || user?.roles.includes('ie_admin') || false;
  const myId = user?.userId ?? '';
  const [scope, setScopeState] = useState<ScopeTab>('mine');
  /* user 异步到达（refresh 流程）：默认视角等身份就绪再校正；用户手动切过则不覆盖（v342 UI 实锤） */
  const scopeTouched = useRef(false);
  useEffect(() => {
    if (!user || scopeTouched.current) return;
    setScopeState(isAdmin ? 'all' : 'mine');
  }, [user, isAdmin]);
  const setScope = (s: ScopeTab) => { scopeTouched.current = true; setScopeState(s); };
  const [editTarget, setEditTarget] = useState<Station | null>(null);
  const [shareTarget, setShareTarget] = useState<Station | null>(null);
  const [showLineShare, setShowLineShare] = useState(false);
  const [lineRecords, setLineRecords] = useState<LineLite[]>([]);

  const loadLines = useCallback(async () => {
    try {
      setLineRecords(await api.lines());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    }
  }, []);

  useEffect(() => { void loadLines(); }, [loadLines]);

  const canWrite = can('station:write');

  /** v3.42 归属判定：owner=我 → 我的；owner 非我但可见（协作者/整线授权）→ 共享给我 */
  const scopeStations = stations.filter((s) => {
    if (scope === 'all') return true;
    const mine = s.owner_user_id === myId;
    return scope === 'mine' ? mine : !mine;
  });

  /** 同名工位检测（视角内）：重名才显示 @拥有人 徽标消歧 */
  const nameCount = new Map<string, number>();
  for (const s of scopeStations) nameCount.set(s.name, (nameCount.get(s.name) ?? 0) + 1);
  const [deleteTarget, setDeleteTarget] = useState<Station | null>(null);
  const [deleteLineTarget, setDeleteLineTarget] = useState<string | null>(null);
  const confirmDelete = async (s: Station) => {
    setDeleteTarget(null);
    setBusy(true); setError(null);
    try {
      const r = await api.deleteStation(s.station_id);
      setMsg(
        `已删除工位 ${s.name}（${s.station_code ?? s.station_id}）· `
        + `级联删除要素 ${r.cascaded.elements} 条、改善 ${r.cascaded.improvements} 条、`
        + `任务关联 ${r.cascaded.taskAssociations} 条`,
      );
      window.dispatchEvent(new CustomEvent('stations:changed'));
      await loadLines();

    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
      (document.activeElement as HTMLElement | null)?.blur?.();
    }
  };

  const confirmDeleteLine = async () => {
    if (!deleteLineTarget) return;
    const target = deleteLineTarget;
    setDeleteLineTarget(null);
    setBusy(true);
    setError(null);
    try {
      await api.deleteLine(target);
      setMsg(`已删除产线 ${target}`);
      window.dispatchEvent(new CustomEvent('stations:changed'));
      await loadLines();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /* 对象树/顶栏请求新建（信号驱动，避免切页瞬间事件丢失） */
  useEffect(() => {
    if (createSignal > 0) setShowCreate(true);
  }, [createSignal]);

  /** 产线下拉切换时若当前线不在视角内，自动落到第一条可用线（避免假空态） */
  useEffect(() => {
    const scopeLines = scope === 'all'
      ? lineRecords.map((line) => line.line_id)
      : [...new Set(stations.filter((s) => {
      const mine = s.owner_user_id === myId;
      return scope === 'mine' ? mine : !mine;
      }).map((s) => s.line_id))].sort();
    const lineOk = scopeLines.includes(lineId);
    if (!lineOk && scopeLines.length > 0) onLineChange(scopeLines[0]);
  }, [scope, lineId, stations, lineRecords]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 建号/导入成功后广播，外壳与对象树据此刷新工位集合 */
  const emitStationsChanged = () => window.dispatchEvent(new CustomEvent('stations:changed'));

  /** 向导创建/编辑成功：切到目标产线、刷新、定位并高亮新工位 */
  const onWizardDone = async (saved: Station, targetLine: string, wasEdit: boolean) => {
    setShowCreate(false);
    setEditTarget(null);
    setError(null);
    setMsg(wasEdit ? `已保存修改：${saved.name}（${saved.station_code ?? saved.station_id}）` : `已创建 ${saved.name}（${saved.station_code ?? saved.station_id}）· 产线 ${targetLine}`);
    setHighlightId(saved.station_id);
    if (targetLine !== lineId) onLineChange(targetLine);
    emitStationsChanged();
    await loadLines();
    setTimeout(() => highlightRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120);
  };

  const lineStations = scopeStations.filter((s) => s.line_id === lineId);
  const lines = lineRecords.map((line) => line.line_id).sort();
  return (
    <div>
      <div className="page-head">
        <h1>工位主数据</h1>
        <span className="sub">
          {lineId ?? '未选择产线'} · {lineStations.length} 个工位 · 工位独立维护；分析与改善履历按任务隔离
        </span>
        <div className="spacer" />
        {lines.length > 1 && (
          <SelectMenu ariaLabel="切换产线" value={lineId}
            triggerStyle={{ width: 160 }}
            onChange={(v) => onLineChange(v)}
            options={lines.map((line) => ({
              value: line,
              label: `${line}（${stations.filter((s) => s.line_id === line).length}工位）`,
            }))} />
        )}
        {can('element:read') && <a className="btn sm" href="#/my-workbench">我的工作台</a>}
        {canWrite && (
          <button className="btn sm" onClick={() => setShowLineShare(true)} title="把名下某产线的工位批量共享给同事">整线共享</button>
        )}
        {canWrite && <button className="btn primary" onClick={() => setShowCreate(true)}>+ 新建工位</button>}
        {isAdmin && lineId && lineStations.length === 0 && (
          <button className="btn danger sm" onClick={() => setDeleteLineTarget(lineId)}>删除产线</button>
        )}
      </div>

      {/* v3.42 个人工作台视角：我的 / 共享给我 / 全部（全部仅 admin 可见） */}
      <div className="row tight" style={{ marginBottom: 12 }}>
        <button className={`btn sm${scope === 'mine' ? ' primary' : ''}`} onClick={() => setScope('mine')}>
          我的工位（{stations.filter((s) => s.owner_user_id === myId).length}）
        </button>
        <button className={`btn sm${scope === 'shared' ? ' primary' : ''}`} onClick={() => setScope('shared')}>
          共享给我（{stations.filter((s) => s.owner_user_id && s.owner_user_id !== myId).length}）
        </button>
        {isAdmin && (
          <button className={`btn sm${scope === 'all' ? ' primary' : ''}`} onClick={() => setScope('all')}>
            全部（{stations.length}）
          </button>
        )}
      </div>

      <div className="task-context-banner" role="note">
        本页只维护工位主数据。要分解或分析，请先在“我的工作台”打开改善任务，再从任务详情选择工位。
        <a href="#/my-workbench">打开我的工作台</a>
      </div>

      {error && <div className="error-banner">{error}</div>}
      {msg && <div className="success-banner">{msg}</div>}
      {busy && <div className="muted" style={{ marginBottom: 8 }}>处理中…</div>}

      {/* v3.42 删除确认：级联影响清单 + 二次确认（破坏性最强操作） */}
      {deleteTarget && (
        <div className="modal-mask" onClick={() => setDeleteTarget(null)}>
          <div className="modal" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>确认删除工位？</h3>
            <p>
              即将删除 <b>{deleteTarget.name}</b>（{deleteTarget.station_code ?? deleteTarget.station_id}）。
              该操作不可恢复，将一并删除：
            </p>
            <ul style={{ margin: '8px 0 16px', paddingLeft: 20 }}>
              <li>全部版本的动作要素</li>
              <li>改善任务与 AI 建议 / 浪费识别记录</li>
              <li>任务关联、作业段、分析集和产线平衡规划明细</li>
              <li>协作者共享授权</li>
            </ul>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setDeleteTarget(null)}>取消</button>
              <button className="btn danger" onClick={() => void confirmDelete(deleteTarget)}>确认删除</button>
            </div>
          </div>
        </div>
      )}

      {deleteLineTarget && (
        <div className="modal-mask" onClick={() => setDeleteLineTarget(null)}>
          <div className="modal" style={{ maxWidth: 460 }} onClick={(event) => event.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>确认删除产线？</h3>
            <p>
              即将删除产线 <b>{deleteLineTarget}</b>。该操作不可恢复，仅允许在产线下没有工位时执行。
            </p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setDeleteLineTarget(null)}>取消</button>
              <button className="btn danger" onClick={() => void confirmDeleteLine()}>确认删除</button>
            </div>
          </div>
        </div>
      )}

      {/* v3.42 共享弹窗（工位级 / 整线级） */}
      <ShareDialog
        open={shareTarget !== null || showLineShare}
        station={shareTarget}
        lines={lines}
        onClose={() => { setShareTarget(null); setShowLineShare(false); }}
        onChanged={() => emitStationsChanged()}
      />


      <div className="metrics" style={{ marginBottom: 14 }}>
        <div className="metric"><div className="v blue">{lineStations.length}</div><div className="l">工位总数</div></div>
      </div>

      <div className="grid cards">
        {lineStations.map((station) => {
          return (
            <div
              className={`card${highlightId === station.station_id ? ' card-hi' : ''}`}
              key={station.station_id}
              ref={highlightId === station.station_id ? highlightRef : undefined}
            >
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h3 style={{ margin: 0 }}>
                  {station.name}
                  {/* v3.42 同名徽标/共享来源消歧 */}
                  {station.owner_user_id && station.owner_user_id !== myId && (
                    <span className="tag t-gray" style={{ marginLeft: 8, fontWeight: 400 }} title="共享给我的工位">
                      @{station.owner_name ?? station.owner_user_id}
                    </span>
                  )}
                  {nameCount.get(station.name)! > 1 && station.owner_name && (
                    <span className="tag t-gray" style={{ marginLeft: 6, fontWeight: 400 }}>@{station.owner_name}</span>
                  )}
                </h3>
                <span className="tag t-gray">工位主数据</span>
              </div>
              <div className="muted mono" style={{ marginBottom: 8 }}>{station.station_code ?? station.station_id}</div>
              <div className="row" style={{ gap: 18, marginBottom: 10 }}>
                <div>
                  <div className="muted">标称节拍 TT</div>
                  <div style={{ fontWeight: 700 }}>{station.tt ?? '—'}{station.tt != null ? 's' : ''}</div>
                </div>
              </div>
              <div className="muted">
                任务内的分解版本与指标请在任务详情查看 · 更新 {station.updated_at ? station.updated_at.slice(0, 16).replace('T', ' ') : '—'}
              </div>
              <div className="row" style={{ marginTop: 12, flexWrap: 'wrap' }}>
                {/* v3.42 共享（仅 owner/admin）；编辑/删除（owner/admin，station:write 已由 canWrite 把门） */}
                {canWrite && (station.owner_user_id === myId || isAdmin) && (
                  <button className="btn ghost sm" onClick={() => setShareTarget(station)}>共享</button>
                )}
                {canWrite && (station.owner_user_id === myId || isAdmin) && (
                  <button className="btn ghost sm" onClick={() => setEditTarget(station)}>编辑</button>
                )}
                {canWrite && (station.owner_user_id === myId || isAdmin) && (
                  <button className="btn ghost sm danger" onClick={() => setDeleteTarget(station)}>删除</button>
                )}
              </div>
            </div>
          );
        })}
        {lineStations.length === 0 && (
          <div className="card empty">
            {lines.length === 0 ? (
              <>系统还没有任何工位。</>
            ) : can('group:read') && lineId && !lines.includes(lineId) ? (
              /* v3.3 跨公司下钻：集团驾驶舱点开的其他公司产线，明细受租户隔离 */
              <>
                <b>{lineId}</b> 在当前公司（当前账号所属租户）下没有工位数据。<br />
                若你是从「综合看板」点击进入，该产线可能属于其他公司——跨公司工位明细受租户隔离，
                集团视图只提供聚合指标（计数/均值/汇总）。<br />
                <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
                  <a className="btn primary sm" href="#/dashboard">← 返回综合看板</a>
                  <button className="btn sm" onClick={() => onLineChange(lines[0])}>切换到本公司产线 {lines[0]}</button>
                </div>
              </>
            ) : (
              <>{lineId} 暂无工位。</>
            )}
            {lineStations.length === 0 && lines.includes(lineId) && canWrite && '点击右上角“+ 新建工位”创建第一个工位；'}
            {lineStations.length === 0 && lines.includes(lineId) && '创建改善任务后，再将工位纳入活动。'}
          </div>
        )}
      </div>

      <CreateStationWizard
        open={showCreate || editTarget !== null}
        stations={stations}
        company={company}
        region={region}
        defaultLineId={lineId}
        editStation={editTarget}
        onClose={() => { setShowCreate(false); setEditTarget(null); }}
        onCreated={(created, targetLine) => { void onWizardDone(created, targetLine, Boolean(editTarget)); }}
      />

    </div>
  );
}
