import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type LineLite, type LineSummaryRow, type Station } from '../api';
import { useAuth } from '../auth';
import CreateStationWizard from '../components/CreateStationWizard';
import ShareDialog from '../components/ShareDialog';

interface Props {
  /** 全量工位（App 持有，对象树与本页共用）；本页按 lineId 过滤 */
  stations: Station[];
  /** 产线概览（名称/工艺/平衡率/分解进度），来自 GET /lines/summary */
  lines?: LineSummaryRow[];
  /** 当前选中的产线（由左侧对象树/本页产线选择区驱动） */
  lineId: string;
  /** 产线切换回调（供产线选择区卡片空态/快捷入口使用） */
  onLineChange: (line: string) => void;
  /** 外壳（对象树/顶栏）请求打开新建向导的信号；每次递增触发 */
  createSignal?: number;
  /** 新建向导需要的工厂上下文 */
  company?: string;
  region?: string | null;
}

type ScopeTab = 'mine' | 'shared' | 'all';

/** 平衡率着色（与看板/上下文面板同口径：≥85 青 / 70-85 琥珀 / <70 红） */
const rateCls = (r: number) => (r >= 85 ? 't-teal' : r >= 70 ? 't-amber' : 't-red');

/**
 * 产线总览（L2）：先选产线，再看该产线工位。
 * 层级：① 产线选择区（显眼、带工位数与关键指标）→ ② 当前产线的工位卡片。
 * 本页只维护工位主数据；任务分析与改善履历从「改善任务」进入。
 */
