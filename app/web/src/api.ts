/**
 * API 客户端（v3.0 后端契约）。
 * 契约依据：NestJS app/api（见项目根 AGENT必读.md §5）。
 * 认证：access token 存内存（15min），refresh token 存 localStorage（7d，轮换）；
 *       401 → 单航班刷新 → 重放原请求；刷新失败 → 清理 + 广播 auth:lost 事件。
 * 错误信封（顶层透传）：{ title, status, detail, errors?, warnings?, code?, requires?, allowed?, hint?, request_id }
 */

/** video/ 模块（分片上传 XHR 链路）复用：与 request 的 401 单航班刷新重放对齐 */
export const BASE: string = (import.meta.env.VITE_API_BASE as string | undefined) ?? '/api';
const REFRESH_KEY = 'ie_refresh_token';
import { captureTaskScope, captureTaskScopeBody, getCurrentTaskId } from './taskContext';

/** Task routes are the source of API scope; recent-task storage is navigation-only. */
const taskQuery = (path: string, taskId: string | null | undefined = getCurrentTaskId()): string =>
  taskId ? `${path}${path.includes('?') ? '&' : '?'}task_id=${encodeURIComponent(taskId)}` : path;
const taskBody = <T extends object>(body: T, taskId: string | null | undefined = getCurrentTaskId()): T =>
  taskId ? { ...body, task_id: taskId } : body;

/** 来源线参数：与分析/对比端点共用 */
const withSource = (path: string, source?: 'manual' | 'ai_assisted'): string =>
  source ? `${path}${path.includes('?') ? '&' : '?'}source=${encodeURIComponent(source)}` : path;

/* ---------------- token 存取 ---------------- */

let accessToken: string | null = null;

export function getRefreshToken(): string | null {
  try { return localStorage.getItem(REFRESH_KEY); } catch { return null; }
}

export function setTokens(access: string, refresh?: string | null): void {
  accessToken = access;
  if (refresh) { try { localStorage.setItem(REFRESH_KEY, refresh); } catch { /* 隐私模式忽略 */ } }
}

export function clearTokens(): void {
  accessToken = null;
  try { localStorage.removeItem(REFRESH_KEY); } catch { /* ignore */ }
}

/** 刷新失败/会话失效广播（AuthContext 监听后跳登录页） */
export const AUTH_LOST_EVENT = 'auth:lost';
/** v3.28：access token 刷新成功广播——服务端视频地址里的 ?token= 随之过期，工作台据此换 URL */
export const AUTH_REFRESHED_EVENT = 'auth:refreshed';
function broadcastAuthLost(): void {
  window.dispatchEvent(new CustomEvent(AUTH_LOST_EVENT));
}

/* ---------------- 刷新（单航班） ---------------- */

let refreshInFlight: Promise<boolean> | null = null;

