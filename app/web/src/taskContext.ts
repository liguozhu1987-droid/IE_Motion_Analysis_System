/**
 * 任务路由提供唯一的当前任务上下文；localStorage 只记最近访问任务用于导航。
 */
const STORAGE_KEY = 'ie.recentTaskId';

export interface TaskScopeEcho {
  task_id: string | null;
  task_no: string | null;
  source: 'explicit' | 'inherited' | 'legacy-fallback' | 'none';
  fallback: boolean;
}

let routeTaskId = '';
let recentTaskId = '';
let lastScope: TaskScopeEcho | null = null;

try {
  recentTaskId = localStorage.getItem(STORAGE_KEY)
    ?? localStorage.getItem('ie.currentTaskId')
    ?? '';
} catch { /* 隐私模式 / SSR：仅内存态，不影响功能 */ }

export function getCurrentTaskId(): string {
  return routeTaskId;
}

export function taskRouteHref(path: string, taskId: string | null | undefined = routeTaskId): string {
  if (!taskId) return path;
  return `${path}${path.includes('?') ? '&' : '?'}task_id=${encodeURIComponent(taskId)}`;
}

export function setCurrentTaskId(taskId: string | null): void {
  recentTaskId = taskId ?? '';
  try {
    if (recentTaskId) localStorage.setItem(STORAGE_KEY, recentTaskId);
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* 同上 */ }
}

export function getRecentTaskId(): string {
  return recentTaskId;
}

export function setRouteTaskId(taskId: string | null): void {
  routeTaskId = taskId ?? '';
  try {
    window.dispatchEvent(new CustomEvent('ie:task-change', { detail: routeTaskId }));
  } catch { /* 非浏览器环境 */ }
}

export function getLastTaskScope(): TaskScopeEcho | null {
  return lastScope;
}

/** 从响应头读取 D2 兼容模式标记（响应体里的 task_scope 双保险） */
export function captureTaskScope(res: Response): void {
  const source = res.headers.get('X-Task-Scope');
  if (!source) return;
  lastScope = {
    task_id: null,
    task_no: null,
    source: source as TaskScopeEcho['source'],
    fallback: res.headers.get('X-Task-Fallback') === 'legacy-fallback',
  };
}

/** 响应体带 task_scope 时用它覆盖（信息更全：含任务号） */
export function captureTaskScopeBody(payload: unknown): void {
  const s = (payload as { task_scope?: TaskScopeEcho } | null)?.task_scope;
  if (s && typeof s.source === 'string') lastScope = s;
}
