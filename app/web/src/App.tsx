import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AuthProvider, useAuth } from './auth';
import StationTree from './components/StationTree';
import GroupTree from './components/GroupTree';
import Breadcrumb from './components/Breadcrumb';
import StationTabs from './components/StationTabs';
import ContextPanel from './components/ContextPanel';
import OnboardingStrip from './components/OnboardingStrip';
import UserMenu from './components/UserMenu';
import ErrorBoundary from './components/ErrorBoundary';
import { api, type AiSuggestElementSource, type AiWasteElementSource, type DashboardFilters, type DashboardSummary, type DecompositionTask, type LinesSummary, type Station } from './api';
import { getRecentTaskId, setRouteTaskId } from './taskContext';
import { buildTaskStationNavigationScope, filterStationsForTask, getTaskStationNavigationScopeKey, type TaskStationNavigationScope } from './task-station-navigation';

// 按路由拆包（报告 W3）：页面组件走 React.lazy 动态导入，避免单 chunk 过大拖累驾驶舱首屏 LCP。
// 常驻 shell 组件（树/面包屑/页签/上下文面板）保持静态导入，路由切换时才按需加载对应页面 chunk。
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const StationListPage = lazy(() => import('./pages/StationListPage'));
const ImprovementsPage = lazy(() => import('./pages/ImprovementsPage'));
const MasterDataPage = lazy(() => import('./pages/MasterDataPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const StandardConfigPage = lazy(() => import('./pages/StandardConfigPage'));
const WorkbenchPage = lazy(() => import('./pages/WorkbenchPage'));
const AnalysisPage = lazy(() => import('./pages/AnalysisPage'));
const LineAnalysisPage = lazy(() => import('./pages/LineAnalysisPage'));
const ComparePage = lazy(() => import('./pages/ComparePage'));
const DiffPage = lazy(() => import('./pages/DiffPage'));
const UserManagementPage = lazy(() => import('./pages/UserManagementPage'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const OidcCallbackPage = lazy(() => import('./pages/OidcCallbackPage'));
const VideoLibraryPage = lazy(() => import('./pages/VideoLibraryPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'));
const ChangePasswordPage = lazy(() => import('./pages/ChangePasswordPage'));
const AiConfigPage = lazy(() => import('./pages/AiConfigPage'));
const AiSuggestionsPage = lazy(() => import('./pages/AiSuggestionsPage'));
const AiSegmentPage = lazy(() => import('./pages/AiSegmentPage'));
const AiWastePage = lazy(() => import('./pages/AiWastePage'));
const CasesPage = lazy(() => import('./pages/CasesPage'));
const AiUsagePage = lazy(() => import('./pages/AiUsagePage'));
const HelpPage = lazy(() => import('./pages/HelpPage'));
const FeedbackPage = lazy(() => import('./pages/FeedbackPage'));
const TasksPage = lazy(() => import('./pages/TasksPage'));
const TaskDetailPage = lazy(() => import('./pages/TaskDetailPage'));
const LineBalancePlanPage = lazy(() => import('./pages/LineBalancePlanPage'));
const TaskLineScenarioPage = lazy(() => import('./pages/TaskLineScenarioPage'));
const MyWorkbenchPage = lazy(() => import('./pages/MyWorkbenchPage'));
const EMPTY_STATION_IDS: ReadonlySet<string> = new Set();

/** 路由 chunk 加载中的占位（替代整页白屏） */
function PageFallback() {
  return <div className="boot">加载中…</div>;
}

type Route =
  | { page: 'dashboard' | 'stations' | 'improvements' | 'settings' | 'standard' | 'master' | 'ai-config' | 'ai-usage' | 'videos' | 'tasks' | 'my-workbench' | 'feedback' }
  | { page: 'task-detail' | 'task-compare'; id: string }
  | { page: 'line-balance-plan'; id: string; planId?: string }
  | { page: 'workbench' | 'compare' | 'ai-suggestions' | 'ai-segment' | 'cases'; id: string; taskId?: string; source?: AiSuggestElementSource }
  | { page: 'analysis'; id: string; taskId?: string; source?: 'manual' | 'ai_assisted' }
  | { page: 'line-analysis'; lineId: string; taskId?: string; source?: 'manual' | 'ai_assisted' }
  | { page: 'ai-waste'; id: string; taskId?: string; source?: AiWasteElementSource }
  | { page: 'diff'; id: string; vA: number; vB: number; taskId?: string }
  | { page: 'change-password' | 'register' | 'forgot-password' | 'admin-users' | 'oidc-callback' }
  | { page: 'help' };

const ROUTE_PERMISSION: Record<Route['page'], string> = {
  dashboard: 'group:read',
  'my-workbench': 'element:read',
  feedback: 'auth:self',
  stations: 'station:read',
  tasks: 'element:read',
  'task-detail': 'element:read',
  'task-compare': 'compare:read',
  'line-balance-plan': 'element:read',
  master: 'station:read',
  improvements: 'suggestion:generate',
  settings: 'settings:benefit-read',
  standard: 'rule:read',
  workbench: 'element:read',
  'ai-segment': 'element:write',
  analysis: 'analysis:read',
  'line-analysis': 'analysis:read',
  compare: 'compare:read',
  diff: 'element:read',
  'change-password': 'auth:self',
  'admin-users': 'user:read',
  'ai-config': 'user:read',
  'ai-usage': 'suggestion:generate',
  'ai-suggestions': 'suggestion:generate',
  'ai-waste': 'suggestion:generate',
  cases: 'suggestion:generate',
  help: '',
  register: '',
  'forgot-password': '',
  /* 公开页：回调页在未登录时也要能渲染；登录成功后由 PUBLIC_PAGES 逻辑立刻分流 */
  'oidc-callback': '',
  videos: 'station:read',
};

/** 未登录即可访问的页面 */
const PUBLIC_PAGES: Route['page'][] = ['register', 'forgot-password', 'oidc-callback'];

function parseHash(): Route {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [page, id, p3, p4] = raw.split('/').filter(Boolean);
  if (page === 'change-password') return { page };
  /* v3.57 统一身份回调：#/oidc/callback?otk=... 或 ?error=...（query 由页面自行解析） */
  if (page === 'oidc' && id?.startsWith('callback')) return { page: 'oidc-callback' };
  if (page === 'videos') return { page: 'videos' };
  if (page === 'register') return { page };
  if (page === 'forgot-password') return { page };
  if (page === 'admin-users') return { page };
  if (page === 'help') return { page: 'help' };
  if (page === 'feedback') return { page: 'feedback' };
  if (page === 'dashboard') return { page: 'dashboard' };
  if (page === 'my-workbench') return { page: 'my-workbench' };
  if (page === 'improvements') return { page: 'improvements' };
  if (page === 'tasks') {
    return id ? { page: 'task-detail', id: decodeURIComponent(id) } : { page: 'tasks' };
  }
  if (page === 'task-compare' && id) {
    return { page, id: decodeURIComponent(id) };
  }
  if (page === 'line-balance-plan' && id) {
    const [taskId, query] = id.split('?');
    const planId = new URLSearchParams(query ?? '').get('plan_id') || undefined;
    return { page, id: decodeURIComponent(taskId), ...(planId ? { planId } : {}) };
  }
  if (page === 'settings') return { page: 'settings' };
  if (page === 'standard') return { page: 'standard' };
  if (page === 'master') return { page: 'master' };
  if (page === 'ai-config') return { page: 'ai-config' };
  if (page === 'ai-usage') return { page: 'ai-usage' };
  if (page === 'diff' && id && p3 && p4) {
    const [rawVersionB, query] = p4.split('?');
    const vA = Number(p3);
    const vB = Number(rawVersionB);
    if (Number.isFinite(vA) && Number.isFinite(vB) && vA !== vB) {
      const taskId = new URLSearchParams(query ?? '').get('task_id') || undefined;
      return { page: 'diff', id: decodeURIComponent(id), vA, vB, ...(taskId ? { taskId } : {}) };
    }
  }
  if ((page === 'analysis' || page === 'line-analysis') && id) {
    const [contextId, query] = id.split('?');
    const params = new URLSearchParams(query ?? '');
    const taskId = params.get('task_id') || undefined;
    const source = params.get('source');
    const parsedSource = source === 'manual' || source === 'ai_assisted' ? source : undefined;
    if (page === 'line-analysis') {
      return {
        page,
        lineId: decodeURIComponent(contextId),
        ...(taskId ? { taskId } : {}),
        ...(parsedSource ? { source: parsedSource } : {}),
      };
    }
    return {
      page,
      id: decodeURIComponent(contextId),
      ...(taskId ? { taskId } : {}),
      ...(parsedSource ? { source: parsedSource } : {}),
    };
  }
  if ((page === 'workbench' || page === 'compare' || page === 'ai-suggestions' || page === 'ai-segment' || page === 'cases') && id) {
    const [contextId, query] = id.split('?');
    const params = new URLSearchParams(query ?? '');
    const taskId = params.get('task_id') || undefined;
    const source = params.get('source');
    return {
      page,
      id: decodeURIComponent(contextId),
      ...(taskId ? { taskId } : {}),
      ...(page === 'ai-suggestions' && (source === 'manual' || source === 'ai_assisted')
        ? { source: source as AiSuggestElementSource }
        : {}),
    };
  }
  /* v3.45：hash 不支持 query 的既定事实的修补——仅 ai-waste 分支拆 ?source=
     （工作台「前往浪费识别 →」链接带 source=manual 直达手工分解线页签）。
     仅显式合法 source 才覆盖页面按数据自动选择的默认线。 */
  if (page === 'ai-waste' && id) {
    const [sid, query] = id.split('?');
    const params = new URLSearchParams(query ?? '');
    const src = params.get('source');
    const taskId = params.get('task_id') || undefined;
    const source: AiWasteElementSource | undefined = src === 'manual' || src === 'ai_assisted' ? src : undefined;
    return { page: 'ai-waste', id: decodeURIComponent(sid), ...(source ? { source } : {}), ...(taskId ? { taskId } : {}) };
  }
  return { page: 'stations' };
}

function readRoute(): Route {
  const route = parseHash();
  const taskId = route.page === 'task-detail' || route.page === 'task-compare' || route.page === 'line-balance-plan'
    ? route.id
    : ('taskId' in route ? route.taskId : '');
  setRouteTaskId(taskId ?? '');
  return route;
}

function Shell() {
  const { user, booting, can } = useAuth();
  const [route, setRoute] = useState<Route>(readRoute);
  const [stations, setStations] = useState<Station[]>([]);
  const [taskStationScopeState, setTaskStationScopeState] = useState<{
    key: string;
    scope: TaskStationNavigationScope | null;
    error: string | null;
  } | null>(null);
  /** 产线概览（导航层：名称/平衡率/待办；随工位变化刷新） */
  const [linesSummary, setLinesSummary] = useState<LinesSummary | null>(null);
  /** 新建分析对象向导的打开信号（对象树/顶栏触发，递增即打开） */
  const [createSignal, setCreateSignal] = useState(0);
  const [selectedLine, setSelectedLine] = useState('');
  const [stationDetail, setStationDetail] = useState<Station | null>(null);
  const [treeCollapsed, setTreeCollapsed] = useState(() => {
    try { return localStorage.getItem('ie_tree_collapsed') === '1'; } catch { return false; }
  });

  /* 集团驾驶舱状态（v3.3）：筛选 + 聚合结果 + 无筛选维度字典；树/面包屑/关注面板共用 */
  const canGroup = can('group:read');
  const homeHash = can('element:read') ? '#/my-workbench' : canGroup ? '#/dashboard' : '#/stations';
  const homeLabel = can('element:read') ? '我的工作台' : canGroup ? '综合看板' : '产线总览';
  const [dashFilters, setDashFilters] = useState<DashboardFilters>({});
  const [dashSummary, setDashSummary] = useState<DashboardSummary | null>(null);
  const [dashDim, setDashDim] = useState<DashboardSummary | null>(null);
  /** 看板任务下拉数据源（生效且可读的任务；同一工位可归属多个任务） */
  const [dashTasks, setDashTasks] = useState<DecompositionTask[]>([]);
  const [dashLoading, setDashLoading] = useState(false);
  const [dashDimVersion, setDashDimVersion] = useState(0);
  const [dashSummaryError, setDashSummaryError] = useState<string | null>(null);
  const [dashDimError, setDashDimError] = useState<string | null>(null);
  const [dashRequestVersion, setDashRequestVersion] = useState(0);

  /* hash 路由 */
  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  /* 登录落地优先进入我的工作台；无任务读取权限时回退到可访问驾驶舱。 */
  useEffect(() => {
    if (booting || !user) return;
    if (!window.location.hash) {
      window.location.hash = homeHash;
    }
  }, [booting, user, homeHash]);

  /* 全量工位（对象树数据源）；工位增删/复测后由 'stations:changed' 事件触发刷新。
     依赖 user：登录前请求会 401（无 access token），登录成功后必须重新拉取，
     否则对象树会一直停留在空态。 */
  const reloadStations = useCallback(() => {
    api.stations().then(setStations).catch(() => setStations([]));
    api.linesSummary().then(setLinesSummary).catch(() => setLinesSummary(null));
  }, []);
  useEffect(() => {
    if (!user) { setStations([]); setLinesSummary(null); return; }
    reloadStations();
    const onChanged = () => { reloadStations(); setDashDimVersion((v) => v + 1); };
    window.addEventListener('stations:changed', onChanged);
    return () => window.removeEventListener('stations:changed', onChanged);
  }, [user, reloadStations]);

  /* 看板任务清单：生效任务（同一工位可归属多个任务） */
  useEffect(() => {
    if (!user) { setDashTasks([]); return; }
    let alive = true;
    api.listTasks({ status: 'active', scope: 'all', limit: 100 })
      .then((r) => { if (alive) setDashTasks((r.items ?? []).filter((t) => !t.is_legacy)); })
      .catch(() => { if (alive) setDashTasks([]); });
    return () => { alive = false; };
  }, [user, dashDimVersion]);

  /* 默认任务：优先最近访问任务，否则取最新创建的生効任务（与后端聚合默认口径一致） */
  useEffect(() => {
    if (dashTasks.length === 0) return;
    setDashFilters((prev) => {
      if (prev.task_id && dashTasks.some((t) => t.task_id === prev.task_id)) return prev;
      const recent = getRecentTaskId();
      const pick = dashTasks.find((t) => t.task_id === recent)
        ?? [...dashTasks].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];
      return pick ? { ...prev, task_id: pick.task_id } : prev;
    });
  }, [dashTasks]);

  /* 维度字典：按当前任务取全量一次（数据变更时重取） */
  useEffect(() => {
    if (!canGroup) return;
    let alive = true;
    setDashDimError(null);
    api.dashboard.summary(dashFilters.task_id ? { task_id: dashFilters.task_id } : {})
      .then((s) => { if (alive) setDashDim(s); })
      .catch((err) => {
        if (!alive) return;
        setDashDim(null);
        setDashDimError(err instanceof Error ? err.message : String(err));
      });
    return () => { alive = false; };
  }, [canGroup, dashDimVersion, dashFilters.task_id, dashRequestVersion]);

  /* 当前筛选聚合（L1 页面与关注面板数据源） */
  useEffect(() => {
    if (!canGroup) return;
    let alive = true;
    setDashLoading(true);
    setDashSummaryError(null);
    api.dashboard.summary(dashFilters)
      .then((s) => { if (alive) setDashSummary(s); })
      .catch((err) => {
        if (!alive) return;
        setDashSummary(null);
        setDashSummaryError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => { if (alive) setDashLoading(false); });
    return () => { alive = false; };
  }, [canGroup, dashFilters, dashRequestVersion]);

  const retryDashboard = useCallback(() => setDashRequestVersion((version) => version + 1), []);

  const patchDashFilters = useCallback((patch: Partial<DashboardFilters>) => {
    setDashFilters((prev) => ({ ...prev, ...patch }));
  }, []);

  /* 默认选中第一条产线 */
  useEffect(() => {
    if (!selectedLine && stations.length > 0) {
      setSelectedLine([...new Set(stations.map((s) => s.line_id))].sort()[0]);
    }
  }, [stations, selectedLine]);

  /* 当前工位详情（面包屑/摘要面板/页签共用）
   * v3.55：服务端按可见范围收口后，普通用户直接输入他人工位 URL 会拿到 403。
   * 此处给出明确提示（而不是静默置空 → 页面空白无解释），并把左侧树选中项拉回自己的范围。 */
  const routeStationId = route.page === 'workbench' || route.page === 'analysis' || route.page === 'compare'
    || route.page === 'diff' || route.page === 'ai-suggestions' || route.page === 'ai-segment'
    || route.page === 'ai-waste' || route.page === 'cases'
    ? route.id
    : '';
  /** 页面级错误边界的复位键：切页即清错（顶栏/侧栏保留，用户可直接切走） */
  const routeContextId = route.page === 'line-analysis' ? route.lineId
    : route.page === 'task-detail' || route.page === 'task-compare' || route.page === 'line-balance-plan' ? route.id : routeStationId;
  const routeTaskId = route.page === 'task-detail' || route.page === 'task-compare' || route.page === 'line-balance-plan'
    ? route.id : ('taskId' in route ? route.taskId ?? '' : '');
  const taskNavigationId = routeTaskId;
  const taskStationNavigationScopeKey = getTaskStationNavigationScopeKey(taskNavigationId, route.page);
  useEffect(() => {
    if (!user || !taskStationNavigationScopeKey) {
      setTaskStationScopeState(null);
      return;
    }
    let alive = true;
    setTaskStationScopeState(null);
    api.taskDetail(taskNavigationId)
      .then((task) => {
        if (alive) setTaskStationScopeState({
          key: taskStationNavigationScopeKey,
          scope: buildTaskStationNavigationScope(task),
          error: null,
        });
      })
      .catch((err: unknown) => {
        if (alive) setTaskStationScopeState({
          key: taskStationNavigationScopeKey,
          scope: null,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return () => { alive = false; };
  }, [taskNavigationId, taskStationNavigationScopeKey, user]);
  const taskScopeState = taskStationScopeState?.key === taskStationNavigationScopeKey ? taskStationScopeState : null;
  const taskStationScope = taskScopeState?.scope ?? null;
  const taskStationScopeLoading = Boolean(taskNavigationId && !taskScopeState);
  const taskStationScopeError = taskScopeState?.error ?? null;
  const navigationStations = taskNavigationId
    ? taskStationScope ? filterStationsForTask(stations, taskStationScope) : []
    : stations;
  const navigationLines = taskNavigationId
    ? taskStationScope
      ? (linesSummary?.lines ?? [])
        .filter((line) => line.line_id === taskStationScope.lineId)
        .map((line) => ({
          ...line,
          station_count: taskStationScope.stationIds.size,
          decomposed_count: taskStationScope.decomposedStationCount,
        }))
      : []
    : linesSummary?.lines ?? [];
  const routeSource = 'source' in route ? route.source ?? '' : '';
  const routeKey = `${route.page}:${routeContextId}:${routeTaskId}:${routeSource}`;
  const [deniedStation, setDeniedStation] = useState<string | null>(null);
  useEffect(() => {
    if (!routeStationId) { setStationDetail(null); setDeniedStation(null); return; }
    if (taskNavigationId && (!taskStationScope || !taskStationScope.stationIds.has(routeStationId))) {
      setStationDetail(null);
      setDeniedStation(null);
      return;
    }
    let alive = true;
    api.station(routeStationId)
      .then((s) => { if (alive) { setStationDetail(s); setDeniedStation(null); setSelectedLine(s.line_id); } })
      .catch((e: unknown) => {
        if (!alive) return;
        setStationDetail(null);
        const status = (e as { status?: number })?.status;
        if (status === 403) setDeniedStation(routeStationId);
        else setDeniedStation(null);
      });
    return () => { alive = false; };
  }, [routeStationId, taskNavigationId, taskStationScope]);

  useEffect(() => {
    if (route.page === 'line-analysis') setSelectedLine(route.lineId);
  }, [route]);

  const toggleCollapse = () => {
    setTreeCollapsed((v) => {
      try { localStorage.setItem('ie_tree_collapsed', v ? '0' : '1'); } catch { /* ignore */ }
      return !v;
    });
  };

  /* 进入产线驾驶舱（L2）：集团树/产线汇总表/关注面板共用。
     注意：必须声明在下方条件 return 之前——React 钩子调用顺序不能随登录态变化，
     否则从登录页进入主界面时会报 "Rendered more hooks than during the previous render"。 */
  const openLine = useCallback((lineId: string) => {
    setSelectedLine(lineId);
    if (parseHash().page !== 'stations') window.location.hash = '#/stations';
  }, []);

  /* v3.24 顶栏「系统管理」下拉：设置/用户/改密归口（行业惯例：配置类低频项收进一处）。
     钩子必须在条件 return 之前（坑㉑：登录后白屏教训） */
  const [sysOpen, setSysOpen] = useState(false);
  const sysRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!sysOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (sysRef.current && !sysRef.current.contains(e.target as Node)) setSysOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSysOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [sysOpen]);
  const canSettings = can('settings:benefit-read') || can('rule:read');
  const canUsers = can('user:read');

  if (booting) return <div className="boot">正在恢复会话…</div>;
  if (!user) {
    if (route.page === 'oidc-callback') return <Suspense fallback={<PageFallback />}><OidcCallbackPage /></Suspense>;
    if (route.page === 'register') return <Suspense fallback={<PageFallback />}><RegisterPage /></Suspense>;
    if (route.page === 'forgot-password') return <Suspense fallback={<PageFallback />}><ForgotPasswordPage /></Suspense>;
    return <Suspense fallback={<PageFallback />}><LoginPage /></Suspense>;
  }
  if (user.mustChangePwd) return <Suspense fallback={<PageFallback />}><ChangePasswordPage forced /></Suspense>;
  if (PUBLIC_PAGES.includes(route.page)) {
    window.location.hash = homeHash;
    return null;
  }

  const denied = route.page === 'help'
    ? false
    : route.page === 'settings'
      ? !can('settings:benefit-read') && !can('rule:read')
      : !can(ROUTE_PERMISSION[route.page]);
  const onStationRoute = route.page === 'workbench' || route.page === 'analysis' || route.page === 'compare' || route.page === 'diff' || route.page === 'ai-suggestions' || route.page === 'ai-segment' || route.page === 'ai-waste' || route.page === 'cases';
  const lineForPanel = route.page === 'line-analysis'
    ? route.lineId
    : stationDetail?.line_id ?? (taskNavigationId ? taskStationScope?.lineId ?? '' : selectedLine);
  const sameLineStations = navigationStations.filter((s) => s.line_id === lineForPanel);
  const sampleStationId = sameLineStations[0]?.station_id ?? '';
  const allowedTaskStationIds = taskNavigationId
    ? taskStationScope?.stationIds ?? EMPTY_STATION_IDS
    : undefined;
  const sysActive = route.page === 'settings' || route.page === 'admin-users' || route.page === 'change-password' || route.page === 'ai-config' || route.page === 'ai-usage';

  const switchStation = (id: string) => {
    if (!routeTaskId) {
      window.location.hash = '#/tasks';
      return;
    }
    if (taskNavigationId && !taskStationScope?.stationIds.has(id)) {
      window.location.hash = `#/tasks/${encodeURIComponent(taskNavigationId)}`;
      return;
    }
    const keep = onStationRoute ? route.page : 'workbench';
    const params = new URLSearchParams();
    params.set('task_id', routeTaskId);
    if (routeSource) params.set('source', routeSource);
    const query = params.toString();
    window.location.hash = `#/${keep}/${id}${query ? `?${query}` : ''}`;
  };

  const requestCreate = () => {
    if (route.page !== 'stations') window.location.hash = '#/stations';
    setCreateSignal((v) => v + 1);
  };

  return (
    <div className="app">
      <header className="topbar no-print">
        <div className="brand">
          <span className="brand-mark" aria-hidden>IE</span>
          IE改善效率平台
        </div>
        {/* v3.24 顶栏信息架构重整（对照 IE 工时软件行业惯例）：
            业务区（看板/产线/改善）｜ 配置区（主数据/标准）｜ 系统区（下拉归口）——
            三区分隔线替代 7 项平铺，低频配置收进「系统管理」下拉 */}
        <nav className="nav">
          {can('element:read') && (
            <a className={route.page === 'my-workbench' ? 'active' : ''} href="#/my-workbench">我的工作台</a>
          )}
          {/* v3.42 决策 #1：综合看板全角色可见（原「集团看板」改名） */}
          {canGroup && (
            <a className={route.page === 'dashboard' ? 'active' : ''} href="#/dashboard">综合看板</a>
          )}
          <a className={route.page === 'stations' || route.page === 'line-analysis' || onStationRoute ? 'active' : ''} href="#/stations">产线总览</a>
          {can('element:read') && (
            <a className={route.page === 'tasks' || route.page === 'task-detail' || route.page === 'task-compare' || route.page === 'line-balance-plan' ? 'active' : ''} href="#/tasks">改善任务</a>
          )}
          {can('suggestion:generate') && (
            <a className={route.page === 'improvements' ? 'active' : ''} href="#/improvements">改善建议</a>
          )}
          {can('station:read') && (
            <a className={route.page === 'videos' ? 'active' : ''} href="#/videos">视频库</a>
          )}
          <span className="nav-sep" aria-hidden />
          {can('station:read') && (
            <a className={route.page === 'master' ? 'active' : ''} href="#/master">主数据</a>
          )}
          {can('rule:read') && (
            <a className={route.page === 'standard' ? 'active' : ''} href="#/standard">动作标准库</a>
          )}
          <span className="nav-sep" aria-hidden />
          <div className={`nav-drop${sysOpen ? ' open' : ''}`} ref={sysRef}>
            <button type="button" className={`nav-drop-btn${sysActive ? ' active' : ''}`}
              onClick={() => setSysOpen((v) => !v)} aria-haspopup="menu" aria-expanded={sysOpen}>
              系统管理<span className="nav-caret" aria-hidden>▾</span>
            </button>
            {sysOpen && (
              <div className="nav-drop-menu" role="menu">
                {canSettings && (
                  <a role="menuitem" href="#/settings" className={route.page === 'settings' ? 'active' : ''}
                    onClick={() => setSysOpen(false)}>设置中心<small>收益参数 · 规则库</small></a>
                )}
                {canUsers && (
                  <a role="menuitem" href="#/admin-users" className={route.page === 'admin-users' ? 'active' : ''}
                    onClick={() => setSysOpen(false)}>用户管理<small>账号与角色</small></a>
                )}
                {/* AI 配置：ai:governance 治理权限可见（配额 + 自定义类型）；AI 服务状态区对 user:read 开放 */}
                {can('user:read') && (
                  <a role="menuitem" href="#/ai-config" className={route.page === 'ai-config' ? 'active' : ''}
                    onClick={() => setSysOpen(false)}>AI 配置<small>服务状态 · 配额 · 自定义类型</small></a>
                )}
                {can('suggestion:generate') && (
                  <a role="menuitem" href="#/ai-usage" className={route.page === 'ai-usage' ? 'active' : ''}
                    onClick={() => setSysOpen(false)}>AI 用量统计<small>Token 消耗 · 调用明细</small></a>
                )}
                <a role="menuitem" href="#/change-password" className={route.page === 'change-password' ? 'active' : ''}
                  onClick={() => setSysOpen(false)}>修改密码</a>
              </div>
            )            }
          </div>
          <a className={route.page === 'help' ? 'active' : ''} href="#/help">帮助</a>
          {can('auth:self') && (
            <a className={route.page === 'feedback' ? 'active' : ''} href="#/feedback">问题反馈</a>
          )}
        </nav>
        {/* v3.56 用户区下沉为组件：头像 + 角色 + 行级可见范围 + 权限清单浮层 */}
        <UserMenu />
      </header>

      <div className="shell">
        {route.page === 'dashboard' ? (
          <GroupTree
            dim={dashDim}
            error={dashDimError}
            filters={dashFilters}
            collapsed={treeCollapsed}
            onToggleCollapse={toggleCollapse}
            onFilter={patchDashFilters}
            onOpenLine={openLine}
            onRetry={retryDashboard}
          />
        ) : route.page === 'help' || route.page === 'feedback' ? null : (
          <StationTree
            stations={navigationStations}
            lines={navigationLines}
            company={linesSummary?.company ?? ''}
            region={linesSummary?.region ?? null}
            selectedLine={selectedLine}
            currentStationId={routeStationId}
            collapsed={treeCollapsed}
            onToggleCollapse={toggleCollapse}
            onSelectLine={(l) => { setSelectedLine(l); if (route.page !== 'stations') window.location.hash = '#/stations'; }}
            onOpenStation={switchStation}
            canWrite={can('station:write')}
            onCreateStation={requestCreate}
          />
        )}

        <div className={`shell-main${route.page === 'workbench' ? ' wb-route' : ''}`}>
          {onStationRoute ? (
            /* 工位路由：面包屑与工位页签合并为一行（旧两行 84px → 一行 ≈36px），
               竖向空间全部让给工作台作业区 */
            <div className="station-head no-print">
              <Breadcrumb
                page={route.page}
                lineId={lineForPanel}
                station={onStationRoute ? stationDetail : null}
                sameLineStations={sameLineStations}
                onSwitchStation={switchStation}
                homeHash={homeHash}
                homeLabel={homeLabel}
              />
              {route.page === 'workbench' && routeTaskId && (
                <a
                  className="btn ghost sm station-task-return"
                  href={`#/tasks/${encodeURIComponent(routeTaskId)}`}
                  aria-label="返回任务详情"
                  title="返回任务详情"
                >
                  <span aria-hidden="true">←</span> 任务
                </a>
              )}
              <StationTabs stationId={routeStationId} active={route.page === 'diff' ? 'workbench' : route.page}
                currentPage={route.page === 'diff' ? undefined : route.page}
                taskId={routeTaskId || undefined}
                source={routeSource === 'manual' || routeSource === 'ai_assisted' ? routeSource : undefined} />
            </div>
          ) : route.page === 'help' || route.page === 'feedback' ? null : (
            <Breadcrumb
              page={route.page}
              lineId={lineForPanel}
              station={onStationRoute ? stationDetail : null}
              sameLineStations={sameLineStations}
              onSwitchStation={switchStation}
              dashFilters={route.page === 'dashboard' ? dashFilters : undefined}
              onDashFilter={patchDashFilters}
              homeHash={homeHash}
              homeLabel={homeLabel}
            />
          )}
          {route.page === 'stations' && can('element:write') && (
            <div className="container" style={{ paddingBottom: 0 }}>
              <OnboardingStrip
                canWrite={can('station:write')}
                canImport={can('element:write')}
                hasStations={stations.length > 0}
                sampleStationId={sampleStationId}
              />
            </div>
          )}
          {/* 工作台是"作业面"：突破全局 1560 版宽，独占视口宽度（视频与检查器都更宽） */}
          <main className={`container${route.page === 'workbench' ? ' container-wide' : ''}`}>
            {(route.page === 'dashboard' || route.page === 'stations') && !denied && (
              <div className="help-banner no-print">
                <p>📖 首次使用或想了解各模块操作？打开《系统使用帮助》，含核心概念、功能指引与常见问题。</p>
                <a className="btn sm primary" href="#/help">打开帮助中心</a>
              </div>
            )}
            {onStationRoute && !routeTaskId && (
              <div className="task-context-banner no-print" role="note">
                当前为历史兼容只读视图，不绑定改善任务。要继续分解或改善，请先
                <a href="#/my-workbench">选择或创建任务</a>。
              </div>
            )}
            {/* 页面级兜底：单页渲染异常时顶栏/侧栏保留，可直接切走（v3.60） */}
            <ErrorBoundary resetKey={routeKey} title="页面出错了">
            <Suspense fallback={<PageFallback />}>
            {denied ? (
              <div className="deny-card">
                <div className="eyebrow">访问受限</div>
                <h3>当前角色无权访问该页面</h3>
                <p>当前账号没有访问此页面的权限。请联系管理员申请访问。</p>
                <div className="deny-actions">
                  <a className="btn sm primary" href={homeHash}>返回{homeLabel}</a>
                  <a className="btn sm" href="#/help">查看帮助中心</a>
                </div>
              </div>
            ) : deniedStation ? (
              /* v3.55：工位级可见范围收口——他人工位统一给明确解释，
                 并给出回到自己范围的出口（左侧树 / 工位清单）。 */
              <div className="deny-card">
                <div className="eyebrow">工位不可用</div>
                <h3>工位 <span className="mono">{deniedStation}</span> 不在你的可见范围内</h3>
                <p>你没有查看此工位的权限。请联系工位负责人或管理员申请访问。</p>
                <div className="deny-actions">
                  <a className="btn sm primary" href="#/stations">回到工位清单</a>
                </div>
              </div>
            ) : taskStationScopeLoading ? (
              <div className="task-context-banner" role="status">正在加载工作台…</div>
            ) : taskStationScopeError ? (
              <div className="deny-card" role="alert">
                <div className="eyebrow">加载失败</div>
                <h3>暂时无法打开工作台</h3>
                <p>任务信息加载失败：{taskStationScopeError}</p>
                <div className="deny-actions">
                  <a className="btn sm primary" href={`#/tasks/${encodeURIComponent(taskNavigationId)}`}>返回当前任务</a>
                </div>
              </div>
            ) : taskNavigationId && routeStationId && taskStationScope
              && !taskStationScope.stationIds.has(routeStationId) ? (
              <div className="deny-card" role="alert">
                <div className="eyebrow">工位不可用</div>
                <h3>该工位不在此任务的工位清单中</h3>
                <p>请返回任务详情，从任务工位列表进入；如需使用此工位，请联系任务负责人。</p>
                <div className="deny-actions">
                  <a className="btn sm primary" href={`#/tasks/${encodeURIComponent(taskNavigationId)}`}>返回当前任务</a>
                </div>
              </div>
            ) : route.page === 'dashboard' ? (
              <DashboardPage
                filters={dashFilters}
                summary={dashSummary}
                dim={dashDim}
                tasks={dashTasks}
                loading={dashLoading}
                error={dashSummaryError}
                onChange={patchDashFilters}
                onReset={() => setDashFilters((prev) => ({ task_id: prev.task_id }))}
                onOpenLine={openLine}
                onRetry={retryDashboard}
              />
            ) : route.page === 'stations' ? (
              <StationListPage
                stations={stations}
                lineId={selectedLine}
                onLineChange={setSelectedLine}
                createSignal={createSignal}
                company={linesSummary?.company ?? ''}
                region={linesSummary?.region ?? null}
              />
            ) : route.page === 'line-analysis' ? (
              <LineAnalysisPage
                lineId={route.lineId}
                stations={stations}
                initialTaskId={route.taskId}
                initialSource={route.source}
              />
            ) : route.page === 'improvements' ? (
              <ImprovementsPage />
            ) : route.page === 'my-workbench' ? (
              <MyWorkbenchPage lines={linesSummary?.lines ?? []} />
            ) : route.page === 'tasks' ? (
              <TasksPage lines={linesSummary?.lines ?? []} />
            ) : route.page === 'task-detail' ? (
              <TaskDetailPage taskId={route.id} stations={stations}
                company={linesSummary?.company ?? ''} region={linesSummary?.region ?? null} />
            ) : route.page === 'task-compare' ? (
              <TaskLineScenarioPage taskId={route.id} />
            ) : route.page === 'line-balance-plan' ? (
              <LineBalancePlanPage taskId={route.id} initialPlanId={route.planId} />
            ) : route.page === 'videos' ? (
              <VideoLibraryPage />
            ) : route.page === 'master' ? (
              <MasterDataPage />
            ) : route.page === 'settings' ? (
              <SettingsPage />
            ) : route.page === 'standard' ? (
              <StandardConfigPage />
            ) : route.page === 'workbench' ? (
              <WorkbenchPage key={`${route.id}:${routeTaskId}`} stationId={route.id} taskId={routeTaskId || undefined} />
            ) : route.page === 'analysis' ? (
              <AnalysisPage key={`${route.id}:${routeTaskId}:${routeSource}`}
                stationId={route.id} taskId={route.taskId} initialSource={route.source} />
            ) : route.page === 'compare' ? (
              <ComparePage stationId={route.id} taskId={route.taskId} />
            ) : route.page === 'diff' ? (
              <DiffPage stationId={route.id} vA={route.vA} vB={route.vB} taskId={route.taskId} />
            ) : route.page === 'admin-users' ? (
              <UserManagementPage />
            ) : route.page === 'ai-config' ? (
              <AiConfigPage />
            ) : route.page === 'ai-usage' ? (
              <AiUsagePage />
            ) : route.page === 'ai-suggestions' ? (
              <AiSuggestionsPage stationId={route.id} initialSource={route.source} />
            ) : route.page === 'ai-segment' ? (
              <AiSegmentPage stationId={route.id} />
            ) : route.page === 'ai-waste' ? (
              <AiWastePage stationId={route.id} initialSource={route.source} />
            ) : route.page === 'cases' ? (
              <CasesPage stationId={route.id} />
            ) : route.page === 'help' ? (
              <HelpPage />
            ) : route.page === 'feedback' ? (
              <FeedbackPage />
            ) : (
              <ChangePasswordPage forced={false} />
            )}
            </Suspense>
            </ErrorBoundary>
          </main>
        </div>

        {/* 工作台收起右侧面板：把横向空间让给视频（分解时看画面优先） */}
        {(route.page === 'dashboard' || route.page === 'stations' || route.page === 'analysis' || route.page === 'line-analysis' || route.page === 'compare'
          || route.page === 'ai-waste' || route.page === 'ai-suggestions' || route.page === 'cases') && (
          <ContextPanel
            mode={route.page === 'dashboard' ? 'group' : onStationRoute && stationDetail ? 'station' : 'line'}
            activeStage={
              route.page === 'analysis' ? 'analysis'
                : route.page === 'ai-waste' ? 'waste'
                  : route.page === 'ai-suggestions' ? 'suggestions'
                    : route.page === 'cases' ? 'cases'
                      : route.page === 'compare' ? 'compare' : undefined
            }
            lineId={lineForPanel}
            station={stationDetail}
            dash={route.page === 'dashboard' ? dashSummary : null}
            dashError={route.page === 'dashboard' ? dashSummaryError : null}
            onOpenLine={openLine}
            onRetry={retryDashboard}
            onOpenStation={switchStation}
            lineRow={taskNavigationId ? null : (linesSummary?.lines ?? []).find((l) => l.line_id === lineForPanel) ?? null}
            allowedStationIds={allowedTaskStationIds}
            company={linesSummary?.company}
            region={linesSummary?.region ?? null}
          />
        )}
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <Shell />
    </AuthProvider>
  );
}