export async function refreshTokens(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const rt = getRefreshToken();
    if (!rt) return false;
    try {
      const res = await fetch(`${BASE}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: rt }),
      });
      if (!res.ok) { clearTokens(); return false; }
      const data = (await res.json()) as { accessToken: string; refreshToken: string };
      setTokens(data.accessToken, data.refreshToken);
      window.dispatchEvent(new CustomEvent(AUTH_REFRESHED_EVENT));
      return true;
    } catch {
      return false;
    }
  })().finally(() => { refreshInFlight = null; });
  return refreshInFlight;
}

/* ---------------- 请求核心 ---------------- */

export class ApiError extends Error {
  status: number;
  payload: Record<string, unknown>;
  /** 业务附加字段（信封顶层透传，非 MVP 的 details 嵌套） */
  code?: string;
  hint?: string;
  errors?: ValidationIssue[];
  warnings?: ValidationIssue[];
  requires?: { type: string; message: string }[];
  allowed?: string[];

  constructor(status: number, payload: Record<string, unknown>) {
    super(String(payload?.detail ?? `请求失败（${status}）`));
    this.status = status;
    this.payload = payload;
    if (typeof payload.code === 'string') this.code = payload.code;
    if (typeof payload.hint === 'string') this.hint = payload.hint;
    if (Array.isArray(payload.errors)) this.errors = payload.errors as ValidationIssue[];
    if (Array.isArray(payload.warnings)) this.warnings = payload.warnings as ValidationIssue[];
    if (Array.isArray(payload.requires)) this.requires = payload.requires as { type: string; message: string }[];
    if (Array.isArray(payload.allowed)) this.allowed = payload.allowed as string[];
  }
}

export async function request<T>(path: string, options: RequestInit = {}, allowRetry = true): Promise<T> {
  /* 首屏 401 噪音消除：access token 只存内存，页面重载后首个业务请求必然先打一次 401
     再刷新重放，控制台留下红色噪音。发请求前若内存无 token 但 localStorage 有 refresh token，
     先单航班刷新拿到新 token 再发请求（登录/刷新接口自身不预刷，避免环）。 */
  if (!accessToken && allowRetry && !path.startsWith('/auth/') && getRefreshToken()) {
    if (!(await refreshTokens())) {
      clearTokens();
      broadcastAuthLost();
      throw new ApiError(401, { detail: '登录已过期，请重新登录' });
    }
  }
  // FormData 不能设 Content-Type（浏览器自带 boundary）；显式传的 headers 仍优先
  const isForm = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(!isForm && options.body ? { 'Content-Type': 'application/json' } : {}),
    ...((options.headers as Record<string, string>) ?? {}),
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  const res = await fetch(`${BASE}${path}`, { ...options, headers });

  // 401：刷新一次再重放（登录/刷新接口自身不重试，避免环）
  if (res.status === 401 && allowRetry && !path.startsWith('/auth/')) {
    if (await refreshTokens()) return request<T>(path, options, false);
    clearTokens();
    broadcastAuthLost();
    throw new ApiError(401, { detail: '登录已过期，请重新登录' });
  }

  // Phase 3 / D2：记录服务端任务上下文（兼容模式回落时供 UI 显示风险提示）
  captureTaskScope(res);
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data ?? {});
  captureTaskScopeBody(data);
  return data as T;
}

/* ---------------- 文件下载（认证 + 单航班刷新重放） ---------------- */

/**
 * 与 request() 同口径的二进制请求：access token 在内存、<a href> 带不上 token，
 * 且页面重载后首个业务请求必然 401 → 先预刷一次，401 再刷新重放一次。
 * 只处理认证与传输；错误信封解析与落地下载交给 downloadFile。
 */
async function authFetch(path: string, signal?: AbortSignal, allowRetry = true): Promise<Response> {
  if (!accessToken && allowRetry && getRefreshToken()) {
    if (!(await refreshTokens())) {
      clearTokens(); broadcastAuthLost();
      throw new ApiError(401, { detail: '登录已过期，请重新登录' });
    }
  }
  const headers: Record<string, string> = {};
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const res = await fetch(`${BASE}${path}`, { headers, signal });
  if (res.status === 401 && allowRetry) {
    if (await refreshTokens()) return authFetch(path, signal, false);
    clearTokens(); broadcastAuthLost();
    throw new ApiError(401, { detail: '登录已过期，请重新登录' });
  }
  return res;
}

/**
 * 取服务端 Content-Disposition 里的文件名（优先 RFC 5987 filename*）。
 * Phase 2：批量导出文件名带任务号 + 时间段，服务端是唯一口径；前端自己拼会漏掉任务号。
 * 解析失败返回 null，由调用方回退本地命名，绝不因文件名阻断下载。
 */
function serverFilename(res: Response): string | null {
  const cd = res.headers.get('Content-Disposition');
  if (!cd) return null;
  const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(cd);
  if (star) {
    try {
      const name = decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''));
      if (name) return name;
    } catch { /* 非法百分号编码 → 回落 ASCII filename / 本地名 */ }
  }
  const plain = /filename\s*=\s*"([^"]+)"/i.exec(cd);
  return plain?.[1] || null;
}

/**
 * fetch + blob 下载。失败按统一错误信封抛 ApiError（含 detail / errors），
 * 不再把 4xx/5xx 静默吞成一个空 payload。返回后端统计头供页面提示。
 * useServerName=true 时优先采用服务端文件名（批量导出用，保证任务号不丢）。
 */
async function downloadFile(
  path: string, filename: string, signal?: AbortSignal, useServerName = false,
): Promise<string | null> {
  const res = await authFetch(path, signal);
  captureTaskScope(res);
  if (!res.ok) {
    let payload: Record<string, unknown> = {};
    try {
      const t = await res.text();
      payload = t ? JSON.parse(t) as Record<string, unknown> : {};
    } catch { /* 网关返回非 JSON：保留空信封，ApiError 会给出状态码兜底文案 */ }
    throw new ApiError(res.status, payload);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = (useServerName && serverFilename(res)) || filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 立即 revoke 在部分浏览器会截断下载；延后释放，Blob 已被 a.click 引用
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return res.headers.get('X-Export-Stats');
}

const get = <T,>(path: string, options?: RequestInit) => request<T>(path, options);
const post = <T,>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
const put = <T,>(path: string, body: unknown) => request<T>(path, { method: 'PUT', body: JSON.stringify(body) });
const patch = <T,>(path: string, body: unknown) => request<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
const del = <T,>(path: string) => request<T>(path, { method: 'DELETE' });

/* ---------------- 类型（新后端契约） ---------------- */

export interface AuthUserVo {
  userId: string; username: string; displayName: string; tenantId: string;
  roles: string[]; permissions: string[]; mustChangePwd: boolean;
  /** v3.56 行级数据可见范围（后端 /me 下发；旧版本服务可能缺字段 → 前端回落 'own' 展示） */
  dataScope?: 'own' | 'line' | 'tenant' | 'all';
  /** v3.56 全权角色标记（sys_admin/ie_admin）：不看 data_scope，实际可见范围为全租户 */
  fullAccess?: boolean;
  /** v3.57 会话认证来源（OIDC 双轨；旧服务缺字段 → 按 local 展示） */
  authSource?: 'local' | 'oidc';
  /** v3.57 关联工号（本地账号可能为空） */
  ssoEmployeeNo?: string | null;
}

/** GET /auth/config：登录页开关（公开端点，不含任何密钥/issuer 细节） */
export interface AuthConfigVo {
  oidcEnabled: boolean;
  localLoginEnabled: boolean;
  registrationEnabled: boolean;
  passwordSelfServiceEnabled: boolean;
  /** 相对 API base 的登录跳转路径，如 /auth/oidc/login */
  oidcLoginPath: string;
}

/** 源视频保留期视图（GET /videos/assets） */
export interface VideoAssetView {
  file_name: string;
  tenant_id: string;
  owner_user_id: string;
  owner_username: string | null;
  created_at: string;
  retention_status: 'auto' | 'extended' | 'permanent' | string;
  retention_until: string | null;
  /** 距离到期天数（向上取整）；永久保留为 null */
  days_left: number | null;
  notified_at: string | null;
  notify_attempts: number;
  can_manage: boolean;
  play_url: string;
}
export interface LoginResult {
  accessToken: string; refreshToken: string; mustChangePwd: boolean;
  tokenType: string; expiresIn: number;
}

/** 批量导出留档记录（v3.62：GET /export/batch/records 返回行） */
export interface BatchExportRecord {
  record_id: string;
  created_at: string;
  username: string;
  line_id: string;
  line_name: string;
  /** Phase 2：按产线兼容模式的 v3.62 存量留档为 null */
  task_id: string | null;
  task_no: string | null;
  station_count: number;
  element_count: number;
  focus_count: number;
  sheet_count: number;
  file_size: number;
  status: string;
  download_count: number;
  with_focus: boolean;
  include_outliers: boolean;
  include_undecomposed: boolean;
  focus_top: number;
}

/** Phase 2 · 分解任务（一次「产线 × 项目 × 时间段」的动作分解与改善活动） */
export interface DecompositionTask {
  task_id: string; task_no: string; line_id: string; name: string;
  round_type: string; round_no: number; period_start: string; period_end: string;
  status: string; baseline_task_id: string | null; project_id: string | null;
  project_no_snapshot: string | null; rule_versions: string | null;
  no_project?: boolean;
  created_by: string | null; created_at: string; owner_user_id?: string | null;
  station_count: number; is_legacy: boolean;
  is_owner?: boolean; is_creator?: boolean; member_role?: 'viewer' | 'operator' | null;
  can_manage_task?: boolean; can_operate_task?: boolean; can_transfer_owner?: boolean;
}
export interface TaskMember {
  user_id: string; username: string; display_name: string;
  member_role: 'viewer' | 'operator'; added_at: string;
}
export interface TaskMemberCandidate { user_id: string; username: string; display_name: string }
export interface WorkbenchTodo {
  kind: string; label: string; count?: number; due_date?: string | null; href: string;
}
export interface WorkbenchTask extends DecompositionTask {
  last_activity_at: string;
  decomposed_station_count: number;
  pending_case_count: number;
  earliest_case_due: string | null;
  todo_items: WorkbenchTodo[];
}
export interface WorkbenchResponse {
  items: WorkbenchTask[];
  total: number;
  page: number;
  limit: number;
  summary: {
    task_count: number;
    active_count_on_page: number;
    draft_count_on_page: number;
    todo_count_on_page: number;
  };
}
export interface WorkbenchDigestPreference {
  enabled: boolean;
  email_configured: boolean;
  delivery_ready: boolean;
}
export interface TaskStationLink {
  station_id: string; station_code_snapshot: string; station_name_snapshot: string;
  bol_version: number; operation_mode: StationOperationMode; seq_no: number; membership_status: 'active' | 'withdrawn';
  withdrawn_at: string | null; withdrawn_by: string | null; withdrawal_reason: string | null;
  analysis_revisions?: {
    bol_version: number;
    element_source: 'manual' | 'ai_assisted' | 'mixed';
    element_count: number;
    ct: number;
  }[];
}
export type StationOperationMode = 'person_only' | 'human_machine' | 'machine_only';
export const STATION_OPERATION_MODE_LABELS: Record<StationOperationMode, string> = {
  person_only: '纯人工',
  human_machine: '人机联合',
  machine_only: '纯设备',
};
export interface TaskStationCandidate {
  station_id: string;
  station_code: string;
  line_id: string;
  name: string;
  tt: number | null;
  version: number;
}
export interface TaskDetail extends DecompositionTask { stations: TaskStationLink[] }
interface CreateTaskPayloadBase {
  line_id: string; name: string;
  period_start?: string; period_end?: string; round_type?: string;
  baseline_task_id?: string; station_ids?: string[];
}
export type CreateTaskPayload = CreateTaskPayloadBase & (
  | { project_no_snapshot: string; no_project?: false }
  | { no_project: true; project_no_snapshot?: never }
);

/** 工位实体（后端原样返回；统计字段由前端用线分析/建议接口补齐） */
export interface Station {
  station_id: string; station_code?: string; line_id: string; name: string;
  ct: number | null; tt: number | null; version: number;
  updated_by: string | null; updated_at: string | null;
  created_by: string | null; created_at: string; tenant_id: string;
  /** v3.42 归属人 user_id（ACL 判定 + 同名徽标） */
  owner_user_id?: string | null;
  /** v3.42 归属人展示名（列表接口 enrich；可能缺省） */
  owner_name?: string | null;
  /** v3.43 AI 分解操作区 ROI（归一化 JSON 字符串；null=未标定用内置默认） */
  roi?: string | null;
  /** v3.44 P2-1 ROI 功能区子区（JSON 数组 [{"name","x","y","w","h"}] 相对 ROI；null=HOI 关闭） */
  roi_zones?: string | null;
  /** v3.44 P2-2 SOP 期望步骤序列（JSON 数组 [{"verb","object"}]；null=未配置） */
  sop_steps?: string | null;
}
export interface StationCollaborator {
  user_id: string; display_name: string | null; username: string | null;
  acl_role: 'editor' | 'viewer'; granted_by: string | null; granted_at: string;
}
export interface LineShare {
  line_id: string; grantee_user_id: string; acl_role: 'editor' | 'viewer';
  granted_at: string; display_name: string | null;
}
export interface ShareCandidate { user_id: string; username: string; display_name: string }
export interface StationVersion {
  version: number; element_count: number; ct: number; is_current: boolean; is_sealed: boolean;
  /** 版本线：ai=AI 自动分解结果，manual=人工分解（2026-11-22） */
  line: 'manual' | 'ai';
  /** 线内序号：M-01 / A-01 中的 01 */
  line_no: number;
}
export interface Element {
  element_id: string; tenant_id: string; station_id: string;
  seq: number; start_ms: number; dur_s: number;
  actor_kind?: 'person' | 'machine';
  hand: string; type: string; desc: string; va_class: string;
  outlier_flag: number; outlier_reason: string | null; video_id: string | null;
  rating: number; allowance: number; std_time: number; bol_version: number;
  created_at: string;
  /** v3.47 双线隔离：要素来源溯源。AI 自动分解写入='ai_assisted'，手工分解='manual'。
   *  工作台回写必须原样带回，否则后端会兜底为 manual，导致 AI 成果静默降级。 */
  source?: 'manual' | 'ai_assisted';
  cycle_id?: string | null;
  cycle_action_key?: string | null;
  segment_id?: string | null;
  segment_no?: number;
  segment_name?: string;
  segment_seq?: number;
  template_element_id?: string | null;
  activity_kind?: 'cycle' | 'periodic';
  frequency_qty?: number;
  frequency_unit?: 'piece' | 'cycle';
  machine_desc?: string | null;
  machine_start_ms?: number | null;
  machine_end_ms?: number | null;
  wait_mode?: 'must_attend' | 'free_to_leave' | null;
}
export interface CycleObservation {
  cycle_id: string; tenant_id?: string; task_id: string; station_id: string;
  bol_version: number; cycle_no: number; good_qty: number; start_ms: number; end_ms: number;
  status: 'normal' | 'abnormal' | 'incomplete' | 'variant';
  include_in_stats: number; reason: string | null; cycle_template_id: string | null;
  segment_id?: string | null;
}
export interface WorkSegmentRecord {
  segment_id: string;
  segment_no: number;
  segment_name: string;
  segment_kind: 'per_piece' | 'per_batch';
  video_id: string | null;
  is_required: number | boolean;
  include_in_ct: number | boolean;
  cycles: CycleObservation[];
  elements: Element[];
}
export interface CycleTemplateElement {
  template_element_id: string; cycle_template_id: string; step_no: number;
  cycle_action_key?: string | null;
  offset_ms: number; dur_s: number;
  hand: string; type: string; desc: string; va_class: string;
  rating: number; allowance: number;
}
export interface CycleTemplate {
  cycle_template_id: string; task_id: string; station_id: string; source_bol_version: number;
  template_name: string; template_kind: 'normal' | 'variant'; revision: number;
  same_task: boolean; same_station: boolean; elements: CycleTemplateElement[];
}
export interface CycleMetrics {
  sample_count: number; total_good_qty: number; average_batch_ct: number | null;
  observed_ct_average: number | null; standard_ct_average: number | null;
  sample_stdev: number | null; cv: number | null;
  excluded_outlier_element_count?: number; statistical_outlier_element_count?: number;
  excluded_outlier_duration_s?: number;
}
export interface CycleActionOutlier {
  element_id: string; seq: number; type: string; desc: string;
  segment_id?: string; segment_no?: number; segment_name?: string; segment_seq?: number;
  statistical_outlier_cycle_numbers: number[];
  effective_sample_count: number; eligible_cycle_count: number;
}
export interface CycleTemplateCoverage {
  template_id: string; action_count: number; observed_action_samples: number;
  expected_action_samples: number; coverage_pct: number;
  actions: {
    template_element_id: string; step_no: number; desc: string; type: string;
    effective_sample_count: number; coverage_cycle_count: number; eligible_cycle_count: number;
    coverage_pct: number; missing_cycle_numbers: number[]; outlier_cycle_numbers: number[];
    statistical_outlier_cycle_numbers: number[];
  }[];
}
export interface ValidationIssue {
  code: string; element_seq?: number | null; line?: number; message: string;
}
export interface SubmitResult {
  station_id: string; version: number; ct: number; element_count: number; warnings: ValidationIssue[];
  cycle_metrics?: CycleMetrics | null;
}
export interface ValidateResult {
  ok: boolean; errors: ValidationIssue[]; warnings: ValidationIssue[];
  cycle_metrics?: CycleMetrics | null;
}

export interface Metrics {
  ct: number; tt: number; tt_gap: number; element_count: number; va: number; rnva: number; nva: number;
  va_pct: number; rnva_pct: number; nva_pct: number; outlier_count: number; outlier_s: number;
}
export interface Waste {
  id: string; waste: string; level: 'element' | 'station'; element_ids: string[];
  seqs: number[]; involved_s: number; pct: number; evidence: string;
}
export interface Pending {
  element_id: string; seq: number; type: string; desc: string;
  va_effective: string; va_reason: string; rule_id: string | null;
}
export interface Outlier {
  element_id: string; seq: number; type: string; desc: string; dur_s: number; std_time: number; reason: string;
}
export interface HandBlock { element_id: string; seq: number; desc: string; type: string; va: string; start_ms: number; end_ms: number }
export interface Gap { start_ms: number; end_ms: number; dur_s: number }
export interface Hands { L: HandBlock[]; R: HandBlock[]; B: HandBlock[]; cycle_ms: number; idle: { L: Gap[]; R: Gap[]; both: Gap[] } }
export interface StationAnalysis {
  station: Station; elements: Element[]; metrics: Metrics; wastes: Waste[];
  pending: Pending[]; outliers: Outlier[]; hands: Hands;
  /** v3.67 来源线：all=未过滤（legacy 只读）/ manual / ai_assisted */
  element_source?: 'all' | 'manual' | 'ai_assisted';
  source_counts?: { manual: number; ai_assisted: number };
  cycle_metrics?: CycleMetrics | null;
  template_coverage?: CycleTemplateCoverage | null;
  cycle_action_outliers?: CycleActionOutlier[];
  cycle_action_variations?: {
    cycle_id: string; cycle_no: number; source?: 'manual' | 'ai_assisted'; kind: 'missing' | 'additional' | 'changed';
    representative_seq?: number; sample_seq?: number; analysis_seq?: number;
    segment_id?: string; segment_no?: number; segment_name?: string;
    representative_desc?: string; sample_desc?: string;
  }[];
  task_scope?: { task_id: string | null; task_no: string | null; source: 'explicit' | 'inherited' | 'legacy-fallback' | 'none'; fallback: boolean };
  /**
   * v3.48 动作分析明细（与「Motion analysis_改善建议.xlsx · 动作分析-VA」同构）：
   * 每个生效要素一行——分类/浪费类型/改善方向全部规则口径（waste_triggers + ecrsa_map），
   * LLM 个性化内容在「浪费识别 / AI 建议」模块页呈现，不跨模块合并。
   */
  detail?: MotionDetailRow[];
  rule_versions: { va_rules: number; waste_triggers: number };
}
/** 动作分析明细行（v3.48）：seq/ST/作业内容/分类/浪费类型/改善方向 */
export interface MotionDetailRow {
  element_id: string; seq: number; type: string; desc: string;
  segment_id?: string; segment_no?: number; segment_name?: string; segment_seq?: number;
  va_class: string; std_time: number; is_cycle_variation?: boolean;
  /** 命中该要素的浪费类型名（要素级 + 工位级聚合并集，可多个） */
  waste_types: string[];
  /** ecrsa_map 措施模板（按浪费类型去重，可多个） */
  directions: string[];
}
export interface LineRow {
  seq_no: number; station_id: string; station_code?: string; name: string; version: number;
  ct_s: number; tt_s: number; va_s: number; rnva_s: number; nva_s: number; va_pct: number;
  wait_s: number; operator_ct_s: number; operator_va_s: number; operator_rnva_s: number; operator_nva_s: number; operator_va_pct: number;
  element_count: number; outlier_count: number; waste_count: number; is_bottleneck: boolean;
}
export interface LineAnalysis {
  line_id: string; tt_s: number; station_count: number; balance_rate: number; operator_balance_rate: number; rows: LineRow[];
  bottleneck: { station_id: string; station_code?: string; name: string; ct_s: number; tt_s: number; gap_s: number; va_pct: number; waste_count: number }[];
  totals: { ct_s: number; va_s: number; rnva_s: number; nva_s: number; outlier_count: number };
  element_source?: 'all' | 'manual' | 'ai_assisted';
  task_scope?: { task_id: string | null; task_no: string | null; source: 'explicit' | 'inherited' | 'legacy-fallback' | 'none'; fallback: boolean };
  expected_station_count?: number;
  missing_station_ids?: string[];
  source_station_counts?: { manual: number; ai_assisted: number };
  source_missing_station_ids?: { manual: string[]; ai_assisted: string[] };
  cycle_metrics_by_station?: Record<string, CycleMetrics>;
  cycle_action_variations?: {
    station_id: string; cycle_id: string; cycle_no: number; source?: 'manual' | 'ai_assisted';
    kind: 'missing' | 'additional' | 'changed';
    representative_seq?: number; sample_seq?: number; analysis_seq?: number;
    segment_id?: string; segment_no?: number; segment_name?: string;
    representative_desc?: string; sample_desc?: string;
  }[];
  rule_versions: { va_rules: number; waste_triggers: number; motion_standard: number };
  /** v3.3 产线元数据（t_line + t_tenant enrich；无记录时降级为 lineId/null） */
  line_name?: string; process_type?: string | null; product_type?: string | null;
  product_project?: string | null; region?: string | null; company?: string | null;
}
export interface TaskLineBalanceSuggestion {
  title: string;
  method: 'E' | 'C' | 'R' | 'S' | 'BALANCE';
  problem: string;
  measure: string;
  expected_effect: string;
  risk: string;
  verification: string;
  references: {
    station_id: string;
    station_code: string;
    station_name: string;
    version: number;
    elements: {
      seq: number; type: string; desc: string; va_class: string; std_time: number;
      segment_id?: string | null; segment_no?: number | null; segment_name?: string | null;
      segment_seq?: number | null;
    }[];
  }[];
}
export interface TaskLineBalanceSuggestionResult {
  task_id: string;
  generated_at: string;
  generated_by: 'ai';
  status: 'pending_review';
  model: string;
  balance_rate: number;
  station_count: number;
  expected_station_count: number;
  missing_station_ids: string[];
  discarded_count: number;
  suggestions: TaskLineBalanceSuggestion[];
}

export type LineBalancePlanStatus = 'draft' | 'in_review' | 'published' | 'superseded';
export type LineBalancePlanCategory = 'work' | 'machine' | 'walk' | 'wait';
export type LineBalancePlanWaitMode = 'must_attend' | 'free_to_leave';

export interface LineBalancePlanRecord {
  plan_id: string;
  task_id: string;
  plan_name: string;
  status: LineBalancePlanStatus;
  version_no: number;
  parent_plan_id: string | null;
  source_fingerprint: string;
  takt_s: number | string | null;
  created_by_user_id: string;
  submitted_at: string | null;
  published_at: string | null;
  review_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface LineBalancePlanOperator {
  op_id: string;
  op_code: string;
  seq_no: number;
  label: string | null;
}

export interface LineBalancePlanItem {
  item_id?: string;
  source_derived?: boolean;
  source_actor_kind?: 'person' | 'machine' | null;
  station_operation_mode?: StationOperationMode;
  source_element_id: string | null;
  source_segment_id: string | null;
  source_seq: number | null;
  description: string;
  station_id: string;
  station_code_snapshot?: string;
  station_name_snapshot?: string;
  op_code: string;
  time_category: LineBalancePlanCategory | null;
  source_std_time_s?: number | string;
  standard_time_s: number | string;
  activity_kind: 'cycle' | 'periodic';
  frequency_qty: number | string;
  frequency_unit: 'piece' | 'cycle';
  station_order: number;
  op_order: number;
  parallel_group: string | null;
  wait_mode: LineBalancePlanWaitMode | null;
  walk_from_station_id: string | null;
  walk_to_station_id: string | null;
  operator_required: number | boolean;
}

export interface LineBalancePlanItemRemoval {
  item_id?: string | null;
  source_element_id: string | null;
  source_segment_id: string | null;
  source_seq: number | null;
  description: string;
  station_id: string;
  station_code_snapshot?: string;
  station_name_snapshot?: string;
  op_code: string;
  time_category: LineBalancePlanCategory | null;
  standard_time_s: number;
  source_derived?: boolean;
  reason: string;
}

export interface LineBalancePlanItemRemovalLog extends Omit<LineBalancePlanItemRemoval, 'reason' | 'source_derived'> {
  log_id: string;
  operator: string;
  created_at: string;
  reason: string;
}

export interface LineBalancePlanStation {
  station_id: string;
  station_code: string;
  station_name: string;
  seq_no: number;
  operation_mode: StationOperationMode;
}

export interface LineBalancePlanAnalysisRow {
  station_id?: string;
  station_code?: string;
  station_name?: string;
  op_code?: string;
  label?: string | null;
  ct_s?: number;
  labor_content_s?: number;
  workload_s?: number;
  category_s: Record<LineBalancePlanCategory, number>;
  is_bottleneck: boolean;
}

export interface LineBalancePlanAnalysis {
  station_rows: LineBalancePlanAnalysisRow[];
  operator_rows: LineBalancePlanAnalysisRow[];
  line_bottleneck_s: number;
  takt_s: number | null;
  takt_load_pct: number | null;
  station_balance_rate: number;
  operator_balance_rate: number;
  smoothness_index: number;
  timeline: { item_id: string; start_s: number; end_s: number }[];
  elapsed_s: number;
  issues: { code: string; item_ids: string[]; message: string }[];
}

export interface LineBalancePlanPreview {
  analysis: LineBalancePlanAnalysis;
  source_is_current: boolean;
}

export interface LineBalancePlanBundle {
  plan: LineBalancePlanRecord;
  operators: LineBalancePlanOperator[];
  items: LineBalancePlanItem[];
  dependencies: { dependency_id: string; predecessor_item_id: string; successor_item_id: string }[];
  source_is_current: boolean;
  analysis: LineBalancePlanAnalysis;
  task_owner_user_id: string | null;
  can_edit: boolean;
  can_approve: boolean;
  stations: LineBalancePlanStation[];
}

/* ---------------- 线平衡 AI 提案（LBP-PV1 协议 · D 批评审面板） ---------------- */

export type LineBalanceProposalIntent =
  'reduce_bottleneck' | 'improve_smoothness' | 'meet_takt' | 'minimal_change';

export type LineBalanceProposalOperationType =
  'move_item' | 'move_group' | 'reorder_station' | 'assign_op' | 'merge_items'
  | 'split_item' | 'set_parallel' | 'unset_parallel' | 'remove_item' | 'add_note';

export interface LineBalanceProposalOperation {
  type: LineBalanceProposalOperationType;
  item_key?: string;
  item_keys?: string[];
  station_id?: string;
  ordered_item_keys?: string[];
  op_code?: string;
  label?: string;
  part_count?: number;
  parallel_group?: string;
  reason_text?: string;
  note?: string;
  target?: { station_id: string; op_code: string; station_order: number; op_order: number };
}

export interface LineBalanceProposalDocument {
  proposal_id: string;
  plan_id: string;
  baseline_version_no: number;
  intent: LineBalanceProposalIntent;
  summary: string | null;
  model: string | null;
  prompt_version: string | null;
  operations: LineBalanceProposalOperation[];
  ecrs_notes: { method: 'E' | 'C' | 'R' | 'S'; targets: string[]; why: string }[];
  risks: string[];
}

export interface LineBalanceProposalViolation {
  code: string;
  severity: 'blocking' | 'drop_op' | 'flag';
  item_keys: string[];
  message: string;
}

export interface LineBalanceScorecardDimension {
  score: number;
  weight: number;
  baseline_value: number | null;
  candidate_value: number | null;
}

export interface LineBalanceScorecard {
  total: number;
  reference_total: number;
  passed_gate: boolean;
  gate_codes: string[];
  dimensions: Record<string, LineBalanceScorecardDimension>;
  metrics: {
    bottleneck: { baseline: number; candidate: number; delta: number };
    smoothness: { baseline: number; candidate: number; delta: number };
    balance: { baseline: number; candidate: number; delta: number };
    takt_load_pct: { baseline: number | null; candidate: number | null; delta: number | null };
    changed_item_count: number;
  };
}

export interface LineBalanceAiProposalResult {
  accepted: boolean;
  applied: boolean;
  discarded?: boolean;
  plan_id: string | null;
  source?: 'provided' | 'llm';
  violations: LineBalanceProposalViolation[];
  scorecard: LineBalanceScorecard | null;
  proposal_hash: string;
  proposal?: LineBalanceProposalDocument;
}

export interface LineBalanceAiProposalRequest {
  apply?: boolean;
  discard?: boolean;
  discard_reason?: string;
  intent?: LineBalanceProposalIntent;
  baseline_version_no?: number;
  proposal?: LineBalanceProposalDocument | Record<string, unknown>;
  proposal_hash?: string;
  model?: string;
  prompt_version?: string;
}

/* ---------------- 主数据：项目 / 产线（v3.7 新建分析对象向导） ---------------- */

export interface ProjectVo {
  project_id: string; name: string; customer: string; stage: string;
}
export interface LineLite {
  line_id: string; name: string;
  process_type: string | null; product_type: string | null;
  project_id: string; project_name: string | null;
  station_count: number;
}

/* ---------------- 导航层：租户内产线概览（v3.6） ---------------- */

export interface LineSummaryRow {
  line_id: string; line_name: string;
  process_type: string | null; product_type: string | null; product_project: string | null;
  station_count: number; decomposed_count: number; retested_count: number;
  balance_rate: number; va_pct: number; bottleneck_count: number; imp_pending: number;
  updated_at: string | null;
}
export interface LinesSummary {
  company: string; region: string | null; lines: LineSummaryRow[];
}

/* ---------------- 集团综合驾驶舱（v3.3） ---------------- */

export interface DashboardFilters {
  region?: string; company?: string; process?: string; product_type?: string; project?: string;
  /** 分解任务（同一工位可归属多个生效任务，看板按任务取数；缺省取最新任务） */
  task_id?: string;
}
export interface DashboardLineRow {
  line_id: string; line_name: string; tenant_id: string; company: string; region: string;
  process_type: string; product_type: string; product_project: string;
  station_count: number; balance_rate: number; avg_va_pct: number;
  bottleneck_count: number; imp_pending: number; updated_at: string | null;
}
export interface DashboardKpis {
  region_count: number; company_count: number; line_count: number; station_count: number;
  avg_va_pct: number; avg_balance_rate: number; bottleneck_line_count: number;
  imp_pending: number; imp_done: number; imp_verified: number; est_save_s_total: number;
}
export interface DashboardSummary {
  scope: Record<string, string>;
  kpis: DashboardKpis;
  by_region: { region: string; company_count: number; line_count: number; station_count: number; avg_va_pct: number; imp_pending: number }[];
  by_company: { company: string; region: string; line_count: number; station_count: number; avg_va_pct: number; avg_balance_rate: number; imp_pending: number; imp_verified: number }[];
  by_process: { process_type: string; line_count: number; station_count: number; avg_va_pct: number }[];
  by_product: { product_type: string; line_count: number; station_count: number; avg_va_pct: number }[];
  by_project: { project_type: string; imp_count: number; est_save_s: number; pending: number; done: number; verified: number }[];
  lines: DashboardLineRow[];
  top_bottleneck_lines: DashboardLineRow[];
  due_soon: { imp_id: string; station_id: string; measure: string; project_type: string; est_save_s: number; due: string | null; line_id: string; line_name: string; company: string; region: string }[];
  rule_versions: { va_rules: string; waste_triggers: string };
}

export interface Candidate {
  mapping_id: string | null; waste_type: string; method: string; measure: string; element_ids: string[];
  evidence: string; est_save_s: number; difficulty: number; note?: string; manual?: boolean;
  priority: number; tier: string; raw_priority: number;
}
export interface SuggestResult {
  station_id: string; station_name: string; version: number; ct: number;
  candidates: Candidate[];
  note: string | null; rule_versions: { ecrsa_map: number };
}
export interface Improvement {
  imp_id: string; station_id: string; station_code?: string | null; task_id?: string | null; case_id?: string | null; element_ids: string; waste_type: string; method: string; measure: string;
  /** 建议来源：rule / ai / manual */
  source?: string | null;
  /** 涉及要素的来源线（按 element_ids 反查；混合/缺失为 null） */
  element_source?: 'manual' | 'ai_assisted' | 'mixed' | null;
  bol_version?: number | null;
  est_save_s: number; priority: number; status: string; owner: string | null; due: string | null;
  /** v3.66 P2：闭环管理新增列 */
  actual_measure?: string | null; actual_completed_at?: string | null; actual_save_s?: number | null;
  status_changed_at?: string | null; overdue_notified_at?: string | null;
  before_ct: number | null; after_ct: number | null; created_at: string;
  station_name?: string; line_id?: string;
  /** v3.3 维度字段（/improvements 与 /dashboard/improvements 统一返回） */
  station_version?: number; project_type?: string; line_name?: string | null;
  process_type?: string | null; product_type?: string | null; product_project?: string | null;
  tenant_id?: string; company?: string | null; region?: string | null;
}
export interface AdoptPayload {
  candidates: Candidate[];
  confirmations?: { quality?: { name: string; date?: string }; ergonomics?: { name: string; date?: string } };
}
export interface SuggestionReport {
  header: { station_id: string; station_code?: string; station_name: string; line_id: string; version: number; imp_id: string; generated_at: string; generated_by: string };
  problem: {
    waste_type: string; measure: string;
    involved: { seq: number; type: string; desc: string; std_time: number; va_class: string; source?: string; bol_version?: number }[];
    provenance?: { source?: string | null; element_source?: string | null; bol_version?: number | null; task_id?: string | null };
  };
  benefit: { est_save_s: number; annual_yuan: number | null; before_ct: number | null; after_ct: number | null; calculation_scope: 'task_line_scenario'; formula: string };
  steps: string[]; status: string; signatures: string[];
}

export interface PairRow {
  prev: Element | null; curr: Element | null; quality: 'success' | 'partial' | 'unmatched';
  rule: string; delta_std: number; referenced?: boolean;
}
export interface CompareResult {
  station: { station_id: string; station_code?: string; name: string; line_id: string; tt_s: number };
  /** v3.67：本次对比所属来源线；AI/手工不混合 */
  source_line?: 'manual' | 'ai' | 'mixed';
  available_lines?: {
    line: 'manual' | 'ai'; source: 'manual' | 'ai_assisted'; label: string;
    versions: number[]; count: number; latest_version: number | null;
  }[];
  prev: { version: number; ct: number; metrics: Metrics; element_count: number; line?: 'manual' | 'ai' | 'mixed' };
  curr: { version: number; ct: number; metrics: Metrics; element_count: number; line?: 'manual' | 'ai' | 'mixed' };
  delta_ct: number; pairing_rate: number; pairs: PairRow[]; added: Element[]; removed: Element[];
  warnings: string[];
}
export interface LineScenarioOptions {
  task: {
    task_id: string; task_no: string; name: string; line_id: string;
    project_number: string | null; no_project?: boolean;
  };
  source_line: 'manual' | 'ai';
  source: 'manual' | 'ai_assisted';
  stations: {
    station_id: string;
    station_code: string;
    station_name: string;
    seq_no: number;
    baseline_version: number;
    baseline_origin: 'task' | 'original';
    linked_measures: {
      case_id: string;
      measure: string;
      status: 'pending' | 'accepted' | 'rejected' | 'ignored';
      element_ids: string[];
      actual_completed_at: string | null;
      verified_at: string | null;
      before_ct: number | null;
      after_ct: number | null;
      after_bol_version: number | null;
      element_mappings: CaseElementMappingGroup[] | null;
      attribution_confirmed_by: string | null;
      attribution_confirmed_at: string | null;
    }[];
    available_versions: number[];
  }[];
}
export interface LineScenarioSide {
  ct: number;
  va: number;
  rnva: number;
  nva: number;
}
export interface LineScenarioSummary {
  total_ct_s: number;
  bottleneck_ct_s: number;
  bottlenecks: { station_id: string; station_code: string; station_name: string; ct_s: number }[];
  balance_rate: number;
  va_s: number;
  rnva_s: number;
  nva_s: number;
  va_pct: number;
  rnva_pct: number;
  nva_pct: number;
}
export interface LineScenarioPairSide {
  element_id: string;
  seq: number;
  type: string;
  desc: string;
  std_time: number;
  va_class: string;
}
export interface LineScenarioElementPair {
  prev: LineScenarioPairSide | null;
  curr: LineScenarioPairSide | null;
  quality: 'success' | 'partial' | 'unmatched';
  rule: string;
  delta_std: number;
  referenced: boolean;
}
export interface LineScenarioResult {
  task: LineScenarioOptions['task'];
  source_line: LineScenarioOptions['source_line'];
  source: LineScenarioOptions['source'];
  scenario_kind: 'mixed_retest_and_baseline' | 'fully_retested';
  generated_at: string;
  before: LineScenarioSummary;
  after: LineScenarioSummary;
  delta: {
    work_content_s: number;
    bottleneck_ct_s: number;
    balance_rate_pp: number;
    va_s: number;
    rnva_s: number;
    nva_s: number;
  };
  benefit: {
    saved_s_per_unit: number;
    annual_volume: number;
    volume_year: number;
    annual_saved_hours: number;
    rate_yuan_per_hour: number | null;
    annual_yuan: number | null;
    formula: string;
  } | null;
  coverage: { station_count: number; retested_count: number; reused_count: number; retested_pct: number };
  rows: {
    station_id: string;
    station_code: string;
    station_name: string;
    seq_no: number;
    baseline_version: number;
    baseline_origin: 'task' | 'original';
    after_version: number;
    status: 'retested' | 'reused';
    before: LineScenarioSide;
    after: LineScenarioSide;
    quality: {
      before: { sample_count: number | null; outlier_count: number };
      after: { sample_count: number | null; outlier_count: number };
    };
    delta_ct: number;
    element_comparison: {
      pairing_rate: number;
      pairs: LineScenarioElementPair[];
      added: LineScenarioPairSide[];
      removed: LineScenarioPairSide[];
      warnings: string[];
    } | null;
  }[];
  warnings: string[];
}
export interface CaseElementMappingGroup {
  before_element_ids: string[];
  after_element_ids: string[];
  change_type: 'unchanged' | 'modified' | 'merged' | 'split' | 'removed' | 'added' | 'unmatched';
  reason: string | null;
}
export interface BenefitParamsFactory {
  factory_code: string;
  rate_yuan_per_hour: number | null;
  configured_by?: string | null;
  configured_at?: string | null;
}
export interface BenefitFactoryOption {
  factory_id: number;
  factory_code: string;
  factory_name: string;
}

/* ---------------- 规则库（设置中心，v3.4） ---------------- */

export interface RuleSnapshotEntry { version: string; source: 'db' | 'file' }
export interface RuleSetMeta {
  rule_set_id: string; code: string; version: string; is_active: number;
  created_by: string | null; created_at: string;
}
export interface RuleContent {
  code: string; version: string; source: 'db' | 'file'; content: Record<string, unknown>;
}
export type WasteValidationDisposition = 'reject' | 'review';
export type WasteEcrsAction = 'E' | 'C' | 'R' | 'S';
export interface AiWasteValidationPolicy {
  rv: string;
  thresholds: {
    findingEvidenceMinChars: number;
    anchorMinChars: number;
    issueTextMinChars: number;
    findingsPerTypeMax: number;
    findingsTotalMax: number;
    issuesPerElementMax: number;
    issuesTotalMax: number;
    issueElementsPerProblemRecommendedMax: number;
  };
  issueGranularity: {
    splitDimensions: string[];
  };
  va: {
    allowedEcrs: WasteEcrsAction[];
    actionTerms: Record<'E' | 'C' | 'R', string[]>;
    negationTerms: string[];
    negationWindowChars: number;
  };
  dispositions: Record<'W1.4' | 'W1.5' | 'W1.6' | 'W2.1' | 'W2.2' | 'W3.1' | 'W3.2' | 'W3.4' | 'W3.5', WasteValidationDisposition>;
}
/** 规则代码 → 中文名与用途（前端展示用，与后端 RULE_CODES 对齐） */
export const RULE_META: Record<string, { name: string; desc: string }> = {
  va_rules: { name: 'VA 归类规则', desc: '10 类要素默认 VA/RNVA/NVA + 例外条件（首个命中生效）' },
  waste_triggers: { name: '浪费触发规则', desc: '6 类浪费的要素级/工位级触发条件（DSL 表达式）' },
  ecrsa_map: { name: 'ECRSA 改善映射', desc: '浪费类型 → 改善手法（E/C/R/S/A）→ 措施模板与节省估算' },
  redline_keywords: { name: '红线关键词', desc: '质量/人因红线识别，采纳建议前须人工确认' },
  benefit_params: { name: '收益参数', desc: '只维护工厂小时费率；年节省工时与收益在任务级产线对比计算' },
  motion_standard: { name: '动作分解标准', desc: '一级/二级动作类型 + 描述格式 + 分界标准（起止点）+ 默认增值判定（「动作标准」配置页维护）' },
  motion_economy: { name: '动作经济原则', desc: 'ME1–ME10 编码与措施关键词（用于措施生成与审核必填）' },
  cycle_sample_policy: { name: '循环样本规则', desc: '至少 3 个有效循环；CV 仍展示但不提高门槛，样本不足可由负责人/管理员填写原因覆盖（仅系统管理员可发布）' },
  ai_waste_validation: { name: 'AI 浪费识别校验策略', desc: '证据阈值、VA/ECRS 口径、数量上限与拒绝/人工复核处置' },
};
export interface AdminUserVo {
  userId: string; username: string; displayName: string; email: string | null;
  status: string; mustChangePwd: boolean; roles: string[]; createdAt: string;
  authSource: 'local' | 'oidc'; taskDigestEnabled: boolean;
  /** v3.50 人员档案 + 数据范围 + 方法资质 */
  department: string | null; position: string | null; employeeNo: string | null;
  dataScope: 'own' | 'line' | 'tenant' | 'all';
  certLevel: string | null; certExpiresAt: string | null;
  /** v3.58 资质状态由服务端统一计算（none/valid/expiring/expired），前端不再各算各的 */
  certStatus: 'none' | 'valid' | 'expiring' | 'expired';
}
/** v3.58 人员台账汇总 */
export interface UserSummaryVo {
  byStatus: { status: string; count: number }[];
  byRole: { code: string; count: number }[];
  byDepartment: { department: string; count: number }[];
  certExpiring: number; certExpired: number; missingEmail: number; total: number;
}
export interface AdminRoleVo {
  roleId: string; code: string; name: string; description: string | null;
  isSystem: boolean; permissions: string[]; memberCount: number;
}
/** v3.58 角色成员（角色侧授权：谁持有这个角色） */
export interface RoleMemberVo {
  userId: string; username: string; displayName: string;
  department: string | null; position: string | null; status: string;
}
export interface PermissionItemVo { code: string; name: string; module: string; roles: string[]; }
export interface PermissionGroupVo { module: string; label: string; items: PermissionItemVo[]; }
export interface RbacAuditVo {
  logId: string; action: string; entity: string; entityId: string | null;
  operator: string; operatorId: string | null; before: any; after: any; ip: string; at: string;
}
export interface UserEffectivePermVo {
  userId: string; username: string; displayName: string;
  roles: { code: string; name: string }[];
  byRole: { code: string; name: string; permissions: string[] }[];
  permissions: string[]; dataScope: string;
}
export const DATA_SCOPE_LABEL: Record<string, string> = {
  own: '仅本人', line: '本产线', tenant: '本租户', all: '全集团',
};
export const CERT_LEVEL_LABEL: Record<string, string> = {
  none: '未认证', L1: 'L1 初级', L2: 'L2 独立分析', L3: 'L3 可复核签发',
};
export const RBAC_ACTION_LABEL: Record<string, string> = {
  role_create: '新建角色', role_update: '修改角色', role_permissions: '调整角色权限',
  role_delete: '删除角色', user_create: '建号', user_update: '修改用户',
  user_roles: '调整用户角色', user_bulk_roles: '批量授权', user_approve: '审批通过',
  user_reject: '审批驳回', user_reset_password: '代置口令', user_issue_reset_code: '下发重置码',
  // v3.58
  role_members_add: '角色加入成员', role_members_remove: '角色移除成员',
  user_bulk_by_department: '按部门批量授权',
};
export const CERT_STATUS_LABEL: Record<string, string> = {
  none: '未认证', valid: '有效', expiring: '30 天内到期', expired: '已过期',
};
export interface ResetRequestVo {
  resetId: string; userId: string; username: string; displayName: string; userStatus: string;
  appliedAt: string; expiresAt: string; attempts: number; ip: string;
}
/** 角色字典（与后端 seed.ts ROLES 一致；均属 DEFAULT 租户） */
export const ROLE_OPTIONS: { code: string; name: string }[] = [
  { code: 'sys_admin', name: '系统管理员' },
  { code: 'ie_admin', name: 'IE 主管' },
  { code: 'ie_engineer', name: 'IE 工程师' },
  { code: 'line_leader', name: '产线班长' },
  { code: 'viewer', name: '只读用户' },
];
export const USER_STATUS_LABEL: Record<string, string> = {
  active: '正常', pending: '待审批', rejected: '已驳回', locked: '已锁定', disabled: '已停用',
};

export type AiUsageFeature = 'waste_analysis' | 'improvement_suggestion';
export interface AiUsageQuery {
  from?: string; to?: string; user_id?: string; line_id?: string; station_id?: string;
  feature?: AiUsageFeature | ''; model?: string; group_by?: string;
  sort?: 'total_tokens' | 'prompt_tokens' | 'completion_tokens' | 'api_call_count' | 'batch_count';
  order?: 'asc' | 'desc'; page?: number; page_size?: number;
}
export interface AiUsageTotals {
  batch_count: number; api_call_count: number; success_call_count: number; failed_call_count: number;
  prompt_tokens: number | null; completion_tokens: number | null; total_tokens: number; cached_tokens: number | null;
  legacy_batch_count: number; usage_missing_count: number;
  data_quality: 'complete' | 'partial' | 'legacy_total_only';
}
export interface AiUsageRow extends AiUsageTotals {
  user_id: string | null; line_id: string | null; station_id: string | null;
  feature: AiUsageFeature | null; model: string | null;
  display_name: string | null; username: string | null; station_name: string | null; line_name: string | null;
}
export interface AiUsageSummary {
  range: { from: string | null; to: string | null; timezone: string; to_exclusive: boolean };
  group_by: string[]; totals: AiUsageTotals; rows: AiUsageRow[];
  page: number; page_size: number; total_rows: number; notes: string[];
}

/* ---------------- 改善闭环 Case（阶段 1）类型 ---------------- */
export interface CaseFiveW {
  what?: string; why?: string; where?: string; when?: string; who?: string; how?: string; how_much?: string;
  assessment_status?: 'supported' | 'needs_confirmation';
  evidence?: string;
  action_economy?: { quantity?: string; distance?: string; ease?: string; both_hands?: string };
  improvement_dimensions?: { workplace?: string; body?: string; tools?: string };
  feasibility?: 'A' | 'B' | 'C' | 'D' | 'NA';
  feasibility_basis?: string;
  measure_status?: string;
  _draft?: boolean;
}
export interface ImprovementCaseVo {
  case_id: string; tenant_id: string; task_id: string | null; station_id: string; line_id: string;
  bol_version: number; selected_bol_version: number | null; needs_review: boolean;
  element_source: 'manual' | 'ai_assisted';
  producer: 'rule' | 'ai_suggest' | 'ai_waste' | 'manual';
  source_ref: string | null; rule_versions: string | null; prompt_version: string | null;
  element_ids: string[]; element_seqs: number[]; va_classes: Record<string, string>;
  waste_type: string | null; waste_evidence: string | null; trigger_ids: string | null;
  five_w: CaseFiveW | null;
  ecrs: string | null; motion_economy: string[]; measure: string;
  est_save_s: number; priority: number; tier: string | null; difficulty: number;
  risk_flags: string[]; validation_trace: unknown; scoring_model: string | null;
  status: 'pending' | 'accepted' | 'rejected' | 'ignored';
  reviewed_by: string | null; reviewed_at: string | null;
  reject_code: string | null; reject_reason: string | null; decision_reason: string | null;
  imp_id: string | null; owner: string | null; due: string | null;
  actual_measure: string | null; actual_completed_at: string | null; actual_save_s: number | null;
  verified_by: string | null; verified_at: string | null;
  before_ct: number | null; after_ct: number | null;
  after_bol_version: number | null; element_mappings: CaseElementMappingGroup[] | null;
  attribution_confirmed_by: string | null; attribution_confirmed_at: string | null;
  effect_gap: number | null; effect_ratio: number | null;
  created_at: string; updated_at: string;
}
export interface CaseListResult { station_id: string; items: ImprovementCaseVo[] }
export interface CaseRejectSummary {
  total: number;
  rows: { reject_code: string; waste_type: string | null; ecrs: string | null; count: number }[];
}
export interface SystemFeedbackVo {
  feedback_id: string;
  tenant_id: string;
  created_by_user_id: string;
  created_by_username: string;
  created_by_display_name: string;
  category: 'bug' | 'feature' | 'question' | 'other';
  area: 'workbench' | 'tasks' | 'analysis' | 'exports' | 'ai' | 'master_data' | 'accounts' | 'other';
  status: 'new' | 'triaging' | 'needs_info' | 'planned' | 'in_progress' | 'resolved' | 'closed' | 'duplicate' | 'rejected';
  priority: 'low' | 'normal' | 'high' | 'urgent';
  impact: 'low' | 'medium' | 'high' | 'critical';
  frequency: 'once' | 'intermittent' | 'always' | 'unknown';
  title: string;
  description: string;
  reproduction_steps: string | null;
  expected_behavior: string | null;
  actual_behavior: string | null;
  route_key: string | null;
  browser_info: string | null;
  assigned_to: string | null;
  triage_notes: string | null;
  root_cause: string | null;
  resolution: string | null;
  verification: string | null;
  fix_version: string | null;
  created_at: string;
  updated_at: string;
}
export interface SystemFeedbackAgentExport {
  filename: string;
  content_type: string;
  content: string;
}

/* ---------------- 端点 ---------------- */

export const api = {
  /* 认证 */
  login: (username: string, password: string) =>
    post<LoginResult>('/auth/login', { username, password }),
  logout: (refreshToken: string) => post<{ ok: true }>('/auth/logout', { refreshToken }),
  me: () => get<AuthUserVo>('/auth/me'),
  /** v3.57 登录页开关（OIDC 关闭时只返回本地登录） */
  authConfig: () => get<AuthConfigVo>('/auth/config'),
  /** v3.57 OTK 单次兑换本地登录态（60 秒有效，重复兑换即失效） */
  oidcExchange: (otk: string) => post<LoginResult>('/auth/oidc/token', { otk }),
  /** v3.57 统一身份登录跳转地址（整页跳转，不走 XHR） */
  oidcLoginUrl: () => `${BASE}/auth/oidc/login`,
  changePassword: (oldPassword: string, newPassword: string) =>
    post<{ ok: true }>('/auth/change-password', { oldPassword, newPassword }),
  /** 启动引导：有 refresh token 则刷新并拉当前用户；无 token 或刷新失败 → null */
  bootstrap: async (): Promise<AuthUserVo | null> => {
    if (!getRefreshToken()) return null;
    if (!(await refreshTokens())) return null;
    return api.me();
  },

  /* 工位 */
  stations: (lineId?: string) => get<Station[]>(`/stations${lineId ? `?line_id=${encodeURIComponent(lineId)}` : ''}`),
  station: (id: string, taskId?: string | null) =>
    get<Station>(taskQuery(`/stations/${encodeURIComponent(id)}`, taskId)),
  createStation: (payload: { station_code: string; line_id: string; name: string; tt?: number }, taskId?: string | null) =>
    post<Station>('/stations', taskBody(payload, taskId)),
  updateStation: (id: string, payload: { name?: string; tt?: number; roi?: string | null; roi_zones?: string | null; sop_steps?: string | null }) =>
    patch<Station>(`/stations/${encodeURIComponent(id)}`, payload),
  /** 删除工位（v3.21 主数据维护）：级联删除全部版本要素与改善记录，不可恢复 */
  deleteStation: (id: string) =>
    del<{ station_id: string; deleted: boolean; cascaded: {
      elements: number; improvements: number; cases: number; taskAssociations: number;
      segments: number; analysisSets: number; planItems: number;
    } }>(
      `/stations/${encodeURIComponent(id)}`),
  startRetest: (id: string, taskId?: string | null) =>
    post<Station>(taskQuery(`/stations/${encodeURIComponent(id)}/retest`, taskId), {}),
  cancelRetest: (id: string, taskId?: string | null) =>
    del<Station>(taskQuery(`/stations/${encodeURIComponent(id)}/retest`, taskId)),
  /* v3.42 共享与协作 */
  collaborators: (id: string) => get<StationCollaborator[]>(`/stations/${encodeURIComponent(id)}/collaborators`),
  shareStation: (id: string, userId: string, aclRole: 'editor' | 'viewer') =>
    post(`/stations/${encodeURIComponent(id)}/collaborators`, { user_id: userId, acl_role: aclRole }),
  unshareStation: (id: string, userId: string) =>
    del(`/stations/${encodeURIComponent(id)}/collaborators/${encodeURIComponent(userId)}`),
  shareCandidates: () => get<ShareCandidate[]>('/stations/share-candidates'),
  myLineShares: () => get<LineShare[]>('/stations/line-shares'),
  shareLine: (lineId: string, userId: string, aclRole: 'editor' | 'viewer') =>
    post('/stations/line-shares', { line_id: lineId, user_id: userId, acl_role: aclRole }),
  unshareLine: (lineId: string, userId: string) =>
    del(`/stations/line-shares/${encodeURIComponent(lineId)}/${encodeURIComponent(userId)}`),
  /** Phase 3 #107：可选 task_id = #/diff 跨任务对比按任务取版本；不传时行为不变 */
  stationVersions: (id: string, taskId?: string | null) =>
    get<StationVersion[]>(taskQuery(`/stations/${encodeURIComponent(id)}/versions`, taskId)),

  /* 要素 */
  /** 取要素：version 省略=当前版本；指定则取历史版本（跨循环复用） */
  elements: (id: string, version?: number, taskId?: string | null) => get<{
    station_id: string; version: number; current_version: number; elements: Element[];
    cycles?: CycleObservation[];
    segments?: WorkSegmentRecord[];
    /** 当前版本的线（ai/manual）与线内编号（前端显示 M-01 / A-01） */
    version_line: 'manual' | 'ai'; line_version: number; versions: StationVersion[];
  }>(
    taskQuery(`/stations/${encodeURIComponent(id)}/elements${version ? `?version=${version}` : ''}`, taskId)),
  cycleTemplates: (id: string, taskId?: string | null) =>
    get<CycleTemplate[]>(taskQuery(`/stations/${encodeURIComponent(id)}/elements/templates`, taskId)),
  validateElements: (id: string, payload: SubmitPayload, taskId?: string | null) =>
    post<ValidateResult>(`/stations/${encodeURIComponent(id)}/elements/validate`, taskBody(payload, taskId)),
  submitElements: (id: string, payload: SubmitPayload, taskId?: string | null) =>
    post<SubmitResult>(`/stations/${encodeURIComponent(id)}/elements/submit`, taskBody(payload, taskId)),
  importCsv: (id: string, csv: string, taskId?: string | null) =>
    post<SubmitResult>(`/stations/${encodeURIComponent(id)}/elements/import`, taskBody({ csv }, taskId)),
  /** 导出单工位 CSV（回导模板；接口需认证 → fetch+blob 下载，401 走单航班刷新重放） */
  exportElementsCsv: (id: string, taskId?: string | null) =>
    downloadFile(taskQuery(`/stations/${encodeURIComponent(id)}/elements/export`, taskId), `elements-${id}.csv`),
  /* Phase 2 · 分解任务：一个工作簿 = 一个任务，产线只是任务下拉的筛选器 */
  listTasks: (p: {
    line_id?: string; project_id?: string; station_id?: string; status?: string;
    scope?: 'owned' | 'participating' | 'all'; q?: string; limit?: number; page?: number;
  } = {}) => {
    const qs = new URLSearchParams();
    if (p.line_id) qs.set('line_id', p.line_id);
    if (p.project_id) qs.set('project_id', p.project_id);
    if (p.station_id) qs.set('station_id', p.station_id);
    if (p.status) qs.set('status', p.status);
    if (p.scope) qs.set('scope', p.scope);
    if (p.q) qs.set('q', p.q);
    if (p.limit) qs.set('limit', String(p.limit));
    if (p.page) qs.set('page', String(p.page));
    return get<{ items: DecompositionTask[] }>(`/tasks${qs.size ? `?${qs}` : ''}`);
  },
  myWorkbench: (p: { scope: 'owned' | 'participating' | 'all'; q?: string; page?: number; limit?: number }) => {
    const qs = new URLSearchParams({ scope: p.scope });
    if (p.q?.trim()) qs.set('q', p.q.trim());
    if (p.page) qs.set('page', String(p.page));
    if (p.limit) qs.set('limit', String(p.limit));
    return get<WorkbenchResponse>(`/tasks/workbench?${qs.toString()}`);
  },
  workbenchDigestPreference: () => get<WorkbenchDigestPreference>('/me/workbench/digest'),
  setWorkbenchDigestPreference: (enabled: boolean) =>
    patch<WorkbenchDigestPreference>('/me/workbench/digest', { enabled }),
  taskDetail: (id: string) => get<TaskDetail>(`/tasks/${encodeURIComponent(id)}`, { cache: 'no-store' }),
  lineBalancePlans: (taskId: string) =>
    get<{ items: LineBalancePlanRecord[] }>(`/tasks/${encodeURIComponent(taskId)}/line-balance-plans`),
  lineBalancePlan: (taskId: string, planId: string) =>
    get<LineBalancePlanBundle>(`/tasks/${encodeURIComponent(taskId)}/line-balance-plans/${encodeURIComponent(planId)}`),
  lineBalancePlanItemRemovals: (taskId: string, planId: string, q = '', page = 1) => {
    const params = new URLSearchParams({ page: String(page) });
    if (q.trim()) params.set('q', q.trim());
    return get<{ items: LineBalancePlanItemRemovalLog[]; total: number; page: number; page_size: number }>(
      `/tasks/${encodeURIComponent(taskId)}/line-balance-plans/${encodeURIComponent(planId)}/item-removals?${params.toString()}`,
    );
  },
  deleteLineBalancePlan: (taskId: string, planId: string) =>
    del<{ plan_id: string; deleted: true }>(
      `/tasks/${encodeURIComponent(taskId)}/line-balance-plans/${encodeURIComponent(planId)}`),
  previewLineBalancePlan: (
    taskId: string,
    planId: string,
    payload: {
      takt_s: number | null;
      operators: { op_code: string; seq_no: number; label: string | null }[];
      items: LineBalancePlanItem[];
    },
  ) => post<LineBalancePlanPreview>(
    `/tasks/${encodeURIComponent(taskId)}/line-balance-plans/${encodeURIComponent(planId)}/preview`, payload),
  createLineBalancePlan: (taskId: string, plan_name?: string) =>
    post<LineBalancePlanBundle>(`/tasks/${encodeURIComponent(taskId)}/line-balance-plans`, { plan_name }),
  saveLineBalancePlan: (
    taskId: string,
    planId: string,
    payload: {
      plan_name: string;
      takt_s: number | null;
      operators: { op_code: string; seq_no: number; label: string | null }[];
      items: LineBalancePlanItem[];
      removed_items?: LineBalancePlanItemRemoval[];
    },
  ) => patch<LineBalancePlanBundle>(
    `/tasks/${encodeURIComponent(taskId)}/line-balance-plans/${encodeURIComponent(planId)}`, payload),
  cloneLineBalancePlan: (taskId: string, planId: string) =>
    post<LineBalancePlanBundle>(
      `/tasks/${encodeURIComponent(taskId)}/line-balance-plans/${encodeURIComponent(planId)}/clone`, {}),
  submitLineBalancePlan: (taskId: string, planId: string) =>
    post<LineBalancePlanBundle>(
      `/tasks/${encodeURIComponent(taskId)}/line-balance-plans/${encodeURIComponent(planId)}/submit`, {}),
  publishLineBalancePlan: (taskId: string, planId: string) =>
    post<LineBalancePlanBundle>(
      `/tasks/${encodeURIComponent(taskId)}/line-balance-plans/${encodeURIComponent(planId)}/publish`, {}),
  rejectLineBalancePlan: (taskId: string, planId: string, review_note: string) =>
    post<LineBalancePlanBundle>(
      `/tasks/${encodeURIComponent(taskId)}/line-balance-plans/${encodeURIComponent(planId)}/reject`, { review_note }),
  aiProposeLineBalancePlan: (taskId: string, planId: string, payload: LineBalanceAiProposalRequest) =>
    post<LineBalanceAiProposalResult>(
      `/tasks/${encodeURIComponent(taskId)}/line-balance-plans/${encodeURIComponent(planId)}/ai-proposals`, payload),
  generateTaskLineBalanceSuggestions: (id: string) =>
    post<TaskLineBalanceSuggestionResult>(
      `/tasks/${encodeURIComponent(id)}/line-balance/suggestions`, {}),
  taskMembers: (id: string) => get<{ items: TaskMember[] }>(`/tasks/${encodeURIComponent(id)}/members`),
  taskMemberCandidates: (id: string, q?: string) => {
    const qs = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return get<{ items: TaskMemberCandidate[] }>(`/tasks/${encodeURIComponent(id)}/members/candidates${qs}`);
  },
  addTaskMember: (id: string, user_id: string, member_role: 'viewer' | 'operator') =>
    post<{ task_id: string; user_id: string; member_role: string; status: string }>(
      `/tasks/${encodeURIComponent(id)}/members`, { user_id, member_role }),
  updateTaskMemberRole: (id: string, userId: string, member_role: 'viewer' | 'operator') =>
    patch<{ task_id: string; user_id: string; member_role: string }>(
      `/tasks/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, { member_role }),
  removeTaskMember: (id: string, userId: string) =>
    del<{ task_id: string; user_id: string; status: string }>(
      `/tasks/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`),
  transferTaskOwner: (id: string, owner_user_id: string) =>
    patch<TaskDetail>(`/tasks/${encodeURIComponent(id)}/owner`, { owner_user_id }),
  createTask: (p: CreateTaskPayload) => post<TaskDetail>('/tasks', p),
  taskStationCandidates: (lineId: string, taskId?: string | null) =>
    get<TaskStationCandidate[]>(taskQuery(
      `/tasks/station-candidates?line_id=${encodeURIComponent(lineId)}`,
      taskId,
    )),
  startTask: (id: string) => post<TaskDetail>(`/tasks/${encodeURIComponent(id)}/start`, {}),
  completeTask: (id: string) => post<TaskDetail>(`/tasks/${encodeURIComponent(id)}/complete`, {}),
  archiveTask: (id: string) => post<TaskDetail>(`/tasks/${encodeURIComponent(id)}/archive`, {}),
  deleteTask: (id: string) => del<{ task_id: string; deleted: boolean }>(`/tasks/${encodeURIComponent(id)}`),
  addTaskStations: (id: string, station_ids: string[]) =>
    post<{ added: number; total: number }>(`/tasks/${encodeURIComponent(id)}/stations`, { station_ids }),
  removeTaskStation: (id: string, stationId: string) =>
    del<{ task_id: string; station_id: string; removed: boolean }>(
      `/tasks/${encodeURIComponent(id)}/stations/${encodeURIComponent(stationId)}`),
  withdrawTaskStation: (id: string, stationId: string, reason: string) =>
    post<{ task_id: string; station_id: string; membership_status: 'withdrawn'; withdrawn_at: string }>(
      `/tasks/${encodeURIComponent(id)}/stations/${encodeURIComponent(stationId)}/withdraw`, { reason }),
  cloneTaskElements: (id: string, from_task_id: string) =>
    post<{ copied: number; skipped: number; task_id: string }>(
      `/tasks/${encodeURIComponent(id)}/clone-elements`, { from_task_id }),
  selectTaskAnalysisVersion: (taskId: string, stationId: string, bolVersion: number, elementSource?: 'manual' | 'ai_assisted') =>
    post<{ task_id: string; station_id: string; bol_version: number; element_source: string; ct: number }>(
      `/tasks/${encodeURIComponent(taskId)}/stations/${encodeURIComponent(stationId)}/analysis-version`,
      { bol_version: bolVersion, ...(elementSource ? { element_source: elementSource } : {}) }),
  updateTaskStationOperationMode: (
    taskId: string,
    stationId: string,
    bolVersion: number,
    operationMode: StationOperationMode,
  ) => patch<{
    task_id: string; station_id: string; bol_version: number;
    operation_mode: StationOperationMode; ct: number;
  }>(`/tasks/${encodeURIComponent(taskId)}/stations/${encodeURIComponent(stationId)}/operation-mode`, {
    bol_version: bolVersion,
    operation_mode: operationMode,
  }),

  /**
   * 批量导出 XLSX（v3.61 → Phase 2）：指定 task_id 时按任务锁定版本导出，
   * 未指定为按产线兼容模式。服务端按可见范围二次过滤；04 表在无 analysis:read 时自动降级不生成。
   */
  exportBatchXlsx: (p: {
    line_id: string; task_id?: string | null; stations?: string[]; focus_top?: number;
    include_outliers?: boolean; include_undecomposed?: boolean; with_focus?: boolean;
  }, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ line_id: p.line_id });
    if (p.task_id) qs.set('task_id', p.task_id);
    if (p.stations?.length) qs.set('stations', p.stations.join(','));
    if (p.focus_top !== undefined) qs.set('focus_top', String(p.focus_top));
    if (p.include_outliers !== undefined) qs.set('include_outliers', p.include_outliers ? '1' : '0');
    if (p.include_undecomposed !== undefined) qs.set('include_undecomposed', p.include_undecomposed ? '1' : '0');
    if (p.with_focus !== undefined) qs.set('with_focus', p.with_focus ? '1' : '0');
    const d = new Date();
    const z = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`;
    const safe = p.line_id.replace(/[^A-Za-z0-9_-]/g, '_');
    // 文件名以服务端 Content-Disposition 为准（含任务号 + 时间段）；本地名仅作兜底
    return downloadFile(`/export/batch.xlsx?${qs.toString()}`, `VA分析_${safe}_${stamp}.xlsx`, signal, true);
  },
  exportVaAnalysisXlsx: (p: { task_id: string; stations?: string[] }, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ task_id: p.task_id });
    if (p.stations?.length) qs.set('stations', p.stations.join(','));
    return downloadFile(`/export/va-analysis.xlsx?${qs.toString()}`, '增值非增值分析表.xlsx', signal, true);
  },
  /** 公司动作分析表(LCA)：每个选中工位一张工作表，右侧为改善后动作与预计节省时间 */
  exportLcaAnalysisXlsx: (p: { task_id: string; stations?: string[] }, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ task_id: p.task_id });
    if (p.stations?.length) qs.set('stations', p.stations.join(','));
    return downloadFile(`/export/lca-analysis.xlsx?${qs.toString()}`, '动作分析表(LCA).xlsx', signal, true);
  },
  /** Company BOL summary filled from the selected task's locked manual elements. */
  exportBolCurrentXlsx: (p: { task_id: string; stations?: string[] }, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ task_id: p.task_id });
    if (p.stations?.length) qs.set('stations', p.stations.join(','));
    return downloadFile(`/export/bol-current.xlsx?${qs.toString()}`, 'BOL汇总表.xlsx', signal, true);
  },
  /** 单一标准循环独立导出：基准动作 + 周期作业一张 sheet（多循环已聚合为单一代表循环） */
  exportStandardCycleXlsx: (p: { line_id: string; task_id?: string | null; stations?: string[] }, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ line_id: p.line_id });
    if (p.task_id) qs.set('task_id', p.task_id);
    if (p.stations?.length) qs.set('stations', p.stations.join(','));
    return downloadFile(`/export/standard-cycle.xlsx?${qs.toString()}`, '标准循环.xlsx', signal, true);
  },
  /** v3.62 留档：历史导出列表（本人 ∪ 全权角色可见；每行含统计与复下载状态） */
  listBatchExportRecords: (limit = 10) =>
    get<{ items: BatchExportRecord[] }>(`/export/batch/records?limit=${limit}`),
  /** v3.62 留档：复下载当时的快照文件（不重新计算；文件被清理时服务端 404） */
  downloadBatchExportRecord: (id: string, filename: string) =>
    downloadFile(`/export/batch/records/${encodeURIComponent(id)}/file`, filename),
  vaOverride: (stationId: string, elementId: string, payload: { va_class: string; reason: string }, taskId?: string | null) =>
    patch<{ element_id: string; va_class: string; desc: string; ct: number }>(
      `/stations/${encodeURIComponent(stationId)}/elements/${encodeURIComponent(elementId)}/va-class`, taskBody(payload, taskId)),
  vaConfirm: (stationId: string, elementId: string, payload: { va_class?: string }, taskId?: string | null) =>
    post<{ element_id: string; va_class: string; desc: string; ct: number }>(
      `/stations/${encodeURIComponent(stationId)}/elements/${encodeURIComponent(elementId)}/va-confirm`, taskBody(payload, taskId)),

  /* 分析 */
  analysis: (id: string, taskId?: string | null, source?: 'manual' | 'ai_assisted') =>
    get<StationAnalysis>(withSource(taskQuery(`/stations/${encodeURIComponent(id)}/analysis`, taskId), source)),
  lineAnalysis: (lineId: string, taskId?: string | null, source?: 'manual' | 'ai_assisted') =>
    get<LineAnalysis>(withSource(taskQuery(`/lines/${encodeURIComponent(lineId)}/analysis`, taskId), source)),
  /** v3.53 AI 诊断：基于分析结果生成根因诊断 + 改善方向（纯文案，待审态） */
  diagnose: (id: string, taskId?: string | null, source?: 'manual' | 'ai_assisted') =>
    post<{ report: string; status: string; generated_by: string; model: string }>(
      withSource(taskQuery(`/stations/${encodeURIComponent(id)}/analysis/diagnose`, taskId), source)),
  /** 导航树数据源：本租户全部产线的名称 + 一条状态（station:read） */
  linesSummary: () => get<LinesSummary>('/lines/summary'),

  /* 主数据：项目与产线（新建分析对象向导先建线/选项目，再建工位） */
  projects: () => get<ProjectVo[]>('/projects'),
  createProject: (payload: { project_id: string; name: string; customer?: string; stage?: string }) =>
    post<ProjectVo & { existed: boolean }>('/projects', payload),
  updateProject: (id: string, payload: { name?: string; customer?: string; stage?: string }) =>
    patch<ProjectVo>(`/projects/${encodeURIComponent(id)}`, payload),
  /** 删除项目（软删除；仍被产线关联时 400，提示先解除关联） */
  deleteProject: (id: string) => del<{ project_id: string; deleted: boolean }>(`/projects/${encodeURIComponent(id)}`),
  lines: () => get<LineLite[]>('/lines'),
  createLine: (payload: { line_id: string; name: string; process_type?: string; product_type?: string; project_id?: string }) =>
    post<{ line_id: string; name: string; existed: boolean }>('/lines', payload),
  patchLine: (lineId: string, payload: { name?: string; process_type?: string; product_type?: string; project_id?: string }) =>
    patch<{ line_id: string; name: string }>(`/lines/${encodeURIComponent(lineId)}`, payload),
  /** 删除产线（有工位时 400，提示先删/迁走工位） */
  deleteLine: (lineId: string) => del<{ line_id: string; deleted: boolean }>(`/lines/${encodeURIComponent(lineId)}`),

  /* 公司（租户）信息（v3.21 主数据维护页；写权限仅管理员） */
  tenant: () => get<{ tenant_id: string; code: string; name: string; region: string; status: string }>('/tenant'),
  patchTenant: (payload: { name?: string; region?: string }) =>
    patch<{ tenant_id: string; name: string; region: string }>('/tenant', payload),

  /* CMC 产能系统（v3.21：基础信息唯一数据源，跨库实时只读；本地零维护） */
  cmc: {
    factories: () => get<{ cmc_factory_id: number; code: string; name: string; region: string | null }[]>('/cmc/factories'),
    lines: (factoryId?: number) =>
      get<{ cmc_line_id: number; factory_id: number; code: string; name: string; process_type: string; process_type_raw: string | null; line_type: string | null; factory_code: string; factory_name: string; project_count: number }[]>(
        `/cmc/lines${factoryId !== undefined ? `?factory_id=${factoryId}` : ''}`),
    lineProjects: (cmcLineId: number) =>
      get<{ program_number: string; name: string; customer: string | null; phase: string | null; product_group: string | null; ct_standard: number | null; allocation_ratio: number | null }[]>(
        `/cmc/lines/${cmcLineId}/projects`),
  },
  /** 自 CMC 创建分析工位：业务编码可按产线重复；station_id 由服务端生成内部 ID */
  createStationFromCmc: (payload: { cmc_line_id: number; station_code?: string; program_number?: string; name: string; tt?: number }, taskId?: string | null) =>
    post<Station & { program_number: string | null; cmc_line_id: number | null }>('/stations/from-cmc', taskBody(payload, taskId)),

  /* 建议 */
  suggest: (id: string, source?: 'manual' | 'ai_assisted') => post<SuggestResult>(
    withSource(taskQuery(`/stations/${encodeURIComponent(id)}/suggestions/generate`, getCurrentTaskId()), source)),
  adopt: (id: string, payload: AdoptPayload) =>
    post<{ station_id: string; created: number; imp_ids: string[] }>(
      taskQuery(`/stations/${encodeURIComponent(id)}/suggestions/adopt`, getCurrentTaskId()), payload),
  improvements: (query: { line_id?: string; station_id?: string; status?: string; project_type?: string; process?: string; product_type?: string } = {}) => {
    const qs = new URLSearchParams(
      Object.entries(query).filter(([, v]) => Boolean(v)) as [string, string][],
    ).toString();
    return get<{ improvements: Improvement[] }>(
      taskQuery(`/improvements${qs ? `?${qs}` : ''}`, getCurrentTaskId()));
  },
  updateImprovementStatus: (impId: string, status: string) =>
    patch<Improvement>(
      taskQuery(`/improvements/${encodeURIComponent(impId)}/status`, getCurrentTaskId()), { status }),
  /** v3.66 P2：编辑改善任务（责任人/截止/实际措施/状态） */
  updateImprovement: (impId: string, fields: { owner?: string; due?: string; actual_measure?: string; status?: string }) =>
    patch<Improvement>(
      taskQuery(`/improvements/${encodeURIComponent(impId)}`, getCurrentTaskId()), fields),
  improvementReport: (impId: string) => get<SuggestionReport>(`/improvements/${encodeURIComponent(impId)}/report`),

  /* AI 改善建议模块（规格书 §4；权限 suggestion:generate / ai:governance / user:write） */
  ai: {
    usage: (query: AiUsageQuery = {}) => {
      const entries = Object.entries(query).filter(([, value]) => value !== '' && value !== undefined && value !== null);
      const qs = new URLSearchParams(entries.map(([key, value]) => [key, String(value)])).toString();
      return get<AiUsageSummary>(`/ai/usage/summary${qs ? `?${qs}` : ''}`);
    },
    /** AI 服务状态只读（ai:governance 或 user:read） */
    config: () => get<AiConfigVo>('/ai-suggestions/config'),
    /** 建议列表（batches 数组倒序 + suggestions）。
     *  v3.46：source 可选（mixed=全量 legacy 口径 / manual=手工分解线 / ai_assisted=AI 分解线）；
     *  都不传则无 `?`，与 legacy 请求逐字节一致 */
    list: (stationId: string, version?: number, source?: AiSuggestElementSource) => {
      const q: string[] = [];
      if (version) q.push(`version=${version}`);
      if (source) q.push(`source=${source}`);
      const qs = q.length > 0 ? `?${q.join('&')}` : '';
      return get<AiSuggestionsResult>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/ai-suggestions${qs}`, getCurrentTaskId()));
    },
    /** 触发生成：done/done_empty 幂等 200（idempotent_hit=true）；pending/running→409；配额尽→429；failed→重开。
     *  成功响应为扁平结构——页面刷新统一走 list()，本响应只用于 409/429/成功提示判定。
     *  v3.46：source 可选；mixed/缺省不拼 query（legacy 请求逐字节不变） */
    generate: (stationId: string, source?: AiSuggestElementSource) =>
      post<AiGenerateResult>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/ai-suggestions/generate${source && source !== 'mixed' ? `?source=${source}` : ''}`,
        getCurrentTaskId())),
    /** 采纳：422 REDLINE_CONFIRM_REQUIRED 时需带 confirmations 重试（quality/ergonomics 两类红线） */
    adopt: (suggestionId: string, confirmations?: { quality?: { name: string; date?: string }; ergonomics?: { name: string; date?: string } }) =>
      post<AiAdoptResult>(taskQuery(`/ai-suggestions/${encodeURIComponent(suggestionId)}/adopt`, getCurrentTaskId()),
        confirmations ? { confirmations } : undefined),
    /** 否决（可选 reason ≤256 字；reasonCode R1–R8 结构化原因） */
    reject: (suggestionId: string, reason?: string, reasonCode?: string) =>
      post<{ suggestion_id: string; status: string }>(
        `/ai-suggestions/${encodeURIComponent(suggestionId)}/reject`,
        {
          ...(reason ? { reason } : {}),
          ...(reasonCode ? { reason_code: reasonCode } : {}),
        }),
    /** 自定义字典 CRUD（ai:governance） */
    dict: {
      list: () => get<{ items: AiCustomDictVo[] }>('/ai-custom-dict'),
      create: (payload: {
        dict_type: 'waste_type' | 'measure_type'; code: string; name: string;
        va_class?: string; method_hint?: string; action_class?: string; alias_of?: string;
      }) => post<AiCustomDictVo>('/ai-custom-dict', payload),
      remove: (dictId: string) => del<{ dict_id: string; deleted: boolean }>(`/ai-custom-dict/${encodeURIComponent(dictId)}`),
    },
    /** 配额管理（user:write；0 禁用 / -1 无限 / N 次） */
    quota: {
      get: (userId: string) => get<AiQuotaVo>(`/users/${encodeURIComponent(userId)}/ai-quota`),
      put: (userId: string, ai_quota: number) =>
        put<AiQuotaVo>(`/users/${encodeURIComponent(userId)}/ai-quota`, { ai_quota }),
    },
    /** LLM 网关配置（v3.31）：读=user:write 或 ai:governance（api_key 只回脱敏）；写=user:write */
    llmConfig: {
      get: () => get<AiLlmConfigVo>('/ai-suggestions/llm-config'),
      put: (payload: { enabled?: boolean; base_url?: string; api_key?: string; model?: string }) =>
        put<AiLlmConfigVo>('/ai-suggestions/llm-config', payload),
      /** 连接测试（v3.32）：零 token 探活 + 1 token 验证；表单值 dry-run 不落库；v3.40 支持按 profile_id 测 */
      test: (payload: { profile_id?: string; base_url?: string; api_key?: string; model?: string }) =>
        post<AiLlmTestVo>('/ai-suggestions/llm-config/test', payload),
      /** AI 功能端到端自测（v3.33）：真实 LLM→解析→三轮校验→计算全链；样例工位不落库不扣配额 */
      e2eTest: (payload: { profile_id?: string; base_url?: string; api_key?: string; model?: string }) =>
        post<AiLlmE2eVo>('/ai-suggestions/llm-config/e2e-test', payload),
    },
    /** 连接配置 profiles（v3.40：多配置单活，「启用」即切换生效连接；user:write） */
    llmProfiles: {
      list: () => get<LlmProfileVo[]>('/ai-suggestions/llm-profiles'),
      create: (payload: { name: string; base_url: string; api_key?: string; model: string }) =>
        post<LlmProfileVo>('/ai-suggestions/llm-profiles', payload),
      update: (id: string, payload: { name?: string; base_url?: string; api_key?: string; model?: string }) =>
        put<LlmProfileVo>(`/ai-suggestions/llm-profiles/${encodeURIComponent(id)}`, payload),
      activate: (id: string) =>
        put<LlmProfileVo>(`/ai-suggestions/llm-profiles/${encodeURIComponent(id)}/activate`, {}),
      remove: (id: string) =>
        del<{ profile_id: string; deleted: boolean }>(`/ai-suggestions/llm-profiles/${encodeURIComponent(id)}`),
    },
  },

  /* P3-9 浪费识别+改善问题清单（v3.45 双来源线；与 ai-suggest 相互独立——用户边界铁律） */
  aiWaste: {
    /** 最新批次视图（findings + issues + 批次元信息 + ct/summary；无批 → batch=null）。
     *  source 可选：不传 = 旧行为（服务端默认 ai_assisted 线，逐字节不变）。 */
    latest: (stationId: string, source?: AiWasteElementSource) =>
      get<AiWasteLatestResult>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/ai-waste/latest${source ? `?source=${source}` : ''}`, getCurrentTaskId()),
      { cache: 'no-store' }),
    /** 批次历史（只读溯源；source 可选，缺省 ai_assisted 线） */
    batches: (stationId: string, source?: AiWasteElementSource) =>
      get<AiWasteBatchesResult>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/ai-waste/batches${source ? `?source=${source}` : ''}`, getCurrentTaskId())),
    /** 识别生成·AI 分解线：默认幂等；force=true 显式新建分析批次 */
    generate: (stationId: string, force = false) =>
      post<AiWasteLatestResult>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/ai-waste/generate${force ? '?force=true' : ''}`, getCurrentTaskId())),
    /** 识别生成·手工分解线（v3.45）：基于已提交 manual 要素；force=true 显式新建分析批次 */
    generateManual: (stationId: string, force = false) =>
      post<AiWasteLatestResult>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/ai-waste/generate-manual${force ? '?force=true' : ''}`, getCurrentTaskId())),
    /** 人工复核：确认问题成立只记录“已复核”，不创建改善项；不成立则忽略 */
    review: (
      issueId: string,
      verdict: 'confirmed' | 'rejected',
      input: { reason_code?: AiWasteReviewReasonCode },
    ) =>
      post<AiWasteIssue>(taskQuery(
        `/ai-waste/issues/${encodeURIComponent(issueId)}/review`, getCurrentTaskId()), { verdict, ...input }),
    /** 问题条目转入改善：单独复制进 t_improvement（source=ai）或忽略 */
    settle: (issueId: string, status: '已确认' | '已忽略') =>
      post<AiWasteIssue>(taskQuery(
        `/ai-waste/issues/${encodeURIComponent(issueId)}/settle`, getCurrentTaskId()), { status }),

    /* —— v3.51：人工录入与改善知识库 —— */

    /** 合并清单（按工位唯一索引查询；AI 关停亦可查历史批次 + 人工条目） */
    items: (stationId: string, opts?: { origin?: 'ai' | 'manual' | 'all'; scope?: 'latest' | 'all'; source?: AiWasteElementSource }) => {
      const qs = new URLSearchParams();
      if (opts?.origin) qs.set('origin', opts.origin);
      if (opts?.scope) qs.set('scope', opts.scope);
      if (opts?.source) qs.set('source', opts.source);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return get<AiWasteItemsResult>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/ai-waste/items${suffix}`, getCurrentTaskId()),
      { cache: 'no-store' });
    },
    analysisSets: (stationId: string, source?: AiWasteElementSource) =>
      get<AiWasteAnalysisSetsResult>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/ai-waste/analysis-sets${source ? `?source=${source}` : ''}`,
        getCurrentTaskId())),
    createAnalysisSet: (stationId: string, source: AiWasteElementSource, title?: string) =>
      post<AiWasteAnalysisSet>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/ai-waste/analysis-sets${source ? `?source=${source}` : ''}`,
        getCurrentTaskId()), title ? { title } : {}),
    analysisSetDetails: (stationId: string, setId: string) =>
      get<AiWasteAnalysisSetDetails>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/ai-waste/analysis-sets/${encodeURIComponent(setId)}`,
        getCurrentTaskId())),
    decideAnalysisSetItem: (
      stationId: string,
      setId: string,
      payload: {
        action: 'include' | 'exclude' | 'merge';
        source_type: 'finding' | 'issue';
        source_id: string;
        canonical_item_id?: string;
        note?: string;
      },
    ) => post<AiWasteAnalysisSetDetails>(taskQuery(
      `/stations/${encodeURIComponent(stationId)}/ai-waste/analysis-sets/${encodeURIComponent(setId)}/items`,
      getCurrentTaskId()), payload),
    finalizeAnalysisSet: (stationId: string, setId: string) =>
      post<AiWasteAnalysisSetDetails>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/ai-waste/analysis-sets/${encodeURIComponent(setId)}/finalize`,
        getCurrentTaskId()), {}),
    /** 人工录入·浪费点（数字服务端算） */
    createFinding: (stationId: string, payload: { waste_type: string; evidence: string; element_seqs?: number[] }) =>
      post<AiWasteFinding>(taskQuery(`/stations/${encodeURIComponent(stationId)}/ai-waste/manual/findings`), payload),
    updateFinding: (id: string, payload: { waste_type?: string; evidence?: string; element_seqs?: number[] }) =>
      patch<AiWasteFinding>(taskQuery(`/ai-waste/findings/${encodeURIComponent(id)}`), payload),
    deleteFinding: (id: string) => del<{ finding_id: string; deleted: boolean }>(taskQuery(`/ai-waste/findings/${encodeURIComponent(id)}`)),
    /** 人工录入·改善措施 */
    createIssue: (stationId: string, payload: {
      waste_type: string; problem: string; ecrs: string; suggestion: string;
      element_seqs?: number[]; est_save_s?: number;
    }) => post<AiWasteIssue>(taskQuery(`/stations/${encodeURIComponent(stationId)}/ai-waste/manual/issues`), payload),
    updateIssue: (id: string, payload: {
      waste_type?: string; problem?: string; ecrs?: string; suggestion?: string;
      element_seqs?: number[]; est_save_s?: number;
    }) => patch<AiWasteIssue>(taskQuery(`/ai-waste/issues/${encodeURIComponent(id)}`), payload),
    deleteIssue: (id: string) => del<{ issue_id: string; deleted: boolean }>(taskQuery(`/ai-waste/issues/${encodeURIComponent(id)}`)),
    /** 手动整理进知识库（幂等） */
    archiveKb: (stationId: string, payload?: { kinds?: string[]; include_ai_confirmed?: boolean; general?: boolean }) =>
      post<{ station_id: string; created: number; updated: number; skipped: number }>(
        taskQuery(`/stations/${encodeURIComponent(stationId)}/ai-waste/kb/archive`), payload ?? {}),
    /** 知识库查询（?station_id= 时含跨工位通用条目） */
    listKb: (opts?: { station_id?: string; waste_type?: string; kind?: string; status?: string; q?: string; limit?: number }) => {
      const qs = new URLSearchParams(
        Object.entries(opts ?? {}).filter(([, v]) => v !== undefined && v !== '') as [string, string][],
      ).toString();
      return get<{ items: AiWasteKbItem[]; total: number }>(`/ai-waste/kb${qs ? `?${qs}` : ''}`);
    },
    updateKb: (id: string, payload: { status?: 'active' | 'archived'; waste_type?: string; problem?: string; suggestion?: string; evidence?: string; ecrs?: string; general?: boolean }) =>
      patch<AiWasteKbItem>(`/ai-waste/kb/${encodeURIComponent(id)}`, payload),
    deleteKb: (id: string) => del<{ kb_id: string; deleted: boolean }>(`/ai-waste/kb/${encodeURIComponent(id)}`),
  },

  /* 改善闭环 Case（阶段 1）：三条生产者 → 统一 Case → 审核/实施/实际节省 */
  cases: {
    list: (stationId: string, q: { element_source?: string; status?: string; producer?: string; limit?: number } = {}) => {
      const qs = new URLSearchParams(
        Object.entries(q).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]),
      ).toString();
      return get<CaseListResult>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/cases${qs ? `?${qs}` : ''}`, getCurrentTaskId()));
    },
    detail: (caseId: string) => get<ImprovementCaseVo>(`/improvement-cases/${encodeURIComponent(caseId)}`),
    create: (stationId: string, payload: Record<string, unknown>) =>
      post<ImprovementCaseVo>(taskQuery(`/stations/${encodeURIComponent(stationId)}/cases`, getCurrentTaskId()), payload),
    fromRule: (stationId: string, source: 'manual' | 'ai_assisted') =>
      post<{ created: number; skipped: number; items: ImprovementCaseVo[] }>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/cases/from-rule?source=${encodeURIComponent(source)}`,
        getCurrentTaskId())),
    promote: (stationId: string, payload: { producer: 'ai_suggest' | 'ai_waste'; element_source: 'manual' | 'ai_assisted' }) =>
      post<{ created: number; skipped: number; awaiting_confirmation?: number; items: ImprovementCaseVo[] }>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/cases/promote`, getCurrentTaskId()), payload),
    rescore: (stationId: string, source?: 'manual' | 'ai_assisted') =>
      post<{ updated: number }>(taskQuery(
        `/stations/${encodeURIComponent(stationId)}/cases/rescore${source ? `?source=${encodeURIComponent(source)}` : ''}`,
        getCurrentTaskId())),
    update: (caseId: string, payload: Record<string, unknown>) =>
      patch<ImprovementCaseVo>(`/improvement-cases/${encodeURIComponent(caseId)}`, payload),
    review: (caseId: string, payload: {
      decision: 'accepted' | 'rejected' | 'ignored'; reject_code?: string; reject_reason?: string; decision_reason?: string;
    }) =>
      post<ImprovementCaseVo>(`/improvement-cases/${encodeURIComponent(caseId)}/review`, payload),
    actuals: (caseId: string, payload: {
      owner?: string; due?: string; actual_measure?: string; actual_completed_at?: string; actual_save_s?: number;
    }) => patch<ImprovementCaseVo>(`/improvement-cases/${encodeURIComponent(caseId)}/actuals`, payload),
    verify: (caseId: string, payload: { note?: string }) =>
      post<ImprovementCaseVo>(`/improvement-cases/${encodeURIComponent(caseId)}/verify`, payload),
    saveAttribution: (caseId: string, payload: {
      after_bol_version: number; mappings: CaseElementMappingGroup[];
    }) => patch<ImprovementCaseVo>(`/improvement-cases/${encodeURIComponent(caseId)}/attribution`, payload),
    verifyComparison: (caseId: string) =>
      post<ImprovementCaseVo>(`/improvement-cases/${encodeURIComponent(caseId)}/verify-comparison`, {}),
    rejectSummary: (stationId?: string) =>
      get<CaseRejectSummary>(`/improvement-cases/reject-summary${stationId ? `?station_id=${encodeURIComponent(stationId)}` : ''}`),
  },

  /* 问题反馈：个人查看；user:read 管理和导出 */
  systemFeedback: {
    mine: () => get<SystemFeedbackVo[]>('/system-feedback/mine'),
    admin: (filters: { status?: string; category?: string; limit?: number } = {}) => {
      const qs = new URLSearchParams(
        Object.entries(filters).filter(([, value]) => value !== undefined && value !== '') as [string, string][],
      ).toString();
      return get<{ items: SystemFeedbackVo[]; total: number }>(`/system-feedback/admin${qs ? `?${qs}` : ''}`);
    },
    create: (payload: {
      category: SystemFeedbackVo['category'];
      area: SystemFeedbackVo['area'];
      impact: SystemFeedbackVo['impact'];
      frequency: SystemFeedbackVo['frequency'];
      route_key: string;
      title: string;
      description: string;
      reproduction_steps?: string;
      expected_behavior?: string;
      actual_behavior?: string;
    }) => post<SystemFeedbackVo>('/system-feedback', payload),
    detail: (id: string) => get<SystemFeedbackVo>(`/system-feedback/${encodeURIComponent(id)}`),
    updateTriage: (id: string, payload: {
      status?: SystemFeedbackVo['status'];
      priority?: SystemFeedbackVo['priority'];
      assigned_to?: string | null;
      triage_notes?: string | null;
      root_cause?: string | null;
      resolution?: string | null;
      verification?: string | null;
      fix_version?: string | null;
    }) => patch<SystemFeedbackVo>(`/system-feedback/${encodeURIComponent(id)}/triage`, payload),
    agentExport: (id: string, format: 'markdown' | 'json' = 'markdown') =>
      get<SystemFeedbackAgentExport>(`/system-feedback/${encodeURIComponent(id)}/agent-export?format=${format}`),
  },

  /* 集团综合驾驶舱（v3.3；group:read，仅聚合指标） */
  dashboard: {
    summary: (filters: DashboardFilters = {}) => {
      const qs = new URLSearchParams(
        Object.entries(filters).filter(([, v]) => Boolean(v)) as [string, string][],
      ).toString();
      return get<DashboardSummary>(`/dashboard/summary${qs ? `?${qs}` : ''}`);
    },
    /** 跨公司任务列表（VO 契约同 /improvements） */
    improvements: (filters: DashboardFilters & { status?: string } = {}) => {
      const qs = new URLSearchParams(
        Object.entries(filters).filter(([, v]) => Boolean(v)) as [string, string][],
      ).toString();
      return get<{ scope: Record<string, string>; improvements: Improvement[] }>(
        `/dashboard/improvements${qs ? `?${qs}` : ''}`);
    },
  },

  /* 对比 */
  compare: (id: string, v1?: number, v2?: number, taskId?: string | null, source?: 'manual' | 'ai_assisted') => {
    const qs = new URLSearchParams();
    if (v1) qs.set('v1', String(v1));
    if (v2) qs.set('v2', String(v2));
    const scopedTaskId = taskId === undefined ? getCurrentTaskId() : taskId;
    if (scopedTaskId) qs.set('task_id', scopedTaskId);
    if (source) qs.set('source', source);
    const suffix = qs.toString() ? `?${qs}` : '';
    return get<CompareResult>(`/stations/${encodeURIComponent(id)}/compare${suffix}`);
  },
  lineScenarioOptions: (id: string, taskId: string) => {
    const qs = new URLSearchParams({ task_id: taskId });
    return get<LineScenarioOptions>(
      `/stations/${encodeURIComponent(id)}/compare/line-options?${qs}`,
    );
  },
  lineScenario: (
    id: string,
    taskId: string,
    source: LineScenarioOptions['source'],
    selections: { station_id: string; after_version: number }[],
  ) => {
    const qs = new URLSearchParams({ task_id: taskId });
    return post<LineScenarioResult>(
      `/stations/${encodeURIComponent(id)}/compare/line-scenario?${qs}`,
      { source, selections },
    );
  },
  /** v3.53 AI 差异解读：前后版本对比的自然语言解读 + 倒退预警（纯文案，待审态）。
   *  v3.67：与 compare 保持同一任务/来源线/版本，避免解读对象与展示对象不一致。 */
  interpret: (id: string, v1?: number, v2?: number, taskId?: string | null, source?: 'manual' | 'ai_assisted') => {
    const scopedTaskId = taskId === undefined ? getCurrentTaskId() : taskId;
    return post<{ interpretation: string; regressionWarnings: string[]; status: string; generated_by: string; model: string }>(
      `/stations/${encodeURIComponent(id)}/compare/interpret`,
      { v1, v2, ...(scopedTaskId ? { task_id: scopedTaskId } : {}), ...(source ? { source } : {}) });
  },
  /** v3.53 视频场景切分：基于已上传视频文件名返回候选片段起止点（零 LLM） */
  sceneDetect: (name: string) =>
    post<{ scenes: { start_ms: number; end_ms: number; score: number }[]; durationS: number | null }>(
      `/videos/scene-detect`, { name }),

  /* 收益参数：收益只配置工厂小时费率；年节省工时在任务级产线对比计算 */
  benefitParams: () => get<{
    version: number; source: string; formula: string;
    factories: BenefitParamsFactory[];
  }>(
    '/config/benefit-params'),
  benefitParamFactories: () => get<BenefitFactoryOption[]>('/config/benefit-params/factories'),
  saveBenefitParams: (payload: { factories: BenefitParamsFactory[] }) =>
    post<{ rule_set_id: string; factories: BenefitParamsFactory[] }>(
      '/config/benefit-params', payload),

  /* 规则库（设置中心；只读 rule:read，发布 rule:write） */
  rules: {
    snapshot: () => get<Record<string, RuleSnapshotEntry>>('/rules'),
    sets: () => get<RuleSetMeta[]>('/rules/sets'),
    versionContent: (ruleSetId: string) =>
      get<{ rule_set_id: string; code: string; version: string; content: Record<string, unknown> }>(
        `/rules/sets/${encodeURIComponent(ruleSetId)}`,
      ),
    /** 生效规则完整内容（GET /rules/:code；未知码 404） */
    content: (code: string) => get<RuleContent>(`/rules/${encodeURIComponent(code)}`),
    /** 发布新版本（内容 rv 字段即版本号；发布立即全站生效。
     *  v3.19 版本号治理：版本号格式非法 → 400；同 code 版本号撞车 → 服务端自动顺延次版本，
     *  实际发布版本以 version 返回（bumped=true 表示填写的版本号已发布过） */
    publish: (code: string, content: Record<string, unknown>, operator?: string) =>
      post<{ rule_set_id: string; code: string; version?: string; bumped?: boolean }>(`/rules/${encodeURIComponent(code)}/publish`, { content, operator }),
    rollback: (ruleSetId: string, operator?: string) =>
      post<{ rule_set_id: string; code: string; version: string; bumped: boolean }>(
        `/rules/sets/${encodeURIComponent(ruleSetId)}/rollback`, { operator },
      ),
  },

  /* 注册 / 找回密码（公开端点） */
  register: (payload: { username: string; password: string; displayName?: string; email?: string }) =>
    post<{ status: string; message: string }>('/auth/register', payload),
  /** 忘记密码：通用应答（不泄露账号存在性）；重置码由管理员人工送达 */
  forgotPassword: (username: string) =>
    post<{ ok: boolean; message: string }>('/auth/forgot-password', { username }),
  resetPassword: (username: string, code: string, newPassword: string) =>
    post<{ ok: boolean }>('/auth/reset-password', { username, code, newPassword }),

  /* 用户管理（sys_admin，user:read / user:write） */
  adminUsers: (query: {
    status?: string; keyword?: string; department?: string; role?: string; certStatus?: string; emailStatus?: string;
  } = {}) => {
    const qs = new URLSearchParams(
      Object.entries(query).filter(([, v]) => Boolean(v)) as [string, string][],
    ).toString();
    return get<{ users: AdminUserVo[]; pendingCount: number; departments: string[]; summary: UserSummaryVo }>(
      `/admin/users${qs ? `?${qs}` : ''}`,
    );
  },
  createUser: (payload: {
    username: string; password: string; displayName?: string; email?: string; roles: string[];
    department?: string; position?: string; employeeNo?: string;
    dataScope?: string; certLevel?: string; certExpiresAt?: string;
  }) => post<AdminUserVo>('/admin/users', payload),
  updateUser: (id: string, payload: {
    displayName?: string; email?: string; status?: string;
    department?: string; position?: string; employeeNo?: string;
    dataScope?: string; certLevel?: string; certExpiresAt?: string;
    /** v3.58：停用当前登录管理员本人的显式确认位（'true' 字符串，后端 DTO 只收字符串） */
    confirmSelf?: string;
  }) => patch<AdminUserVo>(`/admin/users/${encodeURIComponent(id)}`, payload),
  setUserRoles: (id: string, roles: string[]) =>
    put<AdminUserVo>(`/admin/users/${encodeURIComponent(id)}/roles`, { roles }),
  approveUser: (id: string, roles: string[]) =>
    post<AdminUserVo>(`/admin/users/${encodeURIComponent(id)}/approve`, { roles }),
  rejectUser: (id: string, reason?: string) =>
    post<AdminUserVo>(`/admin/users/${encodeURIComponent(id)}/reject`, { reason }),
  /** 管理员代置临时口令：一次性返回明文，下次登录强制改密 */
  adminResetPassword: (id: string) =>
    post<{ tempPassword: string }>(`/admin/users/${encodeURIComponent(id)}/reset-password`),
  /** 管理员下发重置码：一次性返回 6 位明文码（30 分钟有效） */
  adminIssueResetCode: (id: string) =>
    post<{ code: string; expiresAt: string }>(`/admin/users/${encodeURIComponent(id)}/issue-reset-code`),
  /** 重置申请列表（helpdesk 视图，不含明文码） */
  resetRequests: () => get<{ requests: ResetRequestVo[] }>('/admin/password-resets'),

  /** 按部门批量授权（v3.58：组织维度整体调岗） */
  bulkSetRolesByDepartment: (department: string, roles: string[], mode: 'replace' | 'merge' = 'merge') =>
    post<{ updated: number; skipped: string[] }>('/admin/users/bulk-by-department', { department, roles, mode }),
  /* v3.50 角色与权限中心（role:read 查看 / role:write 维护 / audit:read 追溯） */
  adminRoles: () => get<{ roles: AdminRoleVo[] }>('/admin/roles'),
  adminPermissions: () => get<{ groups: PermissionGroupVo[]; total: number }>('/admin/permissions'),
  createRole: (payload: { code: string; name: string; description?: string; permissions: string[]; sourceRoleId?: string }) =>
    post<AdminRoleVo>('/admin/roles', payload),
  /** v3.58 角色侧成员管理（人员↔角色双向授权） */
  roleMembers: (roleId: string) =>
    get<{ roleId: string; code: string; name: string; members: RoleMemberVo[] }>(`/admin/roles/${encodeURIComponent(roleId)}/members`),
  addRoleMembers: (roleId: string, userIds: string[]) =>
    post<{ roleId: string; added: string[]; skipped: string[] }>(`/admin/roles/${encodeURIComponent(roleId)}/members`, { userIds }),
  removeRoleMembers: (roleId: string, userIds: string[]) =>
    post<{ roleId: string; removed: string[]; skipped: string[] }>(`/admin/roles/${encodeURIComponent(roleId)}/members/remove`, { userIds }),
  updateRole: (id: string, payload: { name?: string; description?: string }) =>
    patch<AdminRoleVo>(`/admin/roles/${encodeURIComponent(id)}`, payload),
  setRolePermissions: (id: string, permissions: string[]) =>
    put<AdminRoleVo>(`/admin/roles/${encodeURIComponent(id)}/permissions`, { permissions }),
  deleteRole: (id: string) => del<{ ok: true }>(`/admin/roles/${encodeURIComponent(id)}`),
  /** 批量授权：一次给多名用户改角色 */
  bulkSetRoles: (userIds: string[], roles: string[], mode: 'replace' | 'merge' = 'replace') =>
    post<{ updated: number; skipped: string[] }>('/admin/users/bulk-roles', { userIds, roles, mode }),
  /** 单用户生效权限（角色展开） */
  userPermissions: (id: string) =>
    get<UserEffectivePermVo>(`/admin/users/${encodeURIComponent(id)}/permissions`),
  /** 权限变更审计（v3.58：支持按动作 / 操作人 / 对象精确追溯） */
  adminAudit: (query: { entity?: string; action?: string; operator?: string; entityId?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams(
      Object.entries(query).filter(([, v]) => Boolean(v)) as [string, string][],
    ).toString();
    return get<{ logs: RbacAuditVo[] }>(`/admin/audit${qs ? `?${qs}` : ''}`);
  },

  /* 工位视频（v3.28：格式兼容——浏览器不能直播的格式走后端 ffmpeg 转码） */
  videos: {
    /** 上传并（必要时）转码，返回可直接播放的 URL；失败抛 ApiError（detail 含原因） */
    upload: (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      // multipart：不设 Content-Type（浏览器自带 boundary）；401 刷新重放逻辑同 request
      return request<VideoIngestResult>('/videos/upload', { method: 'POST', body: fd });
    },
    /**
     * v3.39：带进度的上传（XHR——fetch 拿不到上传进度）。
     * raw=true 时请求 ?raw=1：调用方已 canPlayType 确认浏览器能播原始编码（手机 HEVC 素材），
     * 跳过服务端转码；401 自动刷新令牌重放一次。
     */
    uploadWithProgress: (file: File, onProgress?: (pct: number) => void, raw = false) =>
      new Promise<VideoIngestResult>((resolve, reject) => {
        const fd = new FormData();
        fd.append('file', file);
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${BASE}/videos/upload${raw ? '?raw=1' : ''}`);
        let retried = false;
        const send = () => {
          xhr.setRequestHeader('Authorization', 'Bearer ' + (accessToken ?? ''));
          if (onProgress && xhr.upload) {
            xhr.upload.onprogress = (e) => {
              if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
            };
          }
          xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
              try { resolve(JSON.parse(xhr.responseText) as VideoIngestResult); }
              catch { reject(new Error('上传响应解析失败')); }
            } else if (xhr.status === 401 && !retried) {
              retried = true; // 只重放一次，避免刷新失败时死循环
              void refreshTokens().then((ok) => (ok ? send() : reject(new Error('登录已过期，请刷新页面重试'))));
            } else {
              let msg = `上传失败（HTTP ${xhr.status}）`;
              try {
                const j = JSON.parse(xhr.responseText);
                msg = (j && (j.detail || j.title || j.message)) || msg;
              } catch { /* 非 JSON 保留状态码信息 */ }
              reject(new Error(msg));
            }
          };
          xhr.onerror = () => reject(new Error('网络错误：上传中断（请检查与服务器的连接）'));
          xhr.send(fd);
        };
        if (accessToken) send();
        else void refreshTokens().then((ok) => (ok ? send() : reject(new Error('未登录或登录已过期'))));
      }),
    /** 服务器 ffmpeg 可用性与格式支持清单 */
    capabilities: () => get<VideoCapabilities>('/videos/capabilities'),
    /** v3.57 视频库：保留状态与操作入口（默认只看可见范围内的源视频） */
    assets: () => get<{ items: VideoAssetView[] } | VideoAssetView[]>('/videos/assets')
      .then((r) => (Array.isArray(r) ? r : (r?.items ?? []))),
    asset: (name: string) => get<VideoAssetView>(`/videos/assets/${encodeURIComponent(name)}`),
    setRetention: (name: string, action: 'extend' | 'permanent') =>
      post<VideoAssetView>(`/videos/assets/${encodeURIComponent(name)}/retention`, { action }),
    deleteAsset: (name: string) =>
      del<{ deleted: boolean }>(`/videos/assets/${encodeURIComponent(name)}`),
  },
};