export default function StationListPage({ stations, lines = [], lineId, onLineChange, createSignal = 0, company = '', region = null }: Props) {
  const { can, user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const highlightRef = useRef<HTMLDivElement | null>(null);
  const [lineKeyword, setLineKeyword] = useState('');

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

  /** 仅当当前产线已不存在时兜底切到第一条；同一产线在当前视角为空时保持选中（不把用户点选弹回去） */
  useEffect(() => {
    const ids = lineRecords.length > 0
      ? lineRecords.map((line) => line.line_id)
      : [...new Set(stations.map((s) => s.line_id))];
    if (ids.length === 0) return;
    if (!lineId || !ids.includes(lineId)) onLineChange([...ids].sort()[0]);
  }, [lineId, stations, lineRecords]); // eslint-disable-line react-hooks/exhaustive-deps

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

  /** 产线选择区数据：主数据（名称/工艺/产品）+ 概览指标 + 当前视角工位数 */
  const lineOptions = (() => {
    const ids = lineRecords.length > 0
      ? lineRecords.map((line) => line.line_id)
      : [...new Set(stations.map((s) => s.line_id))];
    const scopedCount = new Map<string, number>();
    for (const s of scopeStations) scopedCount.set(s.line_id, (scopedCount.get(s.line_id) ?? 0) + 1);
    const allCount = new Map<string, number>();
    for (const s of stations) allCount.set(s.line_id, (allCount.get(s.line_id) ?? 0) + 1);
    return [...new Set(ids)].sort().map((id) => {
      const meta = lineRecords.find((line) => line.line_id === id);
      const row = lines.find((line) => line.line_id === id);
      return {
        line_id: id,
        name: meta?.name ?? row?.line_name ?? id,
        process_type: meta?.process_type ?? row?.process_type ?? null,
        product_type: meta?.product_type ?? row?.product_type ?? null,
        station_count: scopedCount.get(id) ?? 0,
        all_station_count: allCount.get(id) ?? 0,
        decomposed_count: row?.decomposed_count ?? 0,
        balance_rate: row?.balance_rate ?? 0,
        va_pct: row?.va_pct ?? 0,
        imp_pending: row?.imp_pending ?? 0,
      };
    });
  })();
  const kw = lineKeyword.trim().toLowerCase();
  const visibleLineOptions = kw
    ? lineOptions.filter((o) => o.name.toLowerCase().includes(kw) || o.line_id.toLowerCase().includes(kw))
    : lineOptions;

  const selectedOption = lineOptions.find((o) => o.line_id === lineId);
  const selectedSummary = lines.find((line) => line.line_id === lineId);
  const lineStations = scopeStations.filter((s) => s.line_id === lineId);
  const lineAllStationCount = stations.filter((s) => s.line_id === lineId).length;
  const linesWithoutCurrent = lineOptions.filter((o) => o.line_id !== lineId);
  const lineIds = lineRecords.map((line) => line.line_id).sort();

  return (
    <div>
      <div className="page-head">
        <div>
          <div className="eyebrow">Level 2 · 产线 → 工位</div>
          <h1>产线总览</h1>
        </div>
        <span className="sub">先选产线，再看该产线的工位（工位主数据维护）</span>
        <div className="spacer" />
        {can('element:read') && <a className="btn sm" href="#/my-workbench">我的工作台</a>}
        {canWrite && (
          <button className="btn sm" onClick={() => setShowLineShare(true)} title="把名下某产线的工位批量共享给同事">整线共享</button>
        )}
        {canWrite && <button className="btn primary" onClick={() => setShowCreate(true)}>+ 新建工位</button>}
      </div>

      {/* ① 产线选择层：显式第一层，带工位数/平衡率/待办，选中后才看工位 */}
      <section className="card line-select" aria-labelledby="line-select-title">
        <div className="line-select-head">
          <h3 id="line-select-title">① 选择产线</h3>
          <span className="muted">{lineOptions.length} 条产线 · 点击后查看该产线的工位</span>
          <div className="spacer" />
          {lineOptions.length > 6 && (
            <input className="line-search" value={lineKeyword} onChange={(e) => setLineKeyword(e.target.value)}
              placeholder="筛选产线名称 / 编码…" aria-label="筛选产线" />
          )}
        </div>
        {lineOptions.length === 0 ? (
          <p className="muted" style={{ margin: '4px 0 0' }}>
            系统还没有产线{canWrite ? '，点击右上角「+ 新建工位」创建第一条产线与工位' : ''}。
          </p>
        ) : visibleLineOptions.length === 0 ? (
          <p className="muted" style={{ margin: '4px 0 0' }}>没有匹配「{lineKeyword}」的产线。</p>
        ) : (
          <div className="line-picker" role="group" aria-label="产线列表">
            {visibleLineOptions.map((o) => {
              const on = o.line_id === lineId;
              return (
                <button type="button" key={o.line_id} className={`line-pick${on ? ' on' : ''}`}
                  aria-pressed={on} onClick={() => onLineChange(o.line_id)}
                  title={`${o.name}（${o.line_id}）· ${o.all_station_count} 个工位`}>
                  <span className="line-pick-main">
                    <span className="line-pick-name">{o.name}</span>
                    <span className="line-pick-id mono">{o.line_id}</span>
                  </span>
                  <span className="line-pick-meta">
                    {o.process_type ?? '工艺未标注'}{o.product_type ? ` · ${o.product_type}` : ''}
                  </span>
                  <span className="line-pick-foot">
                    <span className="line-pick-count">{o.station_count} 工位</span>
                    {o.balance_rate > 0 && (
                      <span className={`tree-rate ${o.balance_rate >= 85 ? 'good' : o.balance_rate >= 70 ? 'mid' : 'bad'}`}
                        title={`线平衡率 ${o.balance_rate}%`}>{Math.round(o.balance_rate)}%</span>
                    )}
                    {o.imp_pending > 0 && <span className="tree-todo" title={`${o.imp_pending} 条待实施建议`}>待{o.imp_pending}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* 当前产线摘要：回答"我现在看的是哪条线、状态如何" */}
      <div className="line-current">
        <div className="line-current-main">
          <div className="line-current-name">{selectedOption?.name ?? (lineId || '未选择产线')}</div>
          <div className="line-current-meta">
            <span className="mono">{lineId || '—'}</span>
            {selectedOption?.process_type ? ` · ${selectedOption.process_type}` : ''}
            {selectedOption?.product_type ? ` · ${selectedOption.product_type}` : ''}
            {` · ${lineStations.length} 个工位`}
            {selectedSummary ? ` · 已分解 ${selectedSummary.decomposed_count}/${selectedSummary.station_count}` : ''}
          </div>
        </div>
        {selectedSummary && selectedSummary.balance_rate > 0 && (
          <span className={`tag ${rateCls(selectedSummary.balance_rate)}`}>平衡率 {selectedSummary.balance_rate}%</span>
        )}
        {selectedSummary && <span className="muted">VA {selectedSummary.va_pct}% · 待实施 {selectedSummary.imp_pending}</span>}
        <div className="spacer" />
        {selectedOption && can('analysis:read') && (
          <a className="btn sm" href={`#/line-analysis/${encodeURIComponent(lineId)}`}>产线分析 →</a>
        )}
        {isAdmin && lineId && lineAllStationCount === 0 && (
          <button className="btn danger sm" onClick={() => setDeleteLineTarget(lineId)}>删除产线</button>
        )}
      </div>

      {/* ② 当前产线工位：视角切换 + 工位卡片 */}
      <div className="line-stations-head">
        <div>
          <div className="eyebrow">② 当前产线工位</div>
          <div className="line-stations-title">
            {selectedOption?.name ?? (lineId || '未选择产线')}
            <span className="muted"> · {lineStations.length} 个工位</span>
          </div>
        </div>
        <div className="spacer" />
        {/* v3.42 个人工作台视角：我的 / 共享给我 / 全部（全部仅 admin 可见） */}
        <div className="row tight" role="group" aria-label="工位视角">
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
      </div>

      <div className="task-context-banner" role="note">
        本页只维护工位主数据：先在上方选产线，再管理该产线的工位。要分解或分析，请先在“我的工作台”打开改善任务，再从任务详情选择工位。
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
        lines={lineIds}
        onClose={() => { setShareTarget(null); setShowLineShare(false); }}
        onChanged={() => emitStationsChanged()}
      />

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
            {lineOptions.length === 0 ? (
              <>系统还没有任何工位。</>
            ) : lineId && !lineOptions.some((o) => o.line_id === lineId) ? (
              /* v3.3 跨公司下钻：集团驾驶舱点开的其他公司产线，明细受租户隔离 */
              <>
                <b>{lineId}</b> 在当前公司（当前账号所属租户）下没有工位数据。<br />
                若你是从「综合看板」点击进入，该产线可能属于其他公司——跨公司工位明细受租户隔离，
                集团视图只提供聚合指标（计数/均值/汇总）。<br />
                <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
                  <a className="btn primary sm" href="#/dashboard">← 返回综合看板</a>
                  {linesWithoutCurrent.length > 0 && (
                    <button className="btn sm" onClick={() => onLineChange(linesWithoutCurrent[0].line_id)}>
                      切换到本公司产线 {linesWithoutCurrent[0].line_id}
                    </button>
                  )}
                </div>
              </>
            ) : lineAllStationCount > 0 ? (
              <>
                <b>{lineId}</b> 共有 {lineAllStationCount} 个工位，但都不在当前「我的工位 / 共享给我」视角内。<br />
                可切换上方视角查看
                {isAdmin ? '，或切到「全部」。' : '（如未看到，请联系工位负责人共享）。'}
              </>
            ) : (
              <>
                {lineId} 暂无工位。
                {canWrite && '点击右上角“+ 新建工位”创建第一个工位；'}
                创建改善任务后，再将工位纳入活动。
              </>
            )}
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