/** v3.39：拉取服务器视频为 Blob（带 Authorization）。不用 ?token= 直播的原因：
 *  分析要把视频帧画进 canvas 取像素，跨域 <video> 会污染画布；blob 同源化后零风险。
 *  注意：ingest 返回的 url 已含 /api 前缀（如 /api/videos/file/x.mp4），
 *  不能再拼 BASE——BASE 为相对路径时取同源绝对路径，为绝对地址时取其 origin。 */
const API_ORIGIN = /^https?:\/\//.test(BASE) ? BASE.replace(/\/api\/?$/, '') : '';
export async function fetchVideoBlob(url: string): Promise<Blob> {
  const full = url.startsWith('http') ? url : `${API_ORIGIN}${url}`;
  const doFetch = () => fetch(full, { headers: { Authorization: 'Bearer ' + (accessToken ?? '') } });
  let res = await doFetch();
  if (res.status === 401 && (await refreshTokens())) res = await doFetch();
  if (!res.ok) throw new Error(`视频拉取失败（HTTP ${res.status}）`);
  return res.blob();
}

/** 当前 access token（video/ 分片上传的 XHR 链路复用；401 重放走 refreshTokens） */
export function getAccessToken(): string | null {
  return accessToken;
}

/**
 * v3.63 媒体播放令牌缓存（按视频名；内存 only）。
 * access token 只在内存活 15min 且从登录时刻起算：直接塞进 <video src> 时，视频往往只播几分钟
 * 就因令牌到期被迫换 src（整段重载 = 用户看到的"视频自己刷新了"）。改为向服务端申领
 * 长时效（JWT_MEDIA_TTL，默认 4h）、按视频名作用域的媒体令牌；会话内不再发生令牌驱动的重载。
 */
const mediaTokens = new Map<string, { token: string; exp: number }>();

/** JWT payload 的 exp（秒）；非 JWT/解析失败 → null */
function jwtExpOf(token: string): number | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as { exp?: unknown };
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch { return null; }
}

/** 该视频媒体令牌的剩余秒数（未申领 → null）；工作台据此在将过期前换新 */
export function mediaTokenLeftSec(name: string): number | null {
  const c = mediaTokens.get(name);
  if (!c) return null;
  return c.exp - Math.floor(Date.now() / 1000);
}

/**
 * 申领/复用媒体令牌（POST /videos/:name/media-token）。force=true 无条件重签（媒体报错自救用）。
 * 服务端仍按实时 station:read + 资源归属复核；令牌只被视频/派生下发端点接受。
 */
export async function ensureMediaToken(name: string, minLeftSec = 300, force = false): Promise<boolean> {
  const cur = mediaTokens.get(name);
  const left = cur ? cur.exp - Math.floor(Date.now() / 1000) : null;
  if (!force && left != null && left > minLeftSec) return true;
  try {
    const res = await request<{ token: string; expiresIn: number }>(
      `/videos/${encodeURIComponent(name)}/media-token`, { method: 'POST' },
    );
    if (!res?.token) return false;
    mediaTokens.set(name, {
      token: res.token,
      exp: jwtExpOf(res.token) ?? Math.floor(Date.now() / 1000) + (Number(res.expiresIn) || 0),
    });
    return true;
  } catch {
    return false;
  }
}

/** 带媒体令牌的路径地址；尚未申领或已过期时回退 access token（旧调用点零改动仍可用） */
export function mediaUrlWithToken(path: string, name: string): string {
  const entry = mediaTokens.get(name);
  const t = entry && entry.exp > Math.floor(Date.now() / 1000) ? entry.token : accessToken;
  const q = t ? `?token=${encodeURIComponent(t)}` : '';
  return `${BASE}${path}${q}`;
}

/** v3.28：服务端视频播放地址（<video> src 用）——标签发不了 Authorization 头，token 走 ?token= 查询参数。
 *  BASE 为相对（/api，同源反代）或绝对（http://host:3001）两种形态都能正确拼出。 */
export function videoFileUrl(name: string): string {
  return mediaUrlWithToken(`/videos/file/${encodeURIComponent(name)}`, name);
}

/**
 * v3.63：服务端视频是否仍可取（工作台恢复上次载入视频前的存活校验）。
 * 用 1 字节 Range 而不是整文件 GET；HEAD 在部分反代上会被改写，Range GET 与 <video> 走同一路径。
 * 403/404 = 已删除或无可见权 → false；其余状态/网络异常 → true（交给 <video> onError 如实报错，
 * 不因服务端瞬时故障把"记住的视频"误清掉）。
 */
export async function videoFileReadable(name: string): Promise<boolean> {
  const doFetch = () => fetch(videoFileUrl(name), { headers: { Range: 'bytes=0-0' } });
  try {
    let res = await doFetch();
    if (res.status === 401) {
      // 先重签媒体令牌（换掉 URL 里的过期令牌）；重签失败再试 access token（回落链路）
      const ok = await ensureMediaToken(name, 0, true) || await refreshTokens();
      if (!ok) return true; // 续期失败交给 <video> onError 如实报错
      res = await doFetch();
    }
    if (res.status === 403 || res.status === 404) return false;
    return true;
  } catch {
    return true;
  }
}

/** 带 ?token= 的 API 地址（SPEC-VID-P0 §4-3 派生文件下发同范式：<video>/<img> 发不了 Authorization 头） */
export function apiUrlWithToken(path: string): string {
  const q = accessToken ? `?token=${encodeURIComponent(accessToken)}` : '';
  return `${BASE}${path}${q}`;
}

/** 视频上传/转码结果（POST /videos/upload） */
export interface VideoIngestResult {
  url: string;
  name: string;
  probe: { container: string; videoCodec: string; audioCodec: string | null; pixelFormat: string | null; width: number; height: number; durationS: number | null };
  transcoded: boolean;
  remuxed?: boolean;
  streaming?: boolean;
}
export interface VideoCapabilities {
  ffmpeg: boolean;
  native: string[];
  convertible: string[];
}

/* ---------------- AI 改善建议模块（规格书 §4 契约；后端未就绪时前端先按此开发） ---------------- */

/** AI 批次状态：pending=排队 running=生成中 done=有结果 done_empty=三轮校验后零条（已计费） failed=模型/网络失败（不计费） */
export type AiBatchStatus = 'pending' | 'running' | 'done' | 'done_empty' | 'failed';
/** 建议审前状态：铁律① AI 建议永远「待审」，采纳才进 t_improvement */
export type AiSuggestionStatus = '待审' | '已采纳' | '已否决';

/** AI 服务状态（GET /ai-suggestions/config，设置页只读区）——字段名与后端 ai-suggest.service.ts 对齐 */
export interface AiConfigVo {
  enabled: boolean;
  model: string | null;
  prompt_version: string | null;
  /** 批次节省上限系数（0.5） */
  batch_ceiling: number;
  /** 配额维度：station | station+version */
  quota_scope: string;
  /** 月度 token 用量 / 上限 */
  monthly_tokens_used: number;
  monthly_token_limit: number | null;
  /** 当前用户当日配额：0=禁用 -1=无限 N=次数 */
  quota: number;
  quota_used: number;
  /** 配额无限标记（持 user:write 或 quota=-1） */
  quota_unlimited: boolean;
  /** LLM 网关熔断中 */
  llm_circuit_open: boolean;
}

/** LLM 网关配置（v3.31 GET/PUT /ai-suggestions/llm-config；api_key 永不回传明文只回脱敏值） */
export interface AiLlmConfigVo {
  enabled: boolean;
  /** 值来源：db（管理员界面写入，优先）| env（.env 回落） */
  enabled_source: 'db' | 'env';
  base_url: string;
  base_url_source: 'db' | 'env';
  api_key_masked: string;
  api_key_source: 'db' | 'env';
  model: string;
  model_source: 'db' | 'env';
  /** v3.40：当前启用的连接配置（无启用项为 null） */
  active_profile: { profile_id: string; name: string } | null;
}

/** LLM 连接配置（v3.40 GET/POST/PUT/DELETE /ai-suggestions/llm-profiles；api_key 只回脱敏值） */
export interface LlmProfileVo {
  profile_id: string;
  name: string;
  base_url: string;
  api_key_masked: string;
  model: string;
  /** 1=启用中（同一时刻仅一条） */
  enabled: number;
  created_at: string;
}

/** LLM 连接测试结果（v3.32 POST /ai-suggestions/llm-config/test） */
export interface AiLlmTestVo {
  ok: boolean;
  base_url: string;
  model: string;
  api_key_set: boolean;
  /** 两级探测总耗时（ms） */
  latency_ms: number;
  /** 最小 token 调用实测消耗（通常 1~3） */
  tokens_used: number | null;
  /** 模型是否出现在 /models 清单（null=/models 不可用或无法解析） */
  model_listed: boolean | null;
  models_sample: string[];
  checks: {
    /** ① 零 token 探活：GET /models */
    models: { ok: boolean; http_status: number; latency_ms: number; reason: string | null; suggestion: string | null; sample: string | null };
    /** ② 最小 token 验证：POST /chat/completions（max_tokens=1） */
    chat: { ok: boolean; http_status: number; latency_ms: number; reason: string | null; suggestion: string | null; sample: string | null };
  };
  /** 失败主因（人话） */
  diagnosis: string | null;
  /** 修复建议 */
  suggestion: string | null;
  /** 非致命提示（/models 未开放、模型不在清单、未设 Key 等） */
  warnings: string[];
}

/** AI 功能端到端自测结果（v3.33 POST /ai-suggestions/llm-config/e2e-test） */
export interface AiLlmE2eVo {
  ok: boolean;
  /** 失败阶段：llm_call=调用失败 | parse=输出不可解析 | validation=校验剔除 | done=全链通过 */
  stage: 'llm_call' | 'parse' | 'validation' | 'done';
  latency_ms: number;
  tokens_used: number;
  model: string;
  base_url: string;
  /** LLM 原始候选数 / 校验通过数 / 被剔除数 */
  raw_count: number;
  accepted_count: number;
  dropped_count: number;
  batch_blocked: string | null;
  /** 通过校验的建议（数字全部服务端重算） */
  suggestions: {
    element_seqs: number[];
    waste_type: string;
    method: string;
    factor: number | null;
    measure: string;
    est_save_s: number | null;
    priority: number | null;
    tier: string | null;
    risk_flags: string[];
    trace_rounds: string[];
  }[];
  validation_blocked: { message: string } | null;
  error: string | null;
  suggestion: string | null;
  /** parse/validation 失败时附输出头部，便于定位模型问题 */
  raw_head?: string;
}

/** v3.46 AI 建议来源线：mixed=全量（AI+手工混合，legacy 默认口径）/ manual=手工分解线 / ai_assisted=AI 分解线 */
export type AiSuggestElementSource = 'mixed' | 'manual' | 'ai_assisted';

/** AI 建议批次（GET list 返回 batches 数组，按 created_at DESC；页面取 [0] 为当前批次） */
export interface AiBatch {
  batch_id: string;
  station_id: string;
  version: number;
  user_id: string;
  /** v3.46 来源线（mixed=全量 legacy / manual=手工分解线 / ai_assisted=AI 分解线） */
  element_source: AiSuggestElementSource;
  status: AiBatchStatus;
  attempt: number;
  suggestion_count: number;
  tokens_used: number;
  model: string | null;
  prompt_version: string | null;
  cache_from: string | null;
  error: string | null;
  created_at: string;
  /** 生成完成时间（需求②：done 时展示） */
  completed_at: string | null;
  /** 幂等命中标记（POST generate 200 且命中既有槽位时 true；仅 generate 响应顶层） */
  idempotent_hit?: boolean;
}

/** AI 建议（审前态；est_save_s/priority/tier 全部服务端计算——铁律②） */
export interface AiSuggestion {
  suggestion_id: string;
  batch_id: string;
  station_id: string;
  version: number;
  element_ids: string;
  /** 中文名直存（裁决 6） */
  waste_type: string;
  method: 'E' | 'C' | 'R' | 'S';
  measure: string;
  /** E 类必填：消除的产生条件依据（裁决 3） */
  eliminate_basis: string | null;
  est_save_s: number;
  priority: number;
  tier: 'P1' | 'P2' | 'P3';
  difficulty: number;
  /** 可验证性 1/2/3（次级排序键） */
  verif: number;
  /** v3.46：后端 suggestionVo 实际返回数组（legacy DB 存 '|' 分隔字符串，VO 层已拆分） */
  risk_flags: string[];
  status: AiSuggestionStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  /** 三轮校验处置轨迹（JSON 字符串或对象） */
  validation_trace: string | Record<string, unknown> | null;
  created_at: string;
}

/** 建议列表响应（GET /stations/:id/ai-suggestions?version=）——batches 数组按时间倒序，页面取 [0] */
export interface AiSuggestionsResult {
  station_id: string;
  version: number;
  batches: AiBatch[];
  suggestions: AiSuggestion[];
}

/** POST generate 成功响应（扁平结构，无嵌套 batch；幂等命中 idempotent_hit=true） */
export interface AiGenerateResult {
  idempotent_hit?: boolean;
  batch_id: string;
  status: AiBatchStatus;
  /** v3.46 来源线（additive 字段；旧字段不受影响） */
  element_source?: AiSuggestElementSource;
  suggestion_count?: number;
  completed_at?: string | null;
  station_id: string;
  version: number;
  suggestions: AiSuggestion[];
}

/** AI 建议转入改善闭环后的 Case 响应；执行任务待 Case 审核通过后创建 */
export interface AiAdoptResult {
  case_id: string;
  suggestion_id: string;
  station_id: string;
  status: string;
  idempotent: boolean;
}

/** 自定义浪费/措施类型（t_ai_custom_dict） */
export interface AiCustomDictVo {
  dict_id: string;
  dict_type: 'waste_type' | 'measure_type';
  code: string;
  name: string;
  /** waste_type 必填 */
  va_class: string | null;
  /** measure_type 必填 */
  method_hint: string | null;
  action_class: string | null;
  alias_of: string | null;
  status: string;
  created_by: string | null;
  created_at: string;
}

/** 用户 AI 配额行（GET /users/:id/ai-quota；0=禁用 -1=无限 N=次数） */
export interface AiQuotaVo {
  userId: string;
  username: string;
  displayName: string;
  ai_quota: number;
  ai_quota_used: number;
  is_unlimited: boolean;
}

/** 解析 validation_trace：后端可能存 JSON 字符串也可能已是对象 */
export function parseValidationTrace(t: AiSuggestion['validation_trace']): unknown {
  if (t == null) return null;
  if (typeof t === 'object') return t;
  try { return JSON.parse(t); } catch { return t; }
}

export interface SubmitCyclePayload {
  cycle_id: string; cycle_no: number; start_ms: number; end_ms: number;
  good_qty: number;
  status: 'normal' | 'abnormal' | 'incomplete' | 'variant';
  include_in_stats: boolean; reason?: string; cycle_template_id?: string;
  template_name?: string; template_kind?: 'normal' | 'variant';
}
export interface SubmitElementPayload {
  seq: number; start_ms: number; dur_s: number; hand: string; type: string; desc: string;
  actor_kind?: 'person' | 'machine';
  va_class: string; outlier_flag: number; outlier_reason: string; rating?: number; allowance?: number;
  source?: 'manual' | 'ai_assisted';
  cycle_id?: string;
  cycle_action_key?: string;
  template_element_id?: string;
  machine_enabled?: boolean;
  machine_desc?: string | null;
  machine_start_ms?: number | null;
  machine_end_ms?: number | null;
  wait_mode?: 'must_attend' | 'free_to_leave' | null;
}

export interface SubmitPayload {
  /** Phase 3 / D1：可选任务上下文；不传由服务端自动继承 / legacy 回落 */
  task_id?: string;
  bol_version?: number; cycle_count: number; cv: number; video_id?: string | null;
  sample_override_reason?: string;
  cycles?: SubmitCyclePayload[];
  segments?: {
    segment_id?: string;
    segment_no: number;
    segment_name: string;
    segment_kind: 'per_piece' | 'per_batch';
    video_id?: string | null;
    is_required?: boolean;
    include_in_ct?: boolean;
    cycles: SubmitCyclePayload[];
    elements: SubmitElementPayload[];
  }[];
  elements: SubmitElementPayload[];
}

/* ───────────────── P3-9 浪费识别+改善问题清单（AI 自动分解线专用） ───────────────── */

export type AiWasteBatchStatus = 'running' | 'done' | 'done_empty' | 'done_review' | 'failed';
export type AiWasteIssueStatus = '待处理' | '已复核' | '已确认' | '已忽略';
export type AiWasteTier = 'P1' | 'P2' | 'P3';
export type AiWasteReviewReasonCode = 'not_observed' | 'necessary_operation' | 'evidence_mismatch' | 'other';
/** 要素来源线（v3.45 手工分解线）：manual=手工分解写入 / ai_assisted=AI 自动分解写入 */
export type AiWasteElementSource = 'manual' | 'ai_assisted';

/** v3.51 条目来源：ai=AI 识别产出 / manual=人工录入 */
export type AiWasteOrigin = 'ai' | 'manual';

export interface AiWasteConfidence {
  level: 'high' | 'medium' | 'low';
  label: '高置信' | '中置信' | '低置信';
  reasons: string[];
  calibration_status: 'not_calibrated' | 'insufficient_samples' | 'calibrating';
  calibration_sample_count: number;
  accepted_count: number;
  rejected_count: number;
  calibration_hint: string;
}

export interface AiWasteCalibrationSummary {
  minimum_samples: number;
  by_waste_type: Record<string, {
    sample_count: number;
    accepted_count: number;
    rejected_count: number;
    status: 'insufficient_samples' | 'calibrating';
  }>;
  note: string;
}

export interface AiWasteCycleConfidenceContext {
  sample_count: number | null;
  required_count: number | null;
  cv: number | null;
}

/** 浪费点（W1-W3 校验后落库；involved_s/pct_of_ct/severity 全服务端算——铁律②） */
export interface AiWasteFinding {
  finding_id: string;
  batch_id: string;
  station_id: string;
  version: number;
  element_seqs: number[];
  waste_type: string;
  /** 1 轻微 / 2 一般 / 3 严重（pct_of_ct ≥15→3 / ≥8→2） */
  severity: number;
  involved_s: number;
  pct_of_ct: number;
  evidence: string;
  created_at: string;
  /** v3.51：ai=AI 识别产出 / manual=人工录入（人工条目可编辑删除，AI 条目不可改） */
  origin?: AiWasteOrigin;
  created_by?: string | null;
  updated_at?: string | null;
  /** v3.57：路由——finding=确定性命中计收益 / pool=待标定观察项仍进清单、est 不计值 */
  route?: AiWasteRoute;
  confidence?: AiWasteConfidence;
  /** 当前批次提示词版本；用于安全判断动作序号是否可映射到作业段 */
  prompt_version?: string | null;
}

/** v3.57 浪费点路由（两轴规则落地）：finding 确定性 / pool 待标定观察 */
export type AiWasteRoute = 'finding' | 'pool';

/** 问题清单条目（审前态；确认→t_improvement source=ai 溯源 issue_id） */
export interface AiWasteIssue {
  issue_id: string;
  batch_id: string;
  finding_id: string | null;
  station_id: string;
  version: number;
  element_seqs: number[];
  waste_type: string;
  problem: string;
  ecrs: 'E' | 'C' | 'R' | 'S';
  suggestion: string;
  /** 阶段 1：LLM 5W2H（what/why/where/when/who/how/how_much） */
  five_w?: CaseFiveW | null;
  est_save_s: number;
  priority: number;
  tier: AiWasteTier;
  status: AiWasteIssueStatus;
  imp_id: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  requires_manual_review: boolean;
  validation_trace: unknown;
  created_at: string;
  /** v3.51：ai=AI 识别产出 / manual=人工录入 */
  origin?: AiWasteOrigin;
  created_by?: string | null;
  updated_at?: string | null;
  confidence?: AiWasteConfidence;
  /** 当前批次提示词版本；历史版本未携带分段上下文时不可按当前序号猜测来源段 */
  prompt_version?: string | null;
}

/** v3.51 合并清单查询响应（AI 批次条目 + 人工条目；AI 关停亦可查） */
export interface AiWasteItemsResult {
  station_id: string;
  version: number;
  origin: string;
  scope: string;
  source: string;
  batch_ids: string[];
  /** 动态浪费白名单（人工录入下拉用） */
  waste_types: string[];
  cycle_confidence_context?: AiWasteCycleConfidenceContext;
  calibration_summary?: AiWasteCalibrationSummary;
  summary: AiWasteSummary;
  findings: AiWasteFinding[];
  issues: AiWasteIssue[];
}

/** v3.51 知识库条目 */
export interface AiWasteKbItem {
  kb_id: string;
  station_id: string | null;
  kind: 'finding' | 'issue';
  waste_type: string;
  ecrs: string | null;
  problem: string | null;
  suggestion: string | null;
  evidence: string | null;
  keywords: string | null;
  element_types: string | null;
  source_origin: AiWasteOrigin;
  source_ref: string | null;
  hit_count: number;
  last_hit_at: string | null;
  status: 'active' | 'archived';
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

/** 批次元信息（生成/查询共用） */
export interface AiWasteBatchVo {
  batch_id: string;
  status: AiWasteBatchStatus;
  version: number;
  element_source: string;
  element_count: number;
  finding_count: number;
  issue_count: number;
  tokens_used: number;
  model: string | null;
  prompt_version: string | null;
  error: string | null;
  created_at: string;
  completed_at: string | null;
  /** 幂等命中标记（仅 generate 响应顶层） */
  idempotent_hit?: boolean;
}

/** GET latest / POST generate 响应 */
export interface AiWasteLatestResult extends AiWasteBatchVo {
  station_id: string;
  version: number;
  batch: null | true;
  /** 本次生成唯一送入模型的循环（生成响应有；历史 latest 可缺省）。 */
  analysis_cycle?: { cycle_no: number; available_cycles: number } | null;
  /** 要素来源线（v3.45：latest/batches 按 source 隔离，两线清单不混淆） */
  element_source: AiWasteElementSource;
  /** 当前版本该来源子集 CT（服务端现场复算的只读值；无批时缺省） */
  ct?: number;
  /**
   * v3.48 来源可用性：当前任务/版本各来源线的非异常可分析要素数；读取失败为 null，避免误报为 0。
   * 空态时据此提示「切换到有数据的那条线」——修复手工分解工位落在默认 AI 线页签
   * 看到空列表却无处可点的问题（BJFA1/ST010 实测）。
   */
  source_availability?: { manual: number | null; ai_assisted: number | null };
  /** 识别结果摘要（P1-3：数字全部服务端口径汇总，前端零计算） */
  summary?: AiWasteSummary;
  cycle_confidence_context?: AiWasteCycleConfidenceContext;
  calibration_summary?: AiWasteCalibrationSummary;
  findings: AiWasteFinding[];
  issues: AiWasteIssue[];
  analysis_set_id?: string;
}

export interface AiWasteAnalysisSet {
  set_id: string;
  tenant_id: string;
  task_id: string | null;
  station_id: string;
  version: number;
  element_source: AiWasteElementSource;
  title: string;
  status: 'open' | 'finalized';
  created_by: string;
  finalized_by: string | null;
  finalized_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AiWasteAnalysisSetsResult {
  current_version: number;
  sets: AiWasteAnalysisSet[];
}

export interface AiWasteAnalysisCandidate {
  source_type: 'finding' | 'issue';
  source_id: string;
  batch_id: string;
  batch_created_at: string | null;
  model: string | null;
  prompt_version: string | null;
  data: AiWasteFinding | AiWasteIssue;
  decision: 'pending' | 'included' | 'excluded' | 'merged';
  analysis_item_id: string | null;
  canonical_item_id: string | null;
  decision_note: string | null;
}

export interface AiWasteAnalysisFinalItem {
  item_id: string;
  source_type: 'finding' | 'issue';
  source_id: string;
  batch_id: string;
  data: AiWasteFinding | AiWasteIssue | null;
  source_count: number;
  merged_sources: Array<{ source_type: 'finding' | 'issue'; source_id: string; batch_id: string }>;
}

export interface AiWasteAnalysisSetDetails {
  set: AiWasteAnalysisSet;
  batches: Array<Pick<AiWasteBatchVo, 'batch_id' | 'version' | 'status' | 'element_source' | 'model' | 'prompt_version' | 'created_at' | 'completed_at'>>;
  candidates: AiWasteAnalysisCandidate[];
  final_items: AiWasteAnalysisFinalItem[];
}

/** 识别结果摘要（P1-3：by_type 分布 + 预计总节省 + 占 CT 比，服务端算） */
export interface AiWasteSummary {
  /** 浪费类型分布计数（findings 按 waste_type 计数） */
  by_type: Record<string, number>;
  /** 预计总节省 Σest_save_s（秒） */
  total_est_save_s: number;
  /** 预计总节省占该来源线 CT 比（%） */
  est_pct_of_ct: number;
}

/** GET batches 响应 */
export interface AiWasteBatchesResult {
  station_id: string;
  batches: AiWasteBatchVo[];
}
