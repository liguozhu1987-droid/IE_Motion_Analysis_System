import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, videoFileUrl, videoFileReadable, ensureMediaToken, mediaTokenLeftSec, AUTH_REFRESHED_EVENT, refreshTokens, STATION_OPERATION_MODE_LABELS, type CycleMetrics, type CycleObservation, type CycleTemplate, type Element, type Station, type StationOperationMode, type StationVersion, type ValidationIssue, type WorkSegmentRecord, type SubmitPayload } from '../api';
import { videoDerivatives, type DerivativeMeta } from '../video/derivatives';
import { uploadVideo } from '../video/chunkedUpload';
import { BatchVideoPreparation } from '../video/BatchVideoPreparation';
import { useVideoEngine } from '../video/useVideoEngine';
import { useAuth } from '../auth';
import { HAND_LABEL, PX_PER_SEC, THERBLIG_GROUPS, TYPE_DEFAULTS, VA_CLASS_LABEL, stdTime, today } from '../constants';
import {
  buildPreview, CUSTOM_ACTION_FORMAT, parseCustomActionDesc, parseDescToFields, parseFormat,
  reachOptionsFor, useMotionStandard, type MotionEntry,
} from '../motionStandard';
import { carryLevel, extractObject, isNewCycleBreak, objectFieldName } from '../actionCarryover';
import { buildWorkbenchDraftCsv } from '../workbench-csv';
import { orderStationReuse } from '../workbench-reuse-order';
import {
  assessWorkbenchSampleAdequacy, calculateWorkbenchStandardBreakdown, calculateWorkbenchStationBreakdown,
  effectiveWorkbenchCycles, parseWorkbenchCycleSamplePolicy, type WorkbenchCycleSamplePolicy,
} from '../workbench-cycle-metrics';
import {
  getWorkbenchGuidance, readWorkbenchModePreference, writeWorkbenchModePreference,
  WORKBENCH_MODE_STORAGE_KEY,
} from '../workbench-guidance';
import {
  checkWorkbenchDraftBackupCompatibility, clearWorkbenchDraft, createWorkbenchDraftBackup, listPreviousWorkbenchDrafts,
  parseWorkbenchDraftBackup, readWorkbenchDraft, writeWorkbenchDraft,
  type DraftWriteResult, type StoredWorkbenchDraft, type WorkbenchDraftContext,
} from '../workbench-draft';
import {
  previousMachineDescription, rippleResizeEnd, rippleDelete, rippleInsert, shiftMachineIntervalForStartChange,
  shiftMachineIntervalsForMovedElements, syncMachineIntervalWithActionEdit, type RippleShift,
} from '../workbench-timeline-edit';
import {
  attachWorkbenchKeyboardHandlers, focusedMachineTimelineKey, resolveTimelineEditKey,
  shouldYieldSpaceToTimelineBlock, type WorkbenchKeyboardHandlers,
} from '../workbench-keyboard';
import SelectMenu from '../components/SelectMenu';
import TypeSelect from '../components/TypeSelect';
import AutoBanner from '../components/AutoBanner';
import AiCallBanner from '../components/AiCallBanner';
import TaskLineBalancePanel from '../components/TaskLineBalancePanel';
import Toolbox, { type ToolAction } from '../components/Toolbox';
import { matchFieldOption } from '../typeFreq';

interface Draft {
  key: string;
  seq: number;
  start_ms: number;
  dur_s: number;
  actor_kind?: 'person' | 'machine';
  hand: 'L' | 'R' | 'B';
  type: string;
  desc: string;
  va_class: string;
  va_reason: string;
  outlier_flag: number;
  outlier_reason: string;
  rating: number;
  allowance: number;
  /**
   * v3.47 双线隔离：要素来源。AI 自动分解写入的要素为 'ai_assisted'，
   * 回写时必须原样带回（治"AI 成果被手工线提交静默降级为 manual"的 P0）。
   */
  source?: 'manual' | 'ai_assisted';
  cycle_id?: string;
  cycle_action_key?: string;
  template_element_id?: string;
  activity_kind?: 'cycle' | 'periodic';
  frequency_qty?: number;
  frequency_unit?: 'piece' | 'cycle';
  machine_enabled?: boolean;
  machine_desc?: string;
  machine_start_ms?: number;
  machine_end_ms?: number;
  wait_mode?: 'must_attend' | 'free_to_leave';
  /**
   * 评定来源（工时专家会审 P0-1：根治"全默认到底"的虚假精确 ST）。
   * undefined=未评定（用默认 1.00/0.02 计算，界面显"未评定"）；'batch'=批量评定覆盖；'hand'=逐要素手工评定。
   * 库中已提交要素视为 'hand'（入库值即显式评定值）；新建/复用（不复制评比）要素为 undefined。
   */
  rated?: 'batch' | 'hand';
}

function operationModeMismatch(element: Draft, mode: StationOperationMode): string | null {
  const isMachine = element.actor_kind === 'machine';
  const hasAuxiliaryMachineTime = element.machine_enabled === true
    || element.machine_desc != null
    || element.machine_start_ms != null
    || element.machine_end_ms != null;
  if (!isMachine && element.type === '机器自动') return '“机器自动”类型必须使用设备主体';
  if (mode === 'person_only' && isMachine) return '纯人工模式不能包含设备主体动作';
  if (mode === 'person_only' && hasAuxiliaryMachineTime) return '纯人工模式不能记录设备自主运行区间';
  if (mode === 'machine_only' && !isMachine) return '纯设备模式只允许设备主体动作';
  if (mode === 'machine_only' && hasAuxiliaryMachineTime) return '纯设备模式应使用动作起止时间记录设备作业';
  return null;
}

interface Loaded {
  station: Station;
  operationMode: StationOperationMode | null;
  elements: Element[];
  cycles: CycleDraft[];
  versions: StationVersion[];
  segments: WorkSegmentRecord[];
  /** 当前版本的线：ai=AI 自动分解，manual=人工分解（2026-11-22） */
  line: 'manual' | 'ai';
  /** 线内编号（M-01 / A-01 的 01） */
  lineNo: number;
}
interface CycleDraft {
  cycle_id: string;
  cycle_no: number;
  good_qty: number;
  start_ms: number;
  end_ms: number;
  status: 'normal' | 'abnormal' | 'incomplete' | 'variant';
  include_in_stats: boolean;
  reason: string;
  cycle_template_id?: string;
  template_name?: string;
  template_kind?: 'normal' | 'variant';
  segment_id?: string;
}

interface SegmentWorkspaceSnapshot {
  draft: Draft[];
  cycles: number;
  cv: number;
  cycleObservations: CycleDraft[];
  sampleOverrideReason: string;
  videoUrl: string | null;
  videoName: string | null;
  serverName: string | null;
  objectUrl: string | null;
}

interface StoredSegmentMetadata {
  segment_id: string;
  segment_no: number;
  segment_name: string;
  segment_kind: 'per_piece' | 'per_batch';
  video_id: string | null;
  is_required: number | boolean;
  include_in_ct: number | boolean;
}

function draftFromElement(el: Element): Draft {
  return {
    key: el.element_id,
    seq: el.seq,
    start_ms: el.start_ms,
    dur_s: el.dur_s,
    actor_kind: el.actor_kind ?? 'person',
    hand: el.hand as Draft['hand'],
    type: el.type,
    desc: el.desc,
    va_class: el.va_class,
    va_reason: '',
    outlier_flag: el.outlier_flag,
    outlier_reason: el.outlier_reason ?? '',
    rating: el.rating,
    allowance: el.allowance,
    source: el.source,
    cycle_id: el.cycle_id ?? undefined,
    cycle_action_key: el.cycle_action_key ?? undefined,
    template_element_id: el.template_element_id ?? undefined,
    activity_kind: el.activity_kind ?? 'cycle',
    frequency_qty: Number(el.frequency_qty ?? 1),
    frequency_unit: el.frequency_unit ?? 'piece',
    machine_enabled: el.actor_kind !== 'machine'
      && Boolean(el.machine_desc || el.machine_start_ms != null || el.machine_end_ms != null),
    machine_desc: el.machine_desc ?? '',
    machine_start_ms: el.machine_start_ms ?? undefined,
    machine_end_ms: el.machine_end_ms ?? undefined,
    wait_mode: el.wait_mode ?? undefined,
    rated: 'hand',
  };
}

function cycleDraftFromObservation(cycle: CycleObservation): CycleDraft {
  return {
    cycle_id: cycle.cycle_id,
    cycle_no: cycle.cycle_no,
    good_qty: Number(cycle.good_qty ?? 1),
    start_ms: cycle.start_ms,
    end_ms: cycle.end_ms,
    status: cycle.status,
    include_in_stats: Number(cycle.include_in_stats) === 1
      && cycle.status !== 'abnormal'
      && cycle.status !== 'incomplete',
    reason: cycle.reason ?? '',
    cycle_template_id: cycle.cycle_template_id ?? undefined,
    segment_id: cycle.segment_id ?? undefined,
  };
}

/**
 * v3.29 时间量纲统一（"要素时间重叠"误报修复，根因见 deliverables/v329）：
 * 数据库口径 = start_ms 为 INT（整数毫秒）+ dur_s 为 DECIMAL(10,2)（10ms 网格）。
 * 旧实现在若干入口产生**分数起点**（K 停/分割/拖拽磁吸的帧量化播放头，33.33ms 步进）
 * 与 **3 位小数时长**（I/O 未取整），与"自动链按未取整值链接起点 + 落库按 round2 截断"
 * 叠加，产生 1~5ms 幻影"时间重叠"（后端 V2 误报）。修复口径（三恒等）：
 *  ① 所有边界标记一律取整到整数毫秒（与 INT 列一致）；
 *  ② 所有时长一律量化到 10ms 网格（与 DECIMAL(10,2) 一致）；
 *  ③ 要素止点恒等于后端 V2 公式 start_ms + round(dur_s×1000)，
 *     自动链起点与落库止点逐毫秒一致——幻影重叠从根上消除，真重叠仍如实拦截。
 */
/** 时长（秒）量化到 10ms 网格（2 位小数）——与 t_element.dur_s 存储精度一致 */
const durToGrid = (s: number) => Math.round(s * 100) / 100;
/** 要素止点（ms）= 后端 V2 校验同公式：start_ms + round(量化后 dur_s × 1000)，恒为整数 */
const elEndMs = (d: { start_ms: number; dur_s: number }) =>
  Math.round(d.start_ms + durToGrid(d.dur_s) * 1000);
/** 按起点排序并把 seq 重排为 1..n（v3.66：新增插入 / 撤销删除共用，保证 #编号=时间顺序） */
function reindexByStart<T extends { start_ms: number; seq: number }>(list: T[]): T[] {
  return [...list].sort((a, b) => a.start_ms - b.start_ms).map((d, i) => ({ ...d, seq: i + 1 }));
}

/**
 * 本地草稿（2026-11-22）：未提交的手工分解在刷新/切页/崩溃后不丢。
 * 按任务 + 工位存 localStorage，记录写入时的版本号；只在「有未提交修改（draftDirty）」时写，
 * 提交成功或回到干净态即清除。AI 自动分解结果存在服务端、按版本隔离，两者互不影响。
 */
const DRAFT_PREFIX = 'ie-wb-draft:';
const SEGMENT_PREFIX = 'ie-wb-segments:';
type StoredDraft = StoredWorkbenchDraft<Draft, CycleDraft>;
type DraftSaveState = DraftWriteResult | 'no-task' | 'clean' | 'saving';

function draftKeyOf(stationId: string, taskId: string, segmentId?: string): string {
  return `${DRAFT_PREFIX}${encodeURIComponent(taskId)}:${stationId}${segmentId ? `:segment:${segmentId}` : ''}`;
}

function draftContext(stationId: string, taskId: string, segmentId?: string): WorkbenchDraftContext {
  return { taskId, stationId, segmentId };
}

function segmentManifestKey(stationId: string, taskId: string): string {
  return `${SEGMENT_PREFIX}${encodeURIComponent(taskId)}:${stationId}`;
}

function readStoredSegments(stationId: string, taskId?: string): StoredSegmentMetadata[] {
  if (!taskId) return [];
  try {
    const raw = localStorage.getItem(segmentManifestKey(stationId, taskId));
    const segments = raw ? JSON.parse(raw) as StoredSegmentMetadata[] : [];
    return Array.isArray(segments) ? segments.filter((segment) => segment?.segment_id) : [];
  } catch { return []; }
}

function writeStoredSegments(stationId: string, taskId: string | undefined, segments: StoredSegmentMetadata[]): void {
  if (!taskId) return;
  try { localStorage.setItem(segmentManifestKey(stationId, taskId), JSON.stringify(segments)); } catch { /* ignore */ }
}

/* 任务模式下「开始复测」不写库，只按 max+1 计算候选版本；这里把它按任务+工位
   记在本机，刷新或切页回来仍能自动打开该版本，否则会退回已封存的分析依据版本。 */
const PENDING_RETEST_PREFIX = 'ie.pendingRetest.';

function pendingRetestKey(stationId: string, taskId: string): string {
  return `${PENDING_RETEST_PREFIX}${encodeURIComponent(taskId)}:${stationId}`;
}

function readPendingRetestVersion(stationId: string, taskId?: string): number | null {
  if (!taskId) return null;
  try {
    const version = Number(localStorage.getItem(pendingRetestKey(stationId, taskId)));
    return Number.isSafeInteger(version) && version >= 2 ? version : null;
  } catch { return null; }
}

function writePendingRetestVersion(stationId: string, taskId: string | undefined, version: number): void {
  if (!taskId || !Number.isSafeInteger(version) || version < 2) return;
  try { localStorage.setItem(pendingRetestKey(stationId, taskId), String(version)); } catch { /* ignore */ }
}

function clearPendingRetestVersion(stationId: string, taskId: string | undefined): void {
  if (!taskId) return;
  try { localStorage.removeItem(pendingRetestKey(stationId, taskId)); } catch { /* ignore */ }
}

function readStoredDraft(
  stationId: string,
  taskId: string | undefined,
  segmentId: string | undefined,
  stationVersion: number,
): StoredDraft | null {
  if (!taskId) return null;
  try { return readWorkbenchDraft(localStorage, draftContext(stationId, taskId, segmentId), stationVersion); }
  catch { return null; }
}

function listPreviousStoredDrafts(
  stationId: string,
  stationVersion: number,
  taskId: string | undefined,
  segmentId?: string,
): StoredDraft[] {
  if (!taskId) return [];
  try { return listPreviousWorkbenchDrafts(localStorage, draftContext(stationId, taskId, segmentId), stationVersion); }
  catch { return []; }
}

function writeStoredDraft(
  stationId: string,
  taskId: string | undefined,
  stationVersion: number,
  elements: Draft[],
  cycles: number,
  cv: number,
  cycleObservations: CycleDraft[] = [],
  sampleOverrideReason = '',
  segmentId?: string,
): DraftWriteResult | 'no-task' {
  if (!taskId) return 'no-task';
  try {
    return writeWorkbenchDraft(localStorage, draftContext(stationId, taskId, segmentId), {
      v: 1,
      stationVersion,
      savedAt: new Date().toISOString(),
      elements,
      cycles,
      cv,
      cycle_observations: cycleObservations,
      sample_override_reason: sampleOverrideReason,
    });
  } catch { return 'unavailable'; }
}

function clearStoredDraft(
  stationId: string,
  taskId: string | undefined,
  stationVersion: number,
  segmentId?: string,
): void {
  if (!taskId) return;
  try { clearWorkbenchDraft(localStorage, draftContext(stationId, taskId, segmentId), stationVersion); }
  catch { /* Storage may be unavailable in private browsing. */ }
}

function newCycleId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `cycle-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
function newCycleActionKey(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `action-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 服务端视频载入记忆（v3.63）：用 v3.63 的一次真实反馈——转码完载入视频后
 * 切去做别的事，回来（切页/刷新/浏览器休眠后恢复）视频没了，只能重新导入并再等一轮转码。
 *
 * 根因：视频只存在 React 内存（videoUrl / serverName），工作台按工位卸载重挂后即丢；
 * 服务端文件其实还在 storage/videos/<uuid>.mp4，但前端没有任何"这个工位用的哪条视频"的记录。
 *
 * 口径：只记**服务端视频**（uuid.mp4）。本地可直播文件走 object URL（浏览器安全限制下跨会话
 * 无法恢复，只能重新选）；需转码的格式本来就会上传，恢复后零上传、零转码。
 */
const VIDEO_PREFIX = 'ie-wb-video:';
/** 保存后广播：上传在旧页面实例里完成、当前实例已重挂时也能收到并恢复 */
const WB_VIDEO_SAVED_EVENT = 'ie:wb-video-saved';
const SERVER_VIDEO_RE = /^[0-9a-f-]{36}\.mp4$/;
interface StoredVideo { v: 1; name: string; label: string; savedAt: number }

function videoKeyOf(stationId: string, segmentId?: string): string {
  return `${VIDEO_PREFIX}${stationId}${segmentId ? `:segment:${segmentId}` : ''}`;
}

function readStoredVideo(stationId: string, segmentId?: string): StoredVideo | null {
  try {
    const raw = localStorage.getItem(videoKeyOf(stationId, segmentId));
    if (!raw) return null;
    const s = JSON.parse(raw) as Partial<StoredVideo>;
    if (s?.v !== 1 || typeof s.name !== 'string' || !SERVER_VIDEO_RE.test(s.name)) return null;
    return { v: 1, name: s.name, label: typeof s.label === 'string' && s.label ? s.label : s.name, savedAt: Number(s.savedAt) || 0 };
  } catch { return null; }
}

function writeStoredVideo(stationId: string, name: string, label: string, segmentId?: string): void {
  try {
    const payload: StoredVideo = { v: 1, name, label, savedAt: Date.now() };
    localStorage.setItem(videoKeyOf(stationId, segmentId), JSON.stringify(payload));
    // 延到下一拍广播：让当前实例先提交 videoUrl state，避免它自己再走一次恢复（多余请求）
    window.setTimeout(() => {
      try { window.dispatchEvent(new CustomEvent(WB_VIDEO_SAVED_EVENT, { detail: { stationId } })); } catch { /* ignore */ }
    }, 0);
  } catch { /* 隐私模式/配额满：降级为仅当前会话 */ }
}

function clearStoredVideo(stationId: string, segmentId?: string): void {
  try { localStorage.removeItem(videoKeyOf(stationId, segmentId)); } catch { /* ignore */ }
}

/** 本版本要素里真实关联过的服务端视频名（t_element.video_id；过滤 'manual'/'ai-segment' 等哨兵值） */
function elementVideoOf(els: Element[] | undefined): string | null {
  return els?.find((el) => typeof el.video_id === 'string' && SERVER_VIDEO_RE.test(el.video_id))?.video_id ?? null;
}

/** 播放 URL 内嵌令牌（媒体令牌或回退的 access token）的剩余秒数；无 token/非 JWT → null */
function videoUrlTokenLeft(url: string): number | null {
  try {
    const raw = new URL(url, window.location.href).searchParams.get('token');
    if (!raw) return null;
    const parts = raw.split('.');
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof payload.exp === 'number' ? payload.exp - Math.floor(Date.now() / 1000) : null;
  } catch { return null; }
}

/**
 * v3.28 可选视频格式：浏览器能直播的（MP4/H.264、MOV/H.264、WebM/VP8/VP9/AV1）本地直载；
 * 不能直播的（AVI、MKV、FLV、WMV、TS、HEVC、RMVB 等）由工作台自动上传后端 ffmpeg 转码为 MP4 后播放。
 * mime + 扩展名双写：rmvb 等无标准 mime 的格式靠扩展名命中。
 */
const VIDEO_ACCEPT = 'video/mp4,video/quicktime,video/x-matroska,video/avi,video/x-msvideo,video/x-flv,'
  + 'video/webm,video/x-ms-wmv,video/mp2t,'
  + '.mp4,.mov,.m4v,.mkv,.avi,.flv,.webm,.wmv,.ts,.mts,.m2ts,.3gp,.rmvb';

/* 传输条图标（内联 SVG：与文字同色、随字号缩放） */
const IconPlay = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M8 5.2 19 12 8 18.8z" fill="currentColor" /></svg>
);
const IconPause = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
    <rect x="6.5" y="5" width="3.6" height="14" rx="1" fill="currentColor" />
    <rect x="13.9" y="5" width="3.6" height="14" rx="1" fill="currentColor" />
  </svg>
);
const IconPrevFrame = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
    <path d="M18 5.2 8.5 12 18 18.8z" fill="currentColor" /><rect x="5" y="5" width="1.8" height="14" rx="0.9" fill="currentColor" />
  </svg>
);
const IconNextFrame = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
    <path d="M6 5.2 15.5 12 6 18.8z" fill="currentColor" /><rect x="17.2" y="5" width="1.8" height="14" rx="0.9" fill="currentColor" />
  </svg>
);
const IconTrash = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
    <path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const IconSplit = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
    <circle cx="6.5" cy="17.5" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
    <circle cx="6.5" cy="6.5" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
    <path d="M9 8.4 20 17M9 15.6 20 7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);
/** P0-1 图标纪律：emoji 禁作功能图标——顶栏工具箱按钮用统一描边 SVG（16px 内联级） */
const IconToolbox = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
    <rect x="3" y="8" width="18" height="12" rx="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
    <path d="M9 8V6.5A2.5 2.5 0 0 1 11.5 4h1A2.5 2.5 0 0 1 15 6.5V8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    <path d="M3 13h18" stroke="currentColor" strokeWidth="1.8" />
    <path d="M10.5 13v2.6h3V13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
  </svg>
);
/** 清单「缺对象」徽标（红色警示三角，统一描边，随字号缩放） */
const IconWarnTri = () => (
  <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true" style={{ verticalAlign: '-1px' }}>
    <path d="M12 3.5 22 20H2z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    <path d="M12 10v4.4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <circle cx="12" cy="17.2" r="0.6" fill="currentColor" />
  </svg>
);

/** 时间码：mm:ss.mmm（毫秒级——帧进步长 16.7/33.4ms 才能被分辨） */
const fmtTime = (ms: number) => {
  const total = Math.max(0, Math.round(ms)) / 1000;
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
};

/** 时间码（时:分:秒.毫秒）：hh:mm:ss.mmm，如 00:04:16.056——清单起点/止点列用（含小时位，便于长视频定位） */
const fmtTimecode = (ms: number) => {
  const total = Math.max(0, Math.round(ms));
  const h = Math.floor(total / 3600000);
  const m = Math.floor((total % 3600000) / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const msPart = total % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(msPart).padStart(3, '0')}`;
};

/** 描述是否退化为「纯动词」（去 VA 标记、去空白后 = 类型动词本身，无对象/位置等实质内容）。
 *  与后端 validation.ts 的 isBareVerb 同口径——「漏填作业内容」的精确信号。 */
const isBareVerbDesc = (type: string, desc: string) =>
  (desc ?? '').replace(/\[VA(改判|确认)\|[^\]]*\]/g, '').replace(/\s+/g, '') === type.replace(/\s+/g, '');

/**
 * 时间码解析（v3.57 起/止点字段用）：把「03:45.021 / 03:45 / 纯毫秒数字」解析回毫秒。
 * 返回 null = 非法输入（调用方保留原值并提示）。
 */
const parseTimecode = (text: string): number | null => {
  const t = String(text ?? '').trim();
  if (t === '') return null;
  // 纯数字 → 当作毫秒（兼容旧输入习惯）
  if (/^\d+(\.\d+)?$/.test(t)) {
    const ms = Number(t);
    return Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : null;
  }
  // mm:ss.mmm / mm:ss / hh:mm:ss.mmm
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/.exec(t);
  if (!m) return null;
  const h = m[1] ? Number(m[1]) : 0;
  const mm = Number(m[2]);
  const ss = Number(m[3]);
  const msPart = m[4] ? Number(m[4].padEnd(3, '0')) : 0;
  if (ss >= 60 || mm >= 60) return null;
  return ((h * 60 + mm) * 60 + ss) * 1000 + msPart;
};

/** 起/止点时间码输入字段（受控文本：聚焦可自由编辑 mm:ss.mmm，失焦/回车解析回毫秒）。 */
function TimecodeField({ label, value, onCommit, disabled, required }: {
  label: string; value: number; onCommit: (ms: number) => void; disabled?: boolean; required?: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const errorId = useId();
  // 外部值变化（非编辑中）→ 刷新文本
  const editing = text !== null;
  const shown = editing ? text : fmtTime(value);
  return (
    <label className="wb-field">
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        className="mono"
        disabled={disabled}
        required={required}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        value={shown}
        title="时间码 mm:ss.mmm（如 03:45.021），也可直接输入毫秒数字"
        onFocus={() => setText(fmtTime(value))}
        onChange={(e) => { setText(e.target.value); setInvalid(false); }}
        onBlur={() => {
          const parsed = text === null ? null : parseTimecode(text);
          setText(null);
          if (parsed !== null) {
            setInvalid(false);
            onCommit(parsed);
          } else if (text !== null && text.trim()) {
            setInvalid(true);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            (e.target as HTMLInputElement).blur();
          } else if (e.key === 'Escape') {
            setText(null);
            setInvalid(false);
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      {invalid && <small id={errorId} className="wb-timecode-error" role="alert">时间码格式无效，未应用本次输入</small>}
    </label>
  );
}

/**
 * 分解工作台（v3.5 · 精密分解台）。
 * 单屏工作室布局：深色监看区（视频+传输条+记录动作）｜属性检查器（可滚动常驻）｜工作区（时间线/清单页签）｜粘底交付条。
 * 快捷键只在 ? 帮助浮层中展示，界面控件仅保留 title 提示（不占版面）；关键指标本地即时计算，减少跨页查看。
 */
export default function WorkbenchPage({ stationId, taskId }: { stationId: string; taskId?: string }) {
  const { can } = useAuth();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [activeSegmentId, setActiveSegmentId] = useState<string | null>(null);
  const loadedRef = useRef<Loaded | null>(null);
  const activeSegmentIdRef = useRef<string | null>(null);
  const segmentWorkspaceRef = useRef(new Map<string, SegmentWorkspaceSnapshot>());
  useLayoutEffect(() => {
    loadedRef.current = loaded;
    activeSegmentIdRef.current = activeSegmentId;
  }, [activeSegmentId, loaded]);
  const [draft, setDraft] = useState<Draft[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [lastReusedCandidateId, setLastReusedCandidateId] = useState<string | null>(null);
  useEffect(() => { setLastReusedCandidateId(null); }, [stationId, taskId]);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [draftSaveState, setDraftSaveState] = useState<DraftSaveState>('clean');
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [previousDrafts, setPreviousDrafts] = useState<StoredDraft[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [warnings, setWarnings] = useState<ValidationIssue[]>([]);
  const [busy, setBusy] = useState(false);
  /** v3.45 手工分解线「AI自动识别浪费」：进行态 + 结果链接（toast 内「前往浪费识别 →」） */
  const [wasteBusy, setWasteBusy] = useState(false);
  const [wasteLink, setWasteLink] = useState<string | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoName, setVideoName] = useState<string | null>(null);
  /** SPEC-VID-P0：服务端视频文件名（uuid.mp4；本地 object URL 时为 null）——派生轮询的键 */
  const [serverName, setServerName] = useState<string | null>(null);
  /** 分析代理是否已就绪并接管 src（all-intra，J/L 逐帧精确；未就绪回退原始 file/:name） */
  const [proxyActive, setProxyActive] = useState(false);
  /** 上传进度 0-100（直传/分片统一口径；转码浮层展示，>8MB 大文件不再干等） */
  const [uploadPct, setUploadPct] = useState(0);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [showHelp, setShowHelp] = useState(false);
  const [batchVideoPreparationOpen, setBatchVideoPreparationOpen] = useState(false);
  const [modePreference, setModePreference] = useState(() =>
    readWorkbenchModePreference(() => localStorage.getItem(WORKBENCH_MODE_STORAGE_KEY)));
  const beginnerMode = modePreference.mode === 'guided';
  const toggleBeginnerMode = () => {
    const mode = beginnerMode ? 'efficient' : 'guided';
    const persistenceAvailable = writeWorkbenchModePreference(
      mode,
      (value) => localStorage.setItem(WORKBENCH_MODE_STORAGE_KEY, value),
    );
    setModePreference({ mode, persistenceAvailable });
  };
  const [panelTab, setPanelTab] = useState<'timeline' | 'list'>('timeline');
  const [durationEdit, setDurationEdit] = useState<{ key: string; value: string } | null>(null);
  /* 时间线条默认展开：与属性检查器同屏并存（填属性、拖边界互不遮挡）；要更大画面时一键收起 */
  const [tlOpen, setTlOpen] = useState(true);
  /** 短暂提示（"已记录 #3 …"），2 秒后自动消失 */
  const [flash, setFlash] = useState<string | null>(null);
  /** 结构化描述草稿（跨要素保留：流水线重复动作只改差异字段）。
   *  字段集合由所选类型的「描述格式」动态决定（动作标准 MS：拿取=对象/于/位置/距离；目检=对象/属性…） */
  const [sdValues, setSdValues] = useState<Record<string, string>>({});
  /** 其他类型的自定义动作词保存在描述首段；持久化时仍归类为「其他」。 */
  const [sdCustomVerb, setSdCustomVerb] = useState('');
  /** 动作行程（部位档：手指/手腕/前臂/大臂/肩/躯干/眼/头/腿/脚——视频场景的主力行程标识；
   *  手臂档对应 MTM 动作等级 1~5，目视类走眼/头/躯干，脚操作走腿/脚） */
  const [sdReach, setSdReach] = useState('');
  /**
   * 对象继承「请确认」标注（v3.26，IE 专家团三级预填策略第 2 级）：
   * conditional 级（检查后 NG 返工/设备边界/工具耗材/拆包装续作）预填对象后挂此提示，
   * 与选中要素 key 绑定（换要素自动失效）；用户改写对象字段即视为已确认、清除提示。
   */
  const [carryHint, setCarryHint] = useState<{ key: string; msg: string } | null>(null);
  /** 片段播放预卷：起点前 0.4s 起播，留出动作准备过程的观察余量 */
  const PREROLL_MS = 400;
  /** 片段循环开关（v3.22）：默认**单次**——播到止点即停（分解主路径是"播一遍看边界"）；
   *  核对边界反复看时再开循环。开关布置在倍率按钮同一行。 */
  const [segLoop, setSegLoop] = useState(false);
  const segLoopRef = useRef(false);
  useEffect(() => { segLoopRef.current = segLoop; }, [segLoop]);
  /** 手别延续（用户反馈）：新要素默认"双手"，选定 L/R 后后续要素沿用，省去逐要素点选 */
  const [handMemo, setHandMemo] = useState<'L' | 'R' | 'B'>('B');
  /** 片段播放：选中要素后播放仅限其起止范围（循环），用于单动作边界核对；取消选中即恢复全片 */
  const segEndRef = useRef<number | null>(null);
  /** 单次片段已自然播完；不能靠 currentTime 推断，它可能滞后于已呈现帧。 */
  const segFinishedRef = useRef(false);
  const selRef = useRef<Draft | null>(null);
  /** 快捷工具箱（v3.20，Ctrl+K）：命令面板式可调用工具箱，业务逻辑全部复用既有 handler */
  const [toolboxOpen, setToolboxOpen] = useState(false);
  /** 删除撤销（单级）：保留被删要素与原始位置 8 秒 */
  const [lastDeleted, setLastDeleted] = useState<{
    item: Draft;
    index: number;
    shifted: RippleShift<Draft>[];
  } | null>(null);
  /** 循环复用撤销（单级）：恢复目标循环覆盖前的要素、选中项和模板关联。 */
  const [lastCycleReuse, setLastCycleReuse] = useState<{
    targetCycleId: string;
    draft: Draft[];
    selectedKey: string | null;
    templateId: string | undefined;
  } | null>(null);
  const cycleReuseUndoTimerRef = useRef<number | null>(null);
  const [showReuse, setShowReuse] = useState(false);
  const [showStationReuse, setShowStationReuse] = useState(false);
  const [stationReuseSearch, setStationReuseSearch] = useState('');
  /** 使时间段连续：右键时间线片段后弹出，记录目标片段 + 鼠标坐标（null=关闭）。对齐其起点到相邻上一片段止点 */
  const [contiguousTarget, setContiguousTarget] = useState<{ el: Draft; x: number; y: number } | null>(null);
  /** 复用来源：同线其他工位（有要素的） */
  const [siblings, setSiblings] = useState<{ station_id: string; station_code?: string; name: string; element_count: number }[]>([]);
  const [reuseMode, setReuseMode] = useState<'append' | 'replace'>('append');
  /** 复用是否连带评比/宽放（默认不连带——防跨工位 ST 虚假一致，复用后须按本工位重新评定） */
  const [reuseCopyRating, setReuseCopyRating] = useState(false);
  const [reuseBusy, setReuseBusy] = useState(false);
  /* ---- 批量评定（工时专家会审 P0-1：按"操作者×循环"集中评定，根治逐要素全默认到底）---- */
  const [showBatch, setShowBatch] = useState(false);
  const [batchRating, setBatchRating] = useState(1.0);
  const [batchAllowance, setBatchAllowance] = useState(0.02);
  /** 自定义档的输入文本：用文本态承接逐字输入，避免中间态被受控 number 覆盖。 */
  const [batchRatingText, setBatchRatingText] = useState('1.00');
  const [batchAllowanceText, setBatchAllowanceText] = useState('2');
  /** 应用范围：unrated=只填没动过的（默认，零风险）；all=全部要素 */
  const [batchScope, setBatchScope] = useState<'unrated' | 'all'>('unrated');
  /** 西屋法四因子简化五档（代数和+1.0）；宽放率含 2% 默认值及常用档位 */
  const RATING_TIERS: { v: number; label: string; hint: string }[] = [
    { v: 0.85, label: '明显偏慢', hint: '动作迟疑、找料、来回确认，节奏明显拖' },
    { v: 0.90, label: '略慢', hint: '比正常慢一点，动作连续不发慌' },
    { v: 1.00, label: '正常', hint: '合格操作工的自然节奏，能维持一整天' },
    { v: 1.05, label: '偏快', hint: '熟练流畅，明显比常人快，方法没变' },
    { v: 1.10, label: '显著快', hint: '老手级；再快要查是不是方法/治具不同——那是改善点，不是系数' },
  ];
  const ALLOWANCE_TIERS: { v: number; label: string; hint: string }[] = [
    { v: 0.02, label: '默认', hint: '工作台新要素与批量评定的默认宽放率' },
    { v: 0.10, label: '轻', hint: '坐姿轻手工、负荷小、环境正常' },
    { v: 0.15, label: '中', hint: '常规装配、少量搬运，多数工位在这档' },
    { v: 0.20, label: '重', hint: '常搬 5~15kg，或站姿为主、间歇用力' },
    { v: 0.25, label: '特重', hint: '大件重搬、高温噪音环境，需本厂抽样复核' },
  ];
  const pickRating = (v: number) => { setBatchRating(v); setBatchRatingText(v.toFixed(2)); };
  const pickAllowance = (v: number) => { setBatchAllowance(v); setBatchAllowanceText(String(Math.round(v * 100))); };
  const parseRatingText = (text: string): number | null => {
    if (!text.trim()) return null;
    const value = Number(text);
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  const parseAllowanceText = (text: string): number | null => {
    if (!text.trim()) return null;
    const value = Number(text);
    return Number.isFinite(value) && value >= 0 ? value / 100 : null;
  };
  const commitRatingText = () => {
    const value = parseRatingText(batchRatingText);
    if (value !== null) pickRating(value);
  };
  const commitAllowanceText = () => {
    const value = parseAllowanceText(batchAllowanceText);
    if (value !== null) pickAllowance(value);
  };
  const personDraft = draft.filter((d) => d.actor_kind !== 'machine');
  const unratedCount = personDraft.filter((d) => !d.rated).length;
  const batchCount = personDraft.filter((d) => d.rated === 'batch').length;
  const handRatedCount = personDraft.filter((d) => d.rated === 'hand').length;
  /** 范围=全部且将命中手工评定值 → 面板内联警示（不弹窗） */
  const batchOverwrite = batchScope === 'all' && handRatedCount > 0;
  const applyBatch = () => {
    const cover = batchScope === 'all' ? personDraft : personDraft.filter((d) => !d.rated);
    if (cover.length === 0) { setFlash('没有可应用的要素'); setTimeout(() => setFlash(null), 2000); return; }
    const rating = parseRatingText(batchRatingText);
    const allowance = parseAllowanceText(batchAllowanceText);
    if (rating === null) {
      setFlash('评比系数须为大于 0 的有效数值');
      setTimeout(() => setFlash(null), 2500);
      return;
    }
    if (allowance === null) {
      setFlash('宽放率须为大于等于 0 的有效数值');
      setTimeout(() => setFlash(null), 2500);
      return;
    }
    pickRating(rating); pickAllowance(allowance);
    const covered = new Set(cover.map((d) => d.key));
    setSubmitted(false); // v3.45 草稿脏检查（P1-1）：批量评定改变 ST 口径，复位 submitted
    setDraft((prev) => prev.map((d) => (covered.has(d.key) ? { ...d, rating, allowance, rated: 'batch' as const } : d)));
    setFlash(`已批量评定 ${covered.size} 个要素：${rating.toFixed(2)} / ${Math.round(allowance * 100)}%`);
    setTimeout(() => setFlash(null), 2500);
    setShowBatch(false);
  };
  const descRef = useRef<HTMLInputElement>(null);
  /** 帧率是否已校准（每个视频只采一次） */
  const fpsSampled = useRef(false);
  /** 切换视频时重置帧率与采样标记（服务端 canonical fps 已供数时不回落 30，防代理切源后丢帧率） */
  useEffect(() => { fpsSampled.current = false; setFps(serverFpsRef.current ?? 30); }, [videoUrl]);
  const [cycles, setCycles] = useState(3);
  const [cv, setCv] = useState(0.1);
  const [samplePolicyState, setSamplePolicyState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; policy: WorkbenchCycleSamplePolicy }
    | { status: 'unavailable'; message: string }
  >({ status: 'loading' });
  const [sampleParamsDraftKey, setSampleParamsDraftKey] = useState<string | null>(null);
  const [cycleObservations, setCycleObservations] = useState<CycleDraft[]>([]);
  const [cyclePanelOpen, setCyclePanelOpen] = useState(false);
  /** 每个循环行的「模板/复用」折叠区是否展开（默认收起，避免模板字段常驻撑高行高） */
  const [cycleMoreOpen, setCycleMoreOpen] = useState<Record<string, boolean>>({});
  const [showPeriodicModal, setShowPeriodicModal] = useState(false);
  const [sampleOverrideReason, setSampleOverrideReason] = useState('');
  const [cycleTemplates, setCycleTemplates] = useState<CycleTemplate[]>([]);
  const [cycleMetrics, setCycleMetrics] = useState<CycleMetrics | null>(null);
  const canReadSamplePolicy = can('rule:read');
  useEffect(() => {
    let active = true;
    if (!canReadSamplePolicy) {
      setSamplePolicyState({
        status: 'unavailable',
        message: '当前账号不能读取样本规则；提交校验时由服务器判定门槛。',
      });
      return () => { active = false; };
    }

    setSamplePolicyState({ status: 'loading' });
    api.rules.content('cycle_sample_policy')
      .then((result) => {
        const policy = parseWorkbenchCycleSamplePolicy(result.content);
        if (!policy) throw new Error('活动循环样本规则内容无效。');
        if (active) setSamplePolicyState({ status: 'ready', policy });
      })
      .catch((cause: unknown) => {
        if (!active) return;
        const message = cause instanceof Error ? cause.message : '未知错误';
        setSamplePolicyState({
          status: 'unavailable',
          message: `读取活动循环样本规则失败：${message}`,
        });
      });
    return () => { active = false; };
  }, [canReadSamplePolicy]);
  useEffect(() => { setShowPeriodicModal(false); }, [stationId, taskId]);
  /**
   * 新片段默认时长（秒，v3.26 用户反馈：连续生成时新片段需有合理默认时长且可按需调整）。
   * 交付参数区可改，localStorage 持久化——分解一个工位期间通常恒定，跨工位沿用。
   */
  const [newDurS, setNewDurS] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('wb-new-dur'));
      return Number.isFinite(v) && v > 0 && v <= 60 ? v : 1;
    } catch { return 1; }
  });
  useEffect(() => { try { localStorage.setItem('wb-new-dur', String(newDurS)); } catch { /* 隐私模式静默 */ } }, [newDurS]);
  const videoRef = useRef<HTMLVideoElement>(null);
  /** videoUrl 的同步镜像：异步自救（媒体令牌重签后换源）时判断"是否已是同一地址"，避免二次重载 */
  const videoUrlRef = useRef<string | null>(null);
  /** 服务端 canonical fps（index 派生 meta 供数；ADR-VID-001 决策 6：服务端优先，rVFC 采样降级为交叉校验） */
  const serverFpsRef = useRef<number | null>(null);
  /**
   * 服务端关键帧清单（P0.5，keyframeList 服务端来源落地）：index.json 载荷的 keyframes
   * （源视频 I 帧时刻 ms，升序）→ 秒数组。非代理视频（代理未就绪回退 / 无派生）的
   * snapToFrameGrid 吸附基准从「1/fps 均匀网格」升级为「最近真实 I 帧」——GOP 吸附不漂移。
   * 代理就绪后不参与吸附（all-intra 逐帧精确），但保留状态不回退。
   */
  const [keyframesSec, setKeyframesSec] = useState<number[]>([]);
  const keyframesRef = useRef<number[]>([]);
  /** 帧步进吸附引擎（SPEC-VID-P0 §6：J 键步进 / L 松开停帧吸附走引擎；K 播放暂停维持现状） */
  const engine = useVideoEngine();
  /**
   * 视频真实帧率（默认 30）。浏览器无法直接读 fps，只能靠 requestVideoFrameCallback
   * 采样相邻帧的 mediaTime 差值取中位数推断，再吸附到常见档位（24/25/29.97/30/50/59.94/60）。
   * 帧进、帧号、拖拽吸附、分割最小长度全部以 frameMs 为准——不再写死 33ms。
   */
  const [fps, setFps] = useState(30);
  const frameMs = 1000 / fps;
  /** 视频原始宽高比（16/9 等）：画面按此比例在监看区内取最大可比尺寸，消除黑边 */
  const [videoAr, setVideoAr] = useState(16 / 9);
  const wbRef = useRef<HTMLDivElement>(null);
  /** 主区（视频舞台 + 检查器）：实测高度反推舞台宽度，让画面不留黑边 */
  const mainRef = useRef<HTMLDivElement>(null);
  /** 监看区屏幕容器（视频画面在此容器内取最大等比帧） */
  const screenRef = useRef<HTMLDivElement>(null);
  /** 舞台宽度（px）：由主区实测高度 × 画面宽高比反推（null = 交给 CSS 兜底） */
  const [stageW, setStageW] = useState<number | null>(null);
  /** 检查器折叠态：收起时视频舞台占满主区宽度，获得最大监看视野 */
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  /** v3.19 版本区展开态（有效版本超过 VER_PAGE 条时先折到最近 N 条，防"一长串版本号"吓人） */
  const [verExpanded, setVerExpanded] = useState(false);
  const VER_PAGE = 8;
  /** 实测适配后的视频帧尺寸（px）：容器内不留黑边的最小 letterbox */
  const [videoBox, setVideoBox] = useState<{ w: number; h: number } | null>(null);
  const [isFull, setIsFull] = useState(false);
  /** 拖拽边界时的磁吸反馈：参考线位置 + 光标旁时间提示（行业惯例：ELAN/Premiere 边缘吸附） */
  const [dragInfo, setDragInfo] = useState<{ snapMs: number | null; x: number; y: number; text: string } | null>(null);
  const lanesRef = useRef<{ [key: string]: HTMLDivElement | null }>({});
  /* ---- v3.49 时间线横向自动跟随（用户需求）：要素片段增多后新增片段被右侧边缘遮挡 ---- */
  /** 时间线横向滚动容器（.timeline-wrap.wb-tl） */
  const tlWrapRef = useRef<HTMLDivElement | null>(null);
  /** 上次观察到的草稿右缘（ms）：load 灌入存量只记基线不滚动，之后仅「增长」才跟随 */
  const tlEdgeRef = useRef(0);
  /** 拖拽进行中：抑制跟随（块在指针下，容器滚动会与 pointermove 形成抖动反馈） */
  const draggingRef = useRef(false);
  /** 右缘已增长但当时无容器可滚（时间线收起/在清单页签）→ 切回时间线时补跟随 */
  const tlPendingRef = useRef(false);
  /** 循环复用时待定位的首个复制片段起点 */
  const tlPendingFocusMsRef = useRef<number | null>(null);
  const [tlFocusRequest, setTlFocusRequest] = useState(0);
  /** 最新草稿镜像：pointerup 等非渲染时机也能按当前数据计算右缘 */
  const draftRef = useRef<Draft[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const draftBackupFileRef = useRef<HTMLInputElement>(null);
  /**
   * v3.28 格式兼容回退三件套：
   *  - pendingFileRef：当前载入的文件引用——浏览器直播失败（MediaError 3/4）时上传后端转码
   *  - objectUrlRef：本地 object URL（换视频时释放，防累积；服务端视频时为 null）
   *  - serverTriedRef：同一文件只走后端一次（转码失败→明确报错，不循环重试）
   */
  const pendingFileRef = useRef<File | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  useEffect(() => () => {
    const urls = new Set([
      objectUrlRef.current,
      ...[...segmentWorkspaceRef.current.values()].map((snapshot) => snapshot.objectUrl),
    ].filter((url): url is string => Boolean(url)));
    urls.forEach((url) => URL.revokeObjectURL(url));
  }, []);
  const serverTriedRef = useRef(false);
  /** 网络错误只自动刷新鉴权一次（服务端视频 ?token= 有效 15min，长时间分解会过期） */
  const netRetriedRef = useRef(false);
  /** 服务端转码中进行态（显示源文件名）：浮层提示，避免用户面对黑屏以为卡死 */
  const [videoConverting, setVideoConverting] = useState<string | null>(null);
  const [streamMeta, setStreamMeta] = useState<DerivativeMeta | null>(null);
  const [mp4Meta, setMp4Meta] = useState<DerivativeMeta | null>(null);
  const [transcodeEstimate, setTranscodeEstimate] = useState<{
    sample_seconds: number;
    estimate_seconds_min: number;
    estimate_seconds_max: number;
    encoder: string;
  } | null>(null);
  const [estimateBusy, setEstimateBusy] = useState(false);
  const [fullTranscodeBusy, setFullTranscodeBusy] = useState(false);
  const [streamPlaybackError, setStreamPlaybackError] = useState<string | null>(null);

  /** 播放速度档位（慢放是精细分解的刚需：0.25x 看快速动作） */
  const SPEED_STEPS = [0.25, 0.5, 0.75, 1] as const;

  const canWrite = can('element:write') && Boolean(taskId);
  const canRetest = can('station:retest') && Boolean(taskId);
  const taskQuery = taskId ? `?task_id=${encodeURIComponent(taskId)}` : '';
  const currentDraftKey = taskId && activeSegmentId
    ? draftKeyOf(stationId, taskId, activeSegmentId)
    : null;
  const manualWasteQuery = `?source=manual${taskId ? `&task_id=${encodeURIComponent(taskId)}` : ''}`;

  const load = useCallback(async (opts?: { discardLocal?: boolean; version?: number }) => {
    setPreviousDrafts([]);
    const [station, taskDetail] = await Promise.all([
      api.station(stationId, taskId),
      taskId ? api.taskDetail(taskId) : Promise.resolve(null),
    ]);
    const taskStationLink = taskDetail?.stations.find((link) => link.station_id === stationId);
    const selectedVersion = Number(taskStationLink?.bol_version) || station.version;
    let requestedVersion = opts?.version;
    if (!requestedVersion && taskId) {
      const pending = readPendingRetestVersion(stationId, taskId);
      if (pending && pending > selectedVersion) requestedVersion = pending;
      else if (pending) clearPendingRetestVersion(stationId, taskId);
    }
    const [elementRes, versions, templates] = await Promise.all([
      api.elements(stationId, requestedVersion, taskId),
      api.stationVersions(stationId, taskId),
      api.cycleTemplates(stationId, taskId),
    ]);
    const storedSegments = opts?.discardLocal ? [] : readStoredSegments(stationId, taskId);
    const serverSegments = elementRes.segments ?? [];
    const segments: WorkSegmentRecord[] = serverSegments.length
      ? serverSegments.map((segment) => {
        const stored = storedSegments.find((item) => item.segment_id === segment.segment_id);
        return {
          ...segment,
          segment_name: stored?.segment_name ?? segment.segment_name,
          segment_kind: stored?.segment_kind ?? segment.segment_kind,
          video_id: stored?.video_id ?? segment.video_id,
          include_in_ct: stored?.include_in_ct ?? segment.include_in_ct,
        };
      })
      : storedSegments.length
        ? storedSegments.map((segment, index) => ({
          ...segment,
          cycles: index === 0 ? elementRes.cycles ?? [] : [],
          elements: index === 0 ? elementRes.elements : [],
        }))
        : [{
          segment_id: newCycleId(),
          segment_no: 1,
          segment_name: '作业段 1',
          segment_kind: 'per_piece' as const,
          video_id: null,
          is_required: 1,
          include_in_ct: 1,
          cycles: elementRes.cycles ?? [],
          elements: elementRes.elements,
        }];
    const knownSegmentIds = new Set(segments.map((segment) => segment.segment_id));
    for (const stored of storedSegments) {
      if (knownSegmentIds.has(stored.segment_id)) continue;
      segments.push({ ...stored, cycles: [], elements: [] });
    }
    segments.sort((a, b) => Number(a.segment_no) - Number(b.segment_no));
    writeStoredSegments(stationId, taskId, segments.map((segment) => ({
      segment_id: segment.segment_id,
      segment_no: segment.segment_no,
      segment_name: segment.segment_name,
      segment_kind: segment.segment_kind,
      video_id: segment.video_id,
      is_required: segment.is_required,
      include_in_ct: segment.include_in_ct,
    })));
    const activeSegment = segments[0];
    const legacyFallback = serverSegments.length === 0 && storedSegments.length === 0;
    const stageElements = activeSegment.elements.length
      ? activeSegment.elements
      : legacyFallback ? elementRes.elements : [];
    const serverCycles = (activeSegment.cycles.length
      ? activeSegment.cycles
      : legacyFallback ? elementRes.cycles ?? [] : []).map(cycleDraftFromObservation);
    const nextLoaded: Loaded = {
      station: { ...station, version: elementRes.version },
      // 作业模式属于任务-工位本身：复测修订沿用同一工位性质，不因版本切换回落到“未指定”
      operationMode: taskStationLink ? taskStationLink.operation_mode ?? 'person_only' : null,
      elements: stageElements,
      cycles: serverCycles,
      versions,
      segments,
      line: elementRes.version_line ?? 'manual',
      lineNo: elementRes.line_version ?? 1,
    };
    loadedRef.current = nextLoaded;
    setLoaded(nextLoaded);
    activeSegmentIdRef.current = activeSegment.segment_id;
    setActiveSegmentId(activeSegment.segment_id);
    segmentWorkspaceRef.current.clear();
    setCycleTemplates(templates);
    const serverDraft: Draft[] = stageElements.map(draftFromElement);
    /* 本地草稿恢复：版本一致即可恢复，空要素草稿也可能包含循环或样本参数修改。
       提交成功后调用方传 discardLocal:true（此时草稿已清除，双保险）。 */
    const local = opts?.discardLocal
      ? null
      : readStoredDraft(stationId, taskId, activeSegment.segment_id, elementRes.version)
        ?? (legacyFallback ? readStoredDraft(stationId, taskId, undefined, elementRes.version) : null);
    setPreviousDrafts(listPreviousStoredDrafts(stationId, elementRes.version, taskId, activeSegment.segment_id));
    const restore = !!local && local.stationVersion === elementRes.version;
    if (restore) {
      /* 草稿只存人工编辑内容；服务端已有的 AI 要素必须并回来（AI 成果不可丢），
         合并后按起点重排 seq——seq 只是序号，提交时服务端会按排序重赋。 */
      const localKeys = new Set(local!.elements.map((e) => e.key));
      const missingAi = serverDraft.filter((d) => d.source === 'ai_assisted' && !localKeys.has(d.key));
      const merged = [...local!.elements, ...missingAi]
        .sort((a, b) => a.start_ms - b.start_ms)
        .map((e, i) => ({ ...e, seq: i + 1 }));
      setDraft(merged);
      setCycles(local!.cycles);
      setCv(local!.cv);
      setSampleParamsDraftKey(draftKeyOf(stationId, taskId ?? '', activeSegment.segment_id));
      setCycleObservations((local!.cycle_observations ?? serverCycles)
        .map((cycle) => ({
          ...cycle,
          good_qty: Number(cycle.good_qty ?? 1),
          include_in_stats: cycle.status === 'abnormal' || cycle.status === 'incomplete'
            ? false
            : cycle.include_in_stats,
        })));
      setSampleOverrideReason(local!.sample_override_reason ?? '');
      setMsg(`已恢复本地草稿（${new Date(local!.savedAt).toLocaleString()}，${local!.elements.length} 条）`
        + `${missingAi.length > 0 ? `；已保留服务端 ${missingAi.length} 条 AI 要素` : ''}——尚未提交到服务端的内容。`);
    } else {
      setDraft(serverDraft);
      setCycles(3);
      setCv(0.1);
      setCycleObservations(serverCycles);
      setSampleOverrideReason('');
      setSampleParamsDraftKey(null);
    }
    /* v3.49 自动跟随基线：存量灌入只记右缘不滚动（否则打开工作台时间线跳到最右端） */
    tlEdgeRef.current = stageElements
      .filter((element) => element.activity_kind !== 'periodic')
      .reduce((m, el) => Math.max(m, elEndMs(el)), 0);
    setSelected(null);
  }, [stationId, taskId]);

  useEffect(() => { load().catch((err) => setError(err.message)); }, [load]);

  const activeSegment = loaded?.segments.find((segment) => segment.segment_id === activeSegmentId) ?? null;
  const storeSegmentManifest = (segments: WorkSegmentRecord[]) => writeStoredSegments(
    stationId, taskId, segments.map((segment) => ({
      segment_id: segment.segment_id,
      segment_no: segment.segment_no,
      segment_name: segment.segment_name,
      segment_kind: segment.segment_kind,
      video_id: segment.video_id,
      is_required: segment.is_required,
      include_in_ct: segment.include_in_ct,
    })),
  );
  const saveBatchVideo = useCallback((
    targetStationId: string,
    segmentId: string | null,
    name: string,
    label: string,
  ) => {
    if (targetStationId === stationId && segmentId) {
      const current = loadedRef.current;
      if (current) {
        const segments = current.segments.map((segment) => segment.segment_id === segmentId
          ? { ...segment, video_id: name }
          : segment);
        const nextLoaded = { ...current, segments };
        loadedRef.current = nextLoaded;
        setLoaded(nextLoaded);
        writeStoredSegments(stationId, taskId, segments.map((segment) => ({
          segment_id: segment.segment_id,
          segment_no: segment.segment_no,
          segment_name: segment.segment_name,
          segment_kind: segment.segment_kind,
          video_id: segment.video_id,
          is_required: segment.is_required,
          include_in_ct: segment.include_in_ct,
        })));
      }
    }
    writeStoredVideo(targetStationId, name, label, segmentId ?? undefined);
    const isCurrentTarget = targetStationId === stationId
      && (!segmentId || segmentId === activeSegmentIdRef.current);
    if (isCurrentTarget && !label.includes('等待 MP4 H.264 转码')) {
      const oldObjectUrl = objectUrlRef.current;
      if (oldObjectUrl) URL.revokeObjectURL(oldObjectUrl);
      objectUrlRef.current = null;
      pendingFileRef.current = null;
      serverTriedRef.current = false;
      netRetriedRef.current = false;
      setUploadPct(0);
      serverFpsRef.current = null;
      keyframesRef.current = [];
      setKeyframesSec([]);
      fpsSampled.current = false;
      void ensureMediaToken(name).then(() => {
        setVideoUrl(videoFileUrl(name));
        setVideoName(label);
        setServerName(name);
        setProxyActive(false);
        setStreamMeta(null);
        setMp4Meta(null);
        setTranscodeEstimate(null);
        setPlayhead(0);
        setPlaying(false);
      }).catch((error) => {
        setError(`视频已上传，但无法载入媒体令牌：${(error as Error).message}`);
      });
    }
  }, [stationId, taskId]);
  const rememberActiveSegment = () => {
    if (!activeSegmentId || !loaded) return;
    segmentWorkspaceRef.current.set(activeSegmentId, {
      draft, cycles, cv, cycleObservations, sampleOverrideReason,
      videoUrl, videoName, serverName,
      objectUrl: serverName ? null : objectUrlRef.current,
    });
    writeStoredDraft(stationId, taskId, loaded.station.version, draft, cycles, cv,
      cycleObservations, sampleOverrideReason, activeSegmentId);
  };
  const activateSegment = (segmentId: string, segments = loaded?.segments ?? []) => {
    if (!loaded || segmentId === activeSegmentId) return;
    rememberActiveSegment();
    const target = segments.find((segment) => segment.segment_id === segmentId);
    if (!target) return;
    const cached = segmentWorkspaceRef.current.get(segmentId);
    const stored = cached ? null : readStoredDraft(stationId, taskId, segmentId, loaded.station.version);
    setPreviousDrafts(listPreviousStoredDrafts(stationId, loaded.station.version, taskId, segmentId));
    const restoreLocal = Boolean(stored && stored.stationVersion === loaded.station.version);
    const nextDraft = cached?.draft
      ?? (restoreLocal ? stored!.elements : target.elements.map(draftFromElement));
    const nextCycles = cached?.cycleObservations
      ?? (restoreLocal ? stored!.cycle_observations ?? target.cycles.map(cycleDraftFromObservation)
        : target.cycles.map(cycleDraftFromObservation));
    const nextVideo = cached?.videoUrl ?? null;
    const nextServerName = cached?.serverName ?? null;
    objectUrlRef.current = cached?.objectUrl ?? null;
    videoUrlRef.current = nextVideo;
    activeSegmentIdRef.current = segmentId;
    setActiveSegmentId(segmentId);
    const nextLoaded: Loaded = {
      ...loaded,
      segments,
      elements: target.elements,
      cycles: target.cycles.map(cycleDraftFromObservation),
    };
    loadedRef.current = nextLoaded;
    setLoaded(nextLoaded);
    setDraft(nextDraft);
    setCycles(cached?.cycles ?? (restoreLocal ? stored!.cycles : 3));
    setCv(cached?.cv ?? (restoreLocal ? stored!.cv : 0.1));
    setCycleObservations(nextCycles);
    setSampleOverrideReason(cached?.sampleOverrideReason
      ?? (restoreLocal ? stored!.sample_override_reason ?? '' : ''));
    setSampleParamsDraftKey(restoreLocal ? draftKeyOf(stationId, taskId ?? '', segmentId) : null);
    setDraftSavedAt(restoreLocal ? stored!.savedAt : null);
    setDraftSaveState(restoreLocal ? 'saved' : 'clean');
    setVideoUrl(nextVideo);
    setVideoName(cached?.videoName ?? null);
    setServerName(nextServerName);
    setProxyActive(false);
    setUploadPct(0);
    serverFpsRef.current = null;
    keyframesRef.current = [];
    setKeyframesSec([]);
    fpsSampled.current = false;
    netRetriedRef.current = false;
    setPlayhead(0);
    setPlaying(false);
    setSelected(null);
    setSubmitted(false);
    setCycleMetrics(null);
    tlEdgeRef.current = target.elements
      .filter((element) => element.activity_kind !== 'periodic')
      .reduce((max, element) => Math.max(max, elEndMs(element)), 0);
  };
  const updateSegmentMetadata = (segmentId: string, patch: Partial<StoredSegmentMetadata>) => {
    const current = loadedRef.current;
    if (!current) return;
    const segments = current.segments.map((segment) => segment.segment_id === segmentId
      ? { ...segment, ...patch }
      : segment);
    const nextLoaded = { ...current, segments };
    loadedRef.current = nextLoaded;
    setLoaded(nextLoaded);
    storeSegmentManifest(segments);
    setSubmitted(false);
  };
  const addWorkSegment = () => {
    if (!loaded) return;
    rememberActiveSegment();
    const nextNo = loaded.segments.reduce((max, segment) => Math.max(max, segment.segment_no), 0) + 1;
    const segment: WorkSegmentRecord = {
      segment_id: newCycleId(),
      segment_no: nextNo,
      segment_name: `作业段 ${nextNo}`,
      segment_kind: 'per_piece',
      video_id: null,
      is_required: 1,
      include_in_ct: 1,
      cycles: [],
      elements: [],
    };
    const segments = [...loaded.segments, segment];
    const nextLoaded = { ...loaded, segments };
    loadedRef.current = nextLoaded;
    setLoaded(nextLoaded);
    storeSegmentManifest(segments);
    activateSegment(segment.segment_id, segments);
  };
  const removeActiveWorkSegment = () => {
    if (!loaded || !activeSegment || loaded.segments.length < 2) return;
    const hasWork = activeSegment.elements.length > 0
      || (segmentWorkspaceRef.current.get(activeSegment.segment_id)?.draft.length ?? 0) > 0
      || (segmentWorkspaceRef.current.get(activeSegment.segment_id)?.cycleObservations.length ?? 0) > 0
      || (activeSegmentId === activeSegment.segment_id && (draft.length > 0 || cycleObservations.length > 0));
    if (hasWork && !window.confirm(`删除作业段「${activeSegment.segment_name}」及其未提交内容？`)) return;
    const removedObjectUrl = objectUrlRef.current
      ?? segmentWorkspaceRef.current.get(activeSegment.segment_id)?.objectUrl;
    const remaining = loaded.segments
      .filter((segment) => segment.segment_id !== activeSegment.segment_id)
      .map((segment, index) => ({ ...segment, segment_no: index + 1 }));
    const next = remaining[0];
    activateSegment(next.segment_id, remaining);
    segmentWorkspaceRef.current.delete(activeSegment.segment_id);
    clearStoredDraft(stationId, taskId, loaded.station.version, activeSegment.segment_id);
    clearStoredVideo(stationId, activeSegment.segment_id);
    if (taskId) {
      writeStoredSegments(stationId, taskId, remaining.map((segment) => ({
        segment_id: segment.segment_id,
        segment_no: segment.segment_no,
        segment_name: segment.segment_name,
        segment_kind: segment.segment_kind,
        video_id: segment.video_id,
        is_required: segment.is_required,
        include_in_ct: segment.include_in_ct,
      })));
    }
    if (removedObjectUrl) URL.revokeObjectURL(removedObjectUrl);
  };

  useEffect(() => { videoUrlRef.current = videoUrl; }, [videoUrl]);

  useEffect(() => {
    setStreamPlaybackError(null);
    if (!videoUrl?.includes('/stream/index.m3u8')) return;
    const video = videoRef.current;
    if (!video) return;
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = videoUrl;
      return () => { video.removeAttribute('src'); };
    }
    let alive = true;
    let hls: import('hls.js').default | null = null;
    void import('hls.js/light').then(({ default: Hls }) => {
      if (!alive) return;
      if (!Hls.isSupported()) {
        setStreamPlaybackError('当前浏览器不支持边转边播');
        return;
      }
      const player = new Hls({
        enableWorker: true,
        manifestLoadingMaxRetry: 20,
        manifestLoadingRetryDelay: 1000,
        manifestLoadingMaxRetryTimeout: 10000,
        fragLoadingMaxRetry: 20,
        fragLoadingRetryDelay: 1000,
        fragLoadingMaxRetryTimeout: 10000,
      });
      hls = player;
      player.attachMedia(video);
      player.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) setStreamPlaybackError('边转边播播放失败');
      });
      player.loadSource(videoUrl);
    }).catch((err: unknown) => {
      if (alive) setStreamPlaybackError(`边转边播播放器加载失败：${(err as Error).message}`);
    });
    return () => {
      alive = false;
      hls?.destroy();
      video.removeAttribute('src');
      video.load();
    };
  }, [videoUrl]);

  /**
   * v3.63：保留播放头/播放态的服务端视频换源（令牌轮换、代理接管共用）。
   * 同一地址直接跳过——避免"其实没变"却触发视频整段重载。换源后重置鉴权自救额度。
   */
  const applyVideoSrc = useCallback((next: string | null) => {
    if (!next || next === videoUrlRef.current) return;
    const v = videoRef.current;
    const resumeAt = v ? v.currentTime : 0;
    const resumePlay = v ? !v.paused : false;
    netRetriedRef.current = false;
    videoUrlRef.current = next;
    setVideoUrl(next);
    const restore = () => {
      if (v && resumeAt > 0) { try { v.currentTime = resumeAt; } catch { /* seek 失败忽略 */ } }
      if (resumePlay) void v?.play().catch(() => { /* 自动播放被拒忽略 */ });
      v?.removeEventListener('loadedmetadata', restore);
    };
    v?.addEventListener('loadedmetadata', restore);
  }, []);

  /**
   * v3.63：进入工作台（含切页后返回 / 刷新 / 浏览器休眠后恢复）自动恢复上次载入的服务端视频。
   * 顺序：本机按工位的记忆 → 本版本要素关联的 video_id。恢复前先申领长时效媒体令牌并用
   * 1 字节 Range 校验文件仍可取；已删除/超出保留期则清掉记忆并明确提示。
   * 只恢复服务端视频（uuid.mp4）：本地可直播文件是 object URL，浏览器安全限制下无法跨会话恢复。
   */
  const restoreStoredVideo = useCallback(async () => {
    if (!loaded) return;
    const activeSegment = loaded.segments.find((segment) => segment.segment_id === activeSegmentId);
    const stored = readStoredVideo(stationId, activeSegmentId ?? undefined)
      ?? (activeSegmentId ? readStoredVideo(stationId) : null);
    const name = stored?.name ?? activeSegment?.video_id ?? elementVideoOf(loaded.elements);
    if (!name) return;
    await ensureMediaToken(name); // 恢复后同样不随 access token 15min 到期而重载
    if (!(await videoFileReadable(name))) {
      clearStoredVideo(stationId, activeSegmentId ?? undefined);
      setError('上次载入的视频已不可用（可能已被删除或超出保留期），请重新载入视频。');
      return;
    }
    setServerName(name);
    setVideoUrl(videoFileUrl(name));
    setVideoName(stored?.label ?? `${name}（本版本要素关联的视频）`);
    setPlayhead(0);
    setPlaying(false);
  }, [activeSegmentId, loaded, stationId]);

  useEffect(() => {
    if (!loaded || videoUrl) return;
    void restoreStoredVideo();
  }, [loaded, videoUrl, restoreStoredVideo]);

  /* 上传可能发生在已卸载的旧页面实例里（转码等待期间切去做别的事）：完成时写记忆并广播，
     当前实例若还没载入视频则立即恢复，不必等下一次重进 */
  useEffect(() => {
    const onSaved = (e: Event) => {
      const d = (e as CustomEvent<{ stationId?: string }>).detail;
      if (d?.stationId === stationId && !videoRef.current) void restoreStoredVideo();
    };
    window.addEventListener(WB_VIDEO_SAVED_EVENT, onSaved);
    return () => window.removeEventListener(WB_VIDEO_SAVED_EVENT, onSaved);
  }, [stationId, restoreStoredVideo]);

  const selectedElement = draft.find((d) => d.key === selected) ?? null;
  const fixedActorKind: Draft['actor_kind'] = loaded?.operationMode === 'machine_only'
    ? 'machine'
    : loaded?.operationMode === 'person_only' ? 'person' : undefined;
  const selectedActorKind = selectedElement
    ? fixedActorKind ?? selectedElement.actor_kind ?? 'person'
    : null;
  const selectedActorMismatch = Boolean(selectedElement && fixedActorKind
    && (selectedElement.actor_kind ?? 'person') !== fixedActorKind);
  const matchCandidates = useMemo(() => {
    if (!selectedElement) return [];
    const cycleNoById = new Map(cycleObservations.map((cycle) => [cycle.cycle_id, cycle.cycle_no]));
    const localCandidates = draft
      .filter((element) => element.activity_kind !== 'periodic'
        && element.key !== selectedElement.key
        && !!element.desc.trim())
      .map((element) => {
        const cycleNo = element.cycle_id ? cycleNoById.get(element.cycle_id) ?? 0 : 0;
        return {
          id: `draft:${element.key}`,
          cycleNo,
          sequence: element.seq,
          type: element.type,
          desc: element.desc,
          actor_kind: element.actor_kind ?? 'person',
          hand: element.hand,
          va_class: element.va_class,
          cycle_action_key: element.cycle_action_key,
          cycle_id: element.cycle_id,
          template_element_id: element.template_element_id,
          source: cycleNo ? `本工位循环 ${cycleNo} · #${element.seq}` : `本工位 · #${element.seq}`,
        };
      });
    const templateCandidates = cycleTemplates
      .filter((template) => template.same_station && template.station_id === stationId)
      .flatMap((template) => template.elements.map((element) => ({
        id: `template:${element.template_element_id}`,
        cycleNo: Number.MAX_SAFE_INTEGER,
        sequence: element.step_no,
        type: element.type,
        desc: element.desc,
        actor_kind: element.type === '机器自动' ? 'machine' : 'person',
        hand: element.hand,
        va_class: element.va_class,
        cycle_action_key: element.cycle_action_key,
        cycle_id: undefined,
        template_element_id: element.template_element_id,
        source: `本工位模板「${template.template_name}」 · #${element.step_no}`,
      })));
    return orderStationReuse([...localCandidates, ...templateCandidates], lastReusedCandidateId);
  }, [cycleObservations, cycleTemplates, draft, lastReusedCandidateId, selectedElement, stationId]);
  const filteredMatchCandidates = useMemo(() => {
    const query = stationReuseSearch.trim().toLocaleLowerCase();
    if (!query) return matchCandidates;
    return matchCandidates.filter((candidate) => [
      candidate.id, candidate.source, String(candidate.sequence), candidate.type, candidate.desc, candidate.hand,
    ].join(' ').toLocaleLowerCase().includes(query));
  }, [matchCandidates, stationReuseSearch]);

  /**
   * v3.48 草稿脏检查（派生，零额外状态）：与已提交要素逐字段比对。
   * fresh load 后 draft≡committed（不脏）；任何编辑（自动描述/微调/拖拽/增删/复用/批量评定
   * 触及持久字段）即脏。用途：「AI自动识别浪费」按脏置灰——后端只分析**已提交**要素，
   * 脏草稿上跑识别等于基于过期数据（v3.45 门控意图的精确化：原先 `!submitted` 在
   * fresh load 恒真，按钮常灰，用户无处可点——BJFA1/ST010 实测路径之一）。
   */
  const draftDirty = useMemo(() => {
    if (!loaded) return false;
    if (JSON.stringify(cycleObservations) !== JSON.stringify(loaded.cycles)
      || sampleOverrideReason.trim().length > 0) return true;
    if (draft.length !== loaded.elements.length) return true;
    const byId = new Map(loaded.elements.map((el) => [el.element_id, el]));
    for (const d of draft) {
      const el = byId.get(d.key);
      if (!el) return true;
      if (d.seq !== el.seq || d.start_ms !== el.start_ms || d.dur_s !== el.dur_s
        || (d.actor_kind ?? 'person') !== (el.actor_kind ?? 'person')
        || d.hand !== el.hand || d.type !== el.type || d.desc !== el.desc
        || d.va_class !== el.va_class || d.outlier_flag !== el.outlier_flag
        || (d.outlier_reason ?? '') !== (el.outlier_reason ?? '')
        || d.rating !== el.rating || d.allowance !== el.allowance
        || (d.cycle_id ?? null) !== (el.cycle_id ?? null)
        || (d.activity_kind ?? 'cycle') !== (el.activity_kind ?? 'cycle')
        || Number(d.frequency_qty ?? 1) !== Number(el.frequency_qty ?? 1)
        || (d.frequency_unit ?? 'piece') !== (el.frequency_unit ?? 'piece')
        || (d.machine_enabled === true) !== Boolean(el.machine_desc || el.machine_start_ms != null || el.machine_end_ms != null)
        || (d.machine_desc ?? '') !== (el.machine_desc ?? '')
        || (d.machine_start_ms ?? null) !== (el.machine_start_ms ?? null)
        || (d.machine_end_ms ?? null) !== (el.machine_end_ms ?? null)
        || (d.wait_mode ?? null) !== (el.wait_mode ?? null)
        || (d.template_element_id ?? null) !== (el.template_element_id ?? null)
        || (d.source ?? 'manual') !== (el.source ?? 'manual')) return true;
    }
    return false;
  }, [cycleObservations, draft, loaded, sampleOverrideReason]);
  const sampleParamsDraftDirty = currentDraftKey !== null && sampleParamsDraftKey === currentDraftKey;
  const hasUnsavedLocalDraft = draftDirty || sampleParamsDraftDirty;
  const savedTimeLabel = draftSavedAt
    ? new Date(draftSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';
  const draftSaveLabel = !taskId
    ? '请从任务进入后保存'
    : !canWrite
      ? '只读模式'
      : previousDrafts.length > 0 && !hasUnsavedLocalDraft
        ? `旧版本草稿 ${previousDrafts.length} 份已保留`
      : !hasUnsavedLocalDraft
        ? '无待保存修改'
        : draftSaveState === 'saving'
          ? '正在自动保存…'
          : draftSaveState === 'saved'
            ? `已保存到本机 ${savedTimeLabel}`
            : draftSaveState === 'too-large'
              ? '草稿过大，未能保存'
              : draftSaveState === 'no-task'
                ? '缺少任务上下文，未保存'
                : draftSaveState === 'unavailable'
                  ? '本机存储不可用，未保存'
                  : '有未保存草稿';
  /** 可跑浪费识别的前提：当前版本有已提交要素（后端按 station.version 分析已提交数据） */
  const committedElements = loaded?.segments.flatMap((segment) => segment.elements) ?? [];
  const hasCommitted = committedElements.length > 0;
  /** 当前版本里的 AI 自动分解要素数：用于提示「人工分解请先复测开新版本」 */
  const aiCount = committedElements.filter((element) => element.source === 'ai_assisted').length;

  /* 本地草稿自动保存：脏则 800ms 防抖写入本机，回到干净态即清除。
     提交成功后由 submit 显式 clearStoredDraft + reload，双保险。 */
  useEffect(() => {
    if (!loaded) return;
    if (!hasUnsavedLocalDraft) {
      clearStoredDraft(stationId, taskId, loaded.station.version, activeSegmentId ?? undefined);
      setDraftSaveState('clean');
      setDraftSavedAt(null);
      return;
    }
    if (!canWrite) {
      setDraftSaveState('unavailable');
      return;
    }
    setDraftSaveState('saving');
    const t = window.setTimeout(() => {
      const result = writeStoredDraft(stationId, taskId, loaded.station.version, draft, cycles, cv,
        cycleObservations, sampleOverrideReason, activeSegmentId ?? undefined);
      setDraftSaveState(result);
      setDraftSavedAt(result === 'saved' ? new Date().toISOString() : null);
    }, 800);
    return () => window.clearTimeout(t);
  }, [canWrite, currentDraftKey, draft, hasUnsavedLocalDraft, loaded, sampleParamsDraftKey,
    stationId, taskId, activeSegmentId, cycles, cv, cycleObservations, sampleOverrideReason]);

  const saveDraftNow = () => {
    if (!loaded || !hasUnsavedLocalDraft || !canWrite) return;
    setError(null);
    setMsg(null);
    const result = writeStoredDraft(stationId, taskId, loaded.station.version, draft, cycles, cv,
      cycleObservations, sampleOverrideReason, activeSegmentId ?? undefined);
    setDraftSaveState(result);
    setDraftSavedAt(result === 'saved' ? new Date().toISOString() : null);
    if (result === 'saved') setMsg('草稿已保存到本机，尚未提交到服务器。');
    else if (result === 'too-large') setError('草稿内容过大，未能保存到本机；请下载 JSON 备份。');
    else if (result === 'no-task') setError('当前没有任务上下文，无法保存本地草稿。');
    else setError('浏览器本地存储不可用，草稿未保存；请下载 JSON 备份。');
  };

  /* ---- 公司动作分解标准（motion_standard 规则集，DB 发布版优先、内置兜底）----
     类型下拉按一级分组、二级直选；结构化描述字段由所选类型的描述格式动态生成 */
  const motionStd = useMotionStandard();
  const showHandLanes = loaded?.operationMode !== 'machine_only';
  const operationModeAllowsAuxMachine = !loaded?.operationMode || loaded.operationMode === 'human_machine';
  const motionGroupsForMode = useMemo(() => loaded?.operationMode === 'person_only'
    ? motionStd.groups
      .filter((group) => group.time_bucket !== 'machine' && group.level1 !== '机器自动')
      .map((group) => ({
        ...group,
        subs: group.subs.filter((entry) => entry.time_bucket !== 'machine' && entry.type !== '机器自动'),
      }))
    : motionStd.groups, [loaded?.operationMode, motionStd.groups]);
  const sdEntry: MotionEntry | null = selectedElement ? (motionStd.byType[selectedElement.type] ?? null) : null;
  const fallbackTimeBuckets: Record<string, string> = {
    走动: 'walk', 移物: 'walk', 移动: 'walk', 机器自动: 'machine',
    等待: 'wait', 可避免延迟: 'wait', 不可避免延迟: 'wait', 休息: 'wait',
  };
  const timeBucketOf = (type: string): string =>
    motionStd.byType[type]?.time_bucket ?? fallbackTimeBuckets[type] ?? 'manual';
  const selectedTimeBucket = selectedElement ? timeBucketOf(selectedElement.type) : 'manual';
  const timeBucketLabel: Record<string, string> = {
    manual: 'Work Time', machine: 'Machine Time', walk: 'Walk Time', wait: 'Wait Time',
  };
  const selectedTimeCategoryLabel = selectedActorKind === 'machine'
      ? 'Machine Time'
      : selectedElement?.machine_enabled === true && selectedTimeBucket !== 'machine'
        ? `${timeBucketLabel[selectedTimeBucket] ?? 'Work Time'} + Machine Time`
        : timeBucketLabel[selectedTimeBucket] ?? 'Work Time';
  const customActionSelected = selectedElement?.type === '其他';
  const sdFields = customActionSelected
    ? parseFormat(CUSTOM_ACTION_FORMAT, sdCustomVerb || '自定义动作')
    : sdEntry?.format ? parseFormat(sdEntry.format, selectedElement?.type ?? '') : [];
  const waitModeControl = selectedElement && selectedActorKind !== 'machine' && selectedTimeBucket === 'wait' ? (
    <fieldset className="wb-wait-set wb-sd-wait">
      <legend>等待时人员状态 <b aria-hidden="true">*</b></legend>
      <div className="wb-wait-options">
        <label>
          <input
            type="radio"
            name={`wait-mode-${selectedElement.key}`}
            value="must_attend"
            checked={selectedElement.wait_mode === 'must_attend'}
            disabled={!canWrite}
            required
            onChange={() => update(selectedElement.key, { wait_mode: 'must_attend' })}
          />
          <span>必须守候</span>
        </label>
        <label>
          <input
            type="radio"
            name={`wait-mode-${selectedElement.key}`}
            value="free_to_leave"
            checked={selectedElement.wait_mode !== 'must_attend'}
            disabled={!canWrite}
            required
            onChange={() => update(selectedElement.key, { wait_mode: 'free_to_leave' })}
          />
          <span>可离岗</span>
        </label>
      </div>
    </fieldset>
  ) : null;
  /** 动作行程（部位档）：手伸向对象执行的动作显示手臂/上身档；目检/点检/检测显示眼/头/躯干档；
   *  转身/弯腰/走动/等待 等各有自己的行程单位（角度/程度/步数），返回 null 不显示本行。 */
  const reachOpts = selectedElement ? reachOptionsFor(selectedElement.type) : null;
  /** 类型 → 默认 VA：标准（DB 发布版）优先，内置 TYPE_DEFAULTS 兜底 */
  const typeDefaultOf = (type: string): string => motionStd.byType[type]?.va ?? TYPE_DEFAULTS[type] ?? 'RNVA';

  /* ---- 动作衔接与对象继承（v3.26，IE 专家团映射表落地）----
     新片段/类型变更时：按「上一动作 → 下一动作」判定是否预填上一要素的对象字段。
     判定与数据源都在 actionCarryover.ts；这里只做取数与写入。 */
  /** 时间线上的前一要素（继承预填的来源：新片段拼接在它之后） */
  const prevElementOf = (key: string): Draft | null => {
    const sorted = draft.filter((element) => element.activity_kind !== 'periodic' && element.actor_kind !== 'machine')
      .sort((a, b) => a.start_ms - b.start_ms);
    const idx = sorted.findIndex((d) => d.key === key);
    return idx > 0 ? sorted[idx - 1] : null;
  };
  const previousMachineDesc = selectedElement
    ? previousMachineDescription(draft, selectedElement.key)
    : '';
  /** 取上一要素的对象值：优先从其描述文本解析（稳定，不依赖用户刚才编辑过谁）；失败回退当前字段草稿 */
  const resolveCarryObject = (prevEl: Draft | null): string | null => {
    if (!prevEl) return null;
    const fields = parseFormat(motionStd.byType[prevEl.type]?.format ?? '', prevEl.type);
    const of = objectFieldName(fields);
    if (!of) return null;
    const single = fields.length <= 1; // 单字段格式（按/压/拆…）：动词后整段即对象
    const parsed = extractObject(prevEl.desc, prevEl.type, single);
    return parsed ?? (sdValues[of] || null);
  };
  /** 按继承级别生成新要素的结构化字段草稿（yes=静默预填；conditional=预填+请确认；no=留空） */
  const carrySdFor = (prevEl: Draft | null, nextType: string): { vals: Record<string, string>; hint: string | null } => {
    if (!prevEl) return { vals: {}, hint: null };
    const lvl = carryLevel(prevEl.type, nextType);
    if (lvl === 'no') return { vals: {}, hint: null };
    const fields = parseFormat(motionStd.byType[nextType]?.format ?? '', nextType);
    const of = objectFieldName(fields);
    if (!of) return { vals: {}, hint: null };
    const obj = resolveCarryObject(prevEl);
    if (!obj) return { vals: {}, hint: null };
    return {
      vals: { [of]: obj },
      hint: lvl === 'conditional'
        ? `请确认对象：已按「${prevEl.type} → ${nextType}」组合动作预填，若已换对象请直接改写`
        : null,
    };
  };

  /** 结构化描述预览：动词=当前类型；字段按描述格式语序（拿取 后横梁 于 料箱 150 / 目检 后横梁 划伤）；行程括号缀尾 */
  const sdPreview = selectedElement
    ? buildPreview(customActionSelected ? (sdCustomVerb.trim() || '其他') : selectedElement.type, sdFields, sdValues, sdReach)
    : '';

  /** 剥离描述尾部的 [VA改判|…] 标记（类型变更后旧标记已失效，避免与 V1 校验冲突） */
  const stripVaMarker = (desc: string) => desc.replace(/\s*\[VA改判[^\]]*\]\s*$/g, '').trim();

  /* ---- 选中要素切换：把已存储的 desc 回填到结构化字段（v3.60 修复）----
     旧逻辑：sdValues 仅在新建/改类型/手动整句录入时设置，切换选中要素时不从 desc 重载，
     导致结构化字段残留上一要素的旧值——界面"看着像填了对象"、实际 desc 仍是裸动词，
     提交被 V1「缺少作业内容」拦截。这里在选中变化时按格式反向解析 desc→字段，
     使编辑器如实反映数据；并建立 lastAutoDescRef 基线，使之后在字段里补对象能写回 desc。
     合成占位值「新要素」由新建/改类型流程负责，不在此解析（避免把"新要素"误填进对象字段）。 */
  const lastAutoDescRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedElement) return;
    const d = selectedElement.desc;
    if (d === '新要素') {
      if (selectedElement.type === '其他') {
        setSdCustomVerb('');
        setSdValues({});
        setSdReach('');
      }
      setCarryHint(null);
      return;
    }
    if (selectedElement.type === '其他') {
      const parsed = parseCustomActionDesc(d);
      const action = parsed?.action ?? '';
      const values = parsed?.values ?? {};
      const reach = parsed?.reach ?? '';
      const fields = parseFormat(CUSTOM_ACTION_FORMAT, action || '自定义动作');
      setSdCustomVerb(action);
      setSdValues(values);
      setSdReach(reach);
      setCarryHint(null);
      lastAutoDescRef.current = buildPreview(action || '其他', fields, values, reach);
      return;
    }
    setSdCustomVerb('');
    const { values, reach } = parseDescToFields(sdEntry?.format ?? null, selectedElement.type, d);
    setSdValues(values);
    setSdReach(reach);
    setCarryHint(null);
    lastAutoDescRef.current = buildPreview(selectedElement.type, sdFields, values, reach);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedElement?.key]);

  /** 结构化描述自动写入（用户反馈：免点按钮）。只覆盖三种"机器可写"状态：
      空 / 默认"新要素" / 上次结构化草稿生成的文本——人工改过的描述与改判标记永远优先 */
  useEffect(() => {
    if (!selectedElement || !sdPreview) return;
    const d = selectedElement.desc;
    const writable = d === '' || d === '新要素' || (lastAutoDescRef.current != null && d === lastAutoDescRef.current);
    if (writable && d !== sdPreview && !d.includes('[VA改判')) {
      update(selectedElement.key, { desc: sdPreview });
    }
    if (writable) lastAutoDescRef.current = sdPreview;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sdValues, sdReach, sdCustomVerb, selectedElement?.type, selectedElement?.key]);

  const cycleForRange = (startMs: number, durS: number, available = cycleObservations) => {
    const endMs = startMs + Math.round(durToGrid(durS) * 1000);
    return available.find((cycle) => startMs >= cycle.start_ms && endMs <= cycle.end_ms);
  };

  const relinkDraftCycles = (elements: Draft[], available: CycleDraft[]) => elements.map((element) => {
    if (element.activity_kind === 'periodic') return { ...element, cycle_id: undefined };
    const cycle = cycleForRange(element.start_ms, element.dur_s, available);
    return { ...element, cycle_id: cycle?.cycle_id };
  });

  const markNextCycleStart = () => {
    const duration = videoRef.current?.duration;
    if (!Number.isFinite(duration) || !duration || duration <= 0) {
      setError('请先载入视频并等待时长读取完成，再标记循环起点。');
      return;
    }
    const startMs = Math.round(playhead);
    const videoEndMs = Math.round(duration * 1000);
    if (startMs < 0 || startMs >= videoEndMs) {
      setError('循环起点必须位于视频时长范围内。');
      return;
    }
    const previous = [...cycleObservations].sort((a, b) => a.start_ms - b.start_ms);
    const last = previous[previous.length - 1];
    if (last && (startMs <= last.start_ms || startMs >= last.end_ms)) {
      setError('新循环起点必须晚于上一循环起点，并且位于其当前止点之前。');
      return;
    }
    const next: CycleDraft[] = [
      ...previous.slice(0, -1),
      ...(last ? [{ ...last, end_ms: startMs }] : []),
      {
        cycle_id: newCycleId(),
        cycle_no: previous.length + 1,
        good_qty: 1,
        start_ms: startMs,
        end_ms: videoEndMs,
        status: 'normal',
        include_in_stats: true,
        reason: '',
      },
    ];
    setCycleObservations(next);
    setDraft((current) => relinkDraftCycles(current, next));
    setCycleMetrics(null);
    setError(null);
    setSubmitted(false);
  };

  const resetCycleMarks = () => {
    if (cycleObservations.length === 0) return;
    const linkedCount = draft.filter((element) => element.activity_kind !== 'periodic' && element.cycle_id).length;
    if (!window.confirm(
      `清除当前 ${cycleObservations.length} 个循环标记并重新开始？\n\n`
      + `会保留全部 ${draft.length} 条动作草稿，仅解除 ${linkedCount} 条动作的循环关联；重新标记后会按时间范围自动关联。样本不足覆盖理由也会清除。`,
    )) return;
    setCycleObservations([]);
    setDraft((current) => relinkDraftCycles(current, []));
    setSampleOverrideReason('');
    setCycleMetrics(null);
    setIssues([]);
    setWarnings([]);
    setMsg(null);
    setError(null);
    setSubmitted(false);
    setFlash('循环标记已清除，动作草稿保留；重新标记后会自动关联。');
    window.setTimeout(() => setFlash(null), 3000);
  };

  const endCurrentCycleAtPlayhead = () => {
    const ordered = [...cycleObservations].sort((a, b) => a.start_ms - b.start_ms);
    const last = ordered[ordered.length - 1];
    if (!last) {
      setError('请先标记末循环起点，再设置循环止点。');
      return;
    }
    let endMs = Math.round(playhead);
    if (selectedElement) {
      if (selectedElement.start_ms < last.start_ms) {
        setError('所选要素不在末循环内；请选中末循环的最后一个动作，或取消选择后使用播放头。');
        return;
      }
      const latestElementEnd = draft
        .filter((element) => element.start_ms >= last.start_ms)
        .reduce((latest, element) => Math.max(latest, elEndMs(element)), last.start_ms);
      endMs = elEndMs(selectedElement);
      if (endMs < latestElementEnd) {
        setError('所选要素不是末循环中结束最晚的动作；请选择结束最晚的要素，或取消选择后使用播放头。');
        return;
      }
    }
    if (endMs <= last.start_ms) {
      setError(selectedElement
        ? '所选要素的结束位置必须晚于末循环起点。'
        : '播放头必须位于当前循环起点之后，才能标记循环止点。');
      return;
    }
    const next = ordered.map((cycle) => cycle.cycle_id === last.cycle_id ? { ...cycle, end_ms: endMs } : cycle);
    setCycleObservations(next);
    setDraft((current) => relinkDraftCycles(current, next));
    seek(endMs);
    setCycleMetrics(null);
    setError(null);
    setSubmitted(false);
  };

  const patchCycle = (cycleId: string, patch: Partial<CycleDraft>) => {
    const resetExceptionalCycle = patch.status !== undefined
      && (patch.status === 'abnormal' || patch.status === 'incomplete');
    let removedFromStats = false;
    const next = cycleObservations.map((cycle) => {
      if (cycle.cycle_id !== cycleId) return cycle;
      removedFromStats = resetExceptionalCycle && cycle.include_in_stats;
      return {
        ...cycle,
        ...patch,
        ...(resetExceptionalCycle ? { include_in_stats: false } : {}),
      };
    });
    setCycleObservations(next);
    if (removedFromStats) {
      setFlash('异常/未完成循环已自动移出统计；如需保留实测 CT/CV 样本，可确认后重新纳入。');
      setTimeout(() => setFlash(null), 3500);
    }
    if (patch.start_ms !== undefined || patch.end_ms !== undefined) {
      setDraft((current) => relinkDraftCycles(current, next));
    }
    setCycleMetrics(null);
    setSubmitted(false);
  };

  const applyCycleTemplate = (cycleId: string, templateId: string) => {
    const cycle = cycleObservations.find((item) => item.cycle_id === cycleId);
    const template = cycleTemplates.find((item) => item.cycle_template_id === templateId);
    if (!cycle || !template) return;
    const existing = draft.filter((element) => element.cycle_id === cycleId);
    if (existing.length && !window.confirm(`循环 ${cycle.cycle_no} 已有 ${existing.length} 条要素。确认用模板「${template.template_name}」替换该循环内容？`)) return;
    const exceedsEnd = template.elements.some((element) =>
      cycle.start_ms + Number(element.offset_ms) + Math.round(Number(element.dur_s) * 1000) > cycle.end_ms);
    if (exceedsEnd) {
      setError(`模板「${template.template_name}」的动作时长超出循环 ${cycle.cycle_no} 范围；请调整循环止点后重试，未覆盖现有内容。`);
      return;
    }
    const copied: Draft[] = template.elements.map((element, index) => ({
      key: `new-${Date.now()}-${index}`,
      seq: 0,
      start_ms: cycle.start_ms + Number(element.offset_ms),
      dur_s: durToGrid(Number(element.dur_s)),
      hand: element.hand as Draft['hand'],
      actor_kind: element.type === '机器自动' ? 'machine' : 'person',
      type: element.type,
      desc: element.desc,
      va_class: element.va_class,
      va_reason: '',
      outlier_flag: 0,
      outlier_reason: '',
      rating: Number(element.rating),
      allowance: Number(element.allowance),
      rated: 'hand',
      cycle_id: cycleId,
      cycle_action_key: element.cycle_action_key ?? undefined,
      template_element_id: element.template_element_id,
    }));
    const merged = reindexByStart([...draft.filter((element) => element.cycle_id !== cycleId), ...copied]);
    setDraft(merged);
    patchCycle(cycleId, { cycle_template_id: templateId });
    setSubmitted(false);
    setError(null);
  };

  const copyDraftCycle = (sourceCycleId: string, targetCycleId: string) => {
    const source = cycleObservations.find((cycle) => cycle.cycle_id === sourceCycleId);
    const target = cycleObservations.find((cycle) => cycle.cycle_id === targetCycleId);
    if (!source || !target || source.cycle_id === target.cycle_id) return;
    const sourceElements = draft.filter((element) => element.cycle_id === sourceCycleId);
    const existing = draft.filter((element) => element.cycle_id === targetCycleId);
    if (sourceElements.length === 0) {
      setError(`循环 ${source.cycle_no} 还没有可复用的动作要素。`);
      return;
    }
    if (existing.length && !window.confirm(`循环 ${target.cycle_no} 已有 ${existing.length} 条要素。确认用循环 ${source.cycle_no} 的结构替换？`)) return;
    const sourceWithKeys = sourceElements.map((element) => ({
      ...element,
      cycle_action_key: element.cycle_action_key ?? newCycleActionKey(),
    }));
    const copied = sourceWithKeys.map((element, index) => ({
      ...element,
      key: `new-${Date.now()}-${index}`,
      seq: 0,
      start_ms: target.start_ms + (element.start_ms - source.start_ms),
      machine_start_ms: element.machine_start_ms == null
        ? undefined : target.start_ms + (element.machine_start_ms - source.start_ms),
      machine_end_ms: element.machine_end_ms == null
        ? undefined : target.start_ms + (element.machine_end_ms - source.start_ms),
      cycle_id: targetCycleId,
    }));
    if (copied.some((element) => elEndMs(element) > target.end_ms)) {
      setError(`循环 ${source.cycle_no} 的动作超出循环 ${target.cycle_no} 范围；请调整循环止点后重试，未覆盖现有内容。`);
      return;
    }
    if (cycleReuseUndoTimerRef.current !== null) window.clearTimeout(cycleReuseUndoTimerRef.current);
    setLastCycleReuse({
      targetCycleId,
      draft: draft.map((element) => ({ ...element })),
      selectedKey: selected,
      templateId: target.cycle_template_id,
    });
    cycleReuseUndoTimerRef.current = window.setTimeout(() => {
      setLastCycleReuse(null);
      cycleReuseUndoTimerRef.current = null;
    }, 30_000);
    const nextDraft = reindexByStart([
      ...draft.filter((element) => element.cycle_id !== targetCycleId && element.cycle_id !== sourceCycleId),
      ...sourceWithKeys,
      ...copied,
    ]);
    const firstCopied = copied.reduce((first, element) =>
      element.start_ms < first.start_ms ? element : first);
    setDraft(nextDraft);
    setSelected(firstCopied.key);
    seek(firstCopied.start_ms);
    tlPendingRef.current = false;
    tlEdgeRef.current = nextDraft
      .filter((element) => element.activity_kind !== 'periodic')
      .reduce((latest, element) => Math.max(latest, elEndMs(element)), 0);
    tlPendingFocusMsRef.current = firstCopied.start_ms;
    setTlFocusRequest((request) => request + 1);
    patchCycle(targetCycleId, { cycle_template_id: source.cycle_template_id });
    setSubmitted(false);
    setError(null);
  };

  const undoCycleReuse = () => {
    if (!lastCycleReuse) return;
    if (cycleReuseUndoTimerRef.current !== null) {
      window.clearTimeout(cycleReuseUndoTimerRef.current);
      cycleReuseUndoTimerRef.current = null;
    }
    setDraft(lastCycleReuse.draft);
    setSelected(lastCycleReuse.selectedKey);
    patchCycle(lastCycleReuse.targetCycleId, { cycle_template_id: lastCycleReuse.templateId });
    setLastCycleReuse(null);
    setSubmitted(false);
    setError(null);
    setFlash('已撤销循环复用，恢复覆盖前的动作要素。');
    setTimeout(() => setFlash(null), 2500);
  };

  const update = (key: string, patch: Partial<Draft>) => {
    setDraft((prev) => prev.map((d) => {
      if (d.key !== key) return d;
      const next = { ...d, ...patch };
      const actionTimeChanged = patch.start_ms !== undefined || patch.dur_s !== undefined;
      const machineTimeExplicit = patch.machine_start_ms !== undefined || patch.machine_end_ms !== undefined;
      if (actionTimeChanged && !machineTimeExplicit) {
        const synced = syncMachineIntervalWithActionEdit(d, next);
        if (synced !== next) {
          next.machine_start_ms = synced.machine_start_ms;
          next.machine_end_ms = synced.machine_end_ms;
        } else if (patch.start_ms !== undefined && patch.start_ms !== d.start_ms) {
          const shifted = shiftMachineIntervalForStartChange(d, patch.start_ms - d.start_ms);
          next.machine_start_ms = shifted.machine_start_ms;
          next.machine_end_ms = shifted.machine_end_ms;
        }
      }
      if (patch.type !== undefined && timeBucketOf(patch.type) !== 'wait') {
        next.wait_mode = undefined;
      } else if (patch.type !== undefined && timeBucketOf(patch.type) === 'wait') {
        next.wait_mode = next.wait_mode ?? 'free_to_leave';
      }
      if (next.activity_kind === 'periodic') {
        next.cycle_id = undefined;
      } else if (patch.start_ms !== undefined || patch.dur_s !== undefined) {
        next.cycle_id = cycleForRange(next.start_ms, next.dur_s)?.cycle_id;
      }
      return next;
    }));
    setCycleMetrics(null);
    /* v3.45 草稿脏检查（P1-1，设计 D3 直接置位）：任何字段编辑（含自动描述/微调/拖拽）
       令 submitted 复位——「AI自动识别浪费」按钮与「查看分析结果 →」链接同步置灰/隐藏，
       避免基于过期提交态跑识别。submit 成功只走 load() 的 setDraft（不经本函数），不会误触。 */
    setSubmitted(false);
  };

  const repairSelectedActor = () => {
    if (!selectedElement || !fixedActorKind || !selectedActorMismatch) return;
    if (fixedActorKind === 'machine' && selectedElement.activity_kind === 'periodic') {
      setShowPeriodicModal(true);
      return;
    }
    const type = fixedActorKind === 'machine'
      ? '机器自动'
      : selectedElement.type === '机器自动' ? '拿取' : selectedElement.type;
    update(selectedElement.key, {
      actor_kind: fixedActorKind,
      hand: fixedActorKind === 'machine' ? 'B' : handMemo,
      type,
      va_class: typeDefaultOf(type),
      va_reason: '',
      machine_enabled: false,
      machine_desc: undefined,
      machine_start_ms: undefined,
      machine_end_ms: undefined,
      wait_mode: undefined,
      rating: 1,
      allowance: 0.02,
      rated: undefined,
    });
    if (fixedActorKind === 'machine') {
      setSdCustomVerb('');
      setSdValues({});
      setSdReach('');
    }
    setFlash(`已将要素 #${selectedElement.seq} 主体修正为${fixedActorKind === 'machine' ? '设备' : '人员'}；提交后生效`);
    window.setTimeout(() => setFlash(null), 3000);
  };

  const reuseSingleCandidate = (candidate: (typeof matchCandidates)[number]) => {
    if (!selectedElement) return;
    update(selectedElement.key, {
      type: candidate.type,
      desc: candidate.desc,
      hand: candidate.hand as Draft['hand'],
      actor_kind: candidate.actor_kind as Draft['actor_kind'],
      va_class: candidate.va_class,
      machine_enabled: candidate.actor_kind === 'machine' ? false : selectedElement.machine_enabled,
      machine_desc: candidate.actor_kind === 'machine' ? undefined : selectedElement.machine_desc,
      machine_start_ms: candidate.actor_kind === 'machine' ? undefined : selectedElement.machine_start_ms,
      machine_end_ms: candidate.actor_kind === 'machine' ? undefined : selectedElement.machine_end_ms,
      wait_mode: candidate.actor_kind === 'machine' ? undefined : selectedElement.wait_mode,
      cycle_action_key: candidate.cycle_id === selectedElement.cycle_id
        ? selectedElement.cycle_action_key
        : candidate.cycle_action_key ?? selectedElement.cycle_action_key,
      template_element_id: candidate.template_element_id,
    });
    setLastReusedCandidateId(candidate.id);
    setShowStationReuse(false);
    setStationReuseSearch('');
  };

  /** 当前段即时指标；用于当前段的动作编辑和循环/时间线反馈。 */
  const stats = useMemo(() => {
    const breakdown = calculateWorkbenchStandardBreakdown(
      cycleObservations, draft, cycleTemplates, loaded?.operationMode ?? 'person_only',
    );
    const { ct, va, rnva, nva, outliers } = breakdown;
    return {
      ct, va, rnva, nva, outliers,
      vaPct: ct > 0 ? Math.round((va / ct) * 1000) / 10 : 0,
    };
  }, [cycleObservations, cycleTemplates, draft, loaded?.operationMode]);
  const stationStats = useMemo(() => {
    if (!loaded) return calculateWorkbenchStationBreakdown([]);
    const segments = loaded.segments.map((segment) => {
      const isActive = segment.segment_id === activeSegmentId;
      const cached = isActive ? undefined : segmentWorkspaceRef.current.get(segment.segment_id);
      const stored = !isActive && !cached
        ? readStoredDraft(stationId, taskId, segment.segment_id, loaded.station.version)
        : null;
      const storedCurrent = stored?.stationVersion === loaded.station.version ? stored : null;
      const serverElements = segment.elements.map(draftFromElement);
      const serverCycles = segment.cycles.map(cycleDraftFromObservation);
      return {
        include_in_ct: segment.include_in_ct,
        elements: isActive
          ? draft
          : cached?.draft ?? storedCurrent?.elements ?? serverElements,
        cycles: isActive
          ? cycleObservations
          : cached?.cycleObservations ?? storedCurrent?.cycle_observations ?? serverCycles,
        templates: cycleTemplates,
      };
    });
    return calculateWorkbenchStationBreakdown(segments.map((segment) => ({
      ...segment,
      operation_mode: loaded?.operationMode ?? 'person_only',
    })));
  }, [activeSegmentId, cycleObservations, cycleTemplates, draft, loaded, stationId, taskId]);
  const operationModeIssues = useMemo(() => {
    const operationMode = loaded?.operationMode;
    if (!operationMode) return [];
    const segments = loaded.segments.length
      ? loaded.segments.map((segment) => {
        const isActive = segment.segment_id === activeSegmentId;
        const cached = isActive ? undefined : segmentWorkspaceRef.current.get(segment.segment_id);
        const stored = !isActive && !cached
          ? readStoredDraft(stationId, taskId, segment.segment_id, loaded.station.version)
          : null;
        const storedCurrent = stored?.stationVersion === loaded.station.version ? stored : null;
        return {
          segmentName: segment.segment_name,
          elements: isActive
            ? draft
            : cached?.draft ?? storedCurrent?.elements ?? segment.elements.map(draftFromElement),
        };
      })
      : [{ segmentName: '', elements: draft }];
    return segments.flatMap((segment) => segment.elements.flatMap((element) => {
      const reason = operationModeMismatch(element, operationMode);
      return reason ? [{ seq: element.seq, segmentName: segment.segmentName, reason }] : [];
    }));
  }, [activeSegmentId, draft, loaded, stationId, taskId]);
  const periodicAverageGoodQty = useMemo(() => {
    const samples = cycleObservations.filter((cycle) => cycle.include_in_stats
      && cycle.good_qty > 0
      && (cycle.status === 'normal' || cycle.status === 'variant'));
    return samples.length
      ? samples.reduce((sum, cycle) => sum + cycle.good_qty, 0) / samples.length
      : 0;
  }, [cycleObservations]);
  const periodicStandardTotal = useMemo(() => {
    return Math.round(draft
      .filter((element) => element.activity_kind === 'periodic' && Number(element.outlier_flag) !== 1)
      .reduce((sum, element) => {
        const frequency = Number(element.frequency_qty ?? 1);
        const divisor = element.frequency_unit === 'cycle' ? frequency * periodicAverageGoodQty : frequency;
        return divisor > 0
          ? sum + stdTime(element.dur_s, element.rating, element.allowance) / divisor
          : sum;
      }, 0) * 100) / 100;
  }, [draft, periodicAverageGoodQty]);

  const localCycleMetrics = useMemo<CycleMetrics | null>(() => {
    const included = effectiveWorkbenchCycles(cycleObservations);
    if (included.length === 0) return null;
    const batchTimes = included.map((cycle) => (cycle.end_ms - cycle.start_ms) / 1000);
    const unitTimes = included.map((cycle, index) => batchTimes[index] / cycle.good_qty);
    const totalGoodQty = included.reduce((sum, cycle) => sum + cycle.good_qty, 0);
    const observedMean = batchTimes.reduce((sum, value) => sum + value, 0) / totalGoodQty;
    const unitMean = unitTimes.reduce((sum, value) => sum + value, 0) / unitTimes.length;
    const variance = unitTimes.length > 1
      ? unitTimes.reduce((sum, value) => sum + ((value - unitMean) ** 2), 0) / (unitTimes.length - 1)
      : null;
    const stdev = variance === null ? null : Math.sqrt(variance);
    return {
      sample_count: included.length,
      total_good_qty: totalGoodQty,
      average_batch_ct: Math.round((batchTimes.reduce((sum, value) => sum + value, 0) / included.length) * 100) / 100,
      observed_ct_average: Math.round(observedMean * 100) / 100,
      standard_ct_average: stats.ct,
      sample_stdev: stdev === null ? null : Math.round(stdev * 100) / 100,
      cv: stdev === null || unitMean === 0 ? null : stdev / unitMean,
    };
  }, [cycleObservations, stats.ct]);
  const sampleAdequacy = useMemo(() => {
    const sampleCount = cycleObservations.length > 0
      ? localCycleMetrics?.sample_count ?? 0
      : Number.isInteger(cycles) && cycles >= 0 ? cycles : null;
    const sampleCv = cycleObservations.length > 0
      ? localCycleMetrics?.cv ?? null
      : Number.isFinite(cv) ? cv : null;
    const policy = samplePolicyState.status === 'ready' ? samplePolicyState.policy : null;
    return assessWorkbenchSampleAdequacy(sampleCount, sampleCv, policy);
  }, [cycleObservations.length, localCycleMetrics, cycles, cv, samplePolicyState]);
  const activeSamplePolicy = samplePolicyState.status === 'ready' ? samplePolicyState.policy : null;
  const currentSampleCv = cycleObservations.length > 0 ? localCycleMetrics?.cv ?? null : cv;
  const sampleStatusText = sampleAdequacy.status === 'met'
    ? '已达标'
    : sampleAdequacy.status === 'insufficient'
      ? `还差 ${sampleAdequacy.remainingCount} 个`
      : sampleAdequacy.status === 'invalid'
        ? '样本数无效'
        : samplePolicyState.status === 'loading' ? '读取门槛中' : '门槛待校验';
  const sampleStatusClass = sampleAdequacy.status === 'met'
    ? 't-teal'
    : sampleAdequacy.status === 'insufficient' ? 't-amber' : 't-gray';
  const sampleCountLabel = sampleAdequacy.sampleCount === null
    ? '有效样本数无效'
    : sampleAdequacy.requiredCount === null
      ? `${sampleAdequacy.sampleCount} 个有效循环`
      : `${sampleAdequacy.sampleCount}/${sampleAdequacy.requiredCount} 个有效循环`;
  const sampleProgressLabel = `${sampleCountLabel} · ${sampleStatusText}`;
  const beginnerGuidance = useMemo(() => getWorkbenchGuidance({
    canWrite,
    hasVideo: Boolean(videoUrl),
    cycleCount: cycleObservations.length,
    actionCount: draft.filter((element) => element.activity_kind !== 'periodic').length,
    sampleStatus: sampleAdequacy.status,
    sampleCount: sampleAdequacy.sampleCount,
    requiredCount: sampleAdequacy.requiredCount,
    remainingCount: sampleAdequacy.remainingCount,
  }), [canWrite, videoUrl, cycleObservations.length, draft, sampleAdequacy]);

  /** 手别分布（空态速览用） */
  const handCount = useMemo(() => {
    const m: Record<string, number> = { L: 0, R: 0, B: 0 };
    for (const d of draft.filter((element) => element.activity_kind !== 'periodic' && element.actor_kind !== 'machine')) {
      m[d.hand] = (m[d.hand] ?? 0) + 1;
    }
    return m;
  }, [draft]);

  const totalMs = useMemo(() => {
    const end = draft.filter((element) => element.activity_kind !== 'periodic')
      .reduce((acc, d) => Math.max(acc, elEndMs(d), d.machine_enabled ? d.machine_end_ms ?? 0 : 0), 0);
    return Math.max(end, playhead, 20000);
  }, [draft, playhead]);

  const widthPx = (totalMs / 1000) * PX_PER_SEC + 40;

  /** 草稿右缘（人员或设备区间的最大止点，ms）：自动跟随的观测对象（totalMs 含播放头/20s 下限，不适用） */
  const draftEndMs = useMemo(() => draft
    .filter((element) => element.activity_kind !== 'periodic')
    .reduce((m, d) => Math.max(m, elEndMs(d), d.machine_enabled ? d.machine_end_ms ?? 0 : 0), 0), [draft]);

  const machineTimelineRows = useMemo(() => {
    const intervals = draft.filter((element) => element.activity_kind !== 'periodic'
      && (element.actor_kind === 'machine'
        || (element.machine_enabled === true
          && Number.isFinite(element.machine_start_ms)
          && Number.isFinite(element.machine_end_ms)
          && Number(element.machine_end_ms) > Number(element.machine_start_ms))))
      .sort((a, b) => {
        const startA = a.actor_kind === 'machine' ? a.start_ms : Number(a.machine_start_ms);
        const startB = b.actor_kind === 'machine' ? b.start_ms : Number(b.machine_start_ms);
        return startA - startB || a.seq - b.seq;
      });
    const lanes: Draft[][] = [];
    for (const element of intervals) {
      const startMs = element.actor_kind === 'machine' ? element.start_ms : Number(element.machine_start_ms);
      const laneIndex = lanes.findIndex((lane) =>
        (lane[lane.length - 1].actor_kind === 'machine'
          ? elEndMs(lane[lane.length - 1])
          : Number(lane[lane.length - 1].machine_end_ms)) <= startMs);
      if (laneIndex < 0) lanes.push([element]);
      else lanes[laneIndex].push(element);
    }
    return lanes;
  }, [draft]);

  useLayoutEffect(() => { draftRef.current = draft; }, [draft]);

  /**
   * v3.49 时间线横向自动跟随（用户需求：片段增多后新增片段被右缘遮挡）：
   * 草稿右缘**增长**时，滚动条自动右移，使最右侧片段的止点保持可见，并在右侧
   * 至少预留 1/5 片段宽度的空白（片段宽度=止点最大者的渲染宽度），新增片段不被遮挡。
   * 不触发：右缘缩短（删除/收缩只回写基线）、已在视图内（尊重用户手动滚动位置）、
   * 拖拽进行中（防抖动反馈，pointerup 后补一次）。
   * 坐标口径：块 left 相对 tl-lane，lane 前有 40px 手别标签列（.wb-tl .tl-label），
   * 与刻度尺 44px 左移同一量级，取 44 留 4px 冗余。
   */
  const followRightEdge = useCallback(() => {
    const wrap = tlWrapRef.current;
    if (!wrap || draggingRef.current) return;
    const list = draftRef.current;
    if (list.length === 0) return;
    const rightEdge = (element: Draft) => Math.max(
      elEndMs(element),
      element.actor_kind !== 'machine' && element.machine_enabled ? element.machine_end_ms ?? 0 : 0,
    );
    const last = list.reduce((best, d) => (rightEdge(d) > rightEdge(best) ? d : best));
    const endMs = rightEdge(last);
    const machineWidth = last.actor_kind !== 'machine' && last.machine_enabled && last.machine_start_ms != null && last.machine_end_ms != null
      ? ((last.machine_end_ms - last.machine_start_ms) / 1000) * PX_PER_SEC
      : 0;
    const segW = Math.max(10, durToGrid(last.dur_s) * PX_PER_SEC, machineWidth);
    const target = 44 + (endMs / 1000) * PX_PER_SEC + segW / 5;
    const visibleRight = wrap.scrollLeft + wrap.clientWidth;
    if (target > visibleRight) wrap.scrollLeft = Math.ceil(target - wrap.clientWidth);
  }, []);

  const focusTimelineAt = useCallback((ms: number) => {
    const wrap = tlWrapRef.current;
    if (!wrap) return;
    const pointX = 44 + (ms / 1000) * PX_PER_SEC;
    const margin = 24;
    const visibleLeft = wrap.scrollLeft + 44;
    const visibleRight = wrap.scrollLeft + wrap.clientWidth;
    if (pointX < visibleLeft + margin) {
      wrap.scrollLeft = Math.max(0, Math.floor(pointX - 44 - margin));
    } else if (pointX > visibleRight - margin) {
      wrap.scrollLeft = Math.ceil(pointX - wrap.clientWidth + margin);
    }
  }, []);

  useEffect(() => {
    const prev = tlEdgeRef.current;
    tlEdgeRef.current = draftEndMs;
    // 左边界拖拽的 10ms 时长网格舍入可能让右缘漂移几毫秒，不应因此改变用户视口。
    if (draftEndMs - prev < 10) return;
    // Explicit focus requests (for example O-key trimming) take priority over following the new right edge.
    if (tlPendingFocusMsRef.current !== null) return;
    // 容器未挂载（时间线收起/在「清单」页签）时记下待跟随，切回时间线再补一次
    if (tlWrapRef.current) followRightEdge();
    else tlPendingRef.current = true;
  }, [draftEndMs, followRightEdge]);

  useEffect(() => {
    if (!tlOpen || panelTab !== 'timeline' || !tlPendingRef.current) return;
    tlPendingRef.current = false;
    requestAnimationFrame(followRightEdge);
  }, [tlOpen, panelTab, followRightEdge]);

  useEffect(() => {
    const focusMs = tlPendingFocusMsRef.current;
    if (focusMs === null || !tlOpen || panelTab !== 'timeline') return;
    tlPendingFocusMsRef.current = null;
    requestAnimationFrame(() => focusTimelineAt(focusMs));
  }, [tlFocusRequest, tlOpen, panelTab, focusTimelineAt]);

  /**
   * 视频画面实测适配（v3.15）：
   * 监看区屏幕容器由 CSS 弹性布局吃满剩余空间，这里只按容器真实尺寸反推等比帧大小——
   * 帧永远取「容器内宽高双侧贴齐的最大画面」，从根上消除黑边；窗口缩放、全屏、
   * 时间线收起等任何尺寸变化都由 ResizeObserver 触发重算（实测而非估算）。
   */
  useLayoutEffect(() => {
    const el = screenRef.current;
    if (!el) return;
    const fit = () => {
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) return;
      const vw = Math.min(r.width, r.height * videoAr);
      const next = { w: Math.max(80, Math.round(vw)), h: Math.max(45, Math.round(vw / videoAr)) };
      setVideoBox((prev) => (prev && prev.w === next.w && prev.h === next.h ? prev : next));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [videoAr, isFull, tlOpen, loaded]);

  /**
   * 舞台宽度反推（v3.15.1）：画面不留黑边的关键在「舞台本身等于画面比例」。
   * 做法：主区高度 − 控制栏/边框 = 画面可用高度，× 宽高比 = 画面应有的宽度，
   * 直接把栅格左列设成这个宽度；让出的横向空间自动归检查器（表单更宽，更好填）。
   * 窗口/时间线/全屏任何尺寸变化都由 ResizeObserver 重算（实测，不估算）。
   */
  useLayoutEffect(() => {
    const main = mainRef.current;
    const stageEl = main?.querySelector('.wb-stage') as HTMLElement | null;
    const screenEl = screenRef.current;
    if (!main || !stageEl || !screenEl) return;
    const fit = () => {
      const mainH = main.clientHeight;
      const mainW = main.clientWidth;
      if (mainH < 120 || mainW < 320) return;
      // 舞台内非画面部分（控制栏 + 边框）：随宽度变化不换行，视为常量
      const chromeH = stageEl.offsetHeight - screenEl.clientHeight;
      const availH = Math.max(90, mainH - chromeH);
      const needW = availH * videoAr + 2;
      // 布局策略（v3.15.2）：视频优先获得 ≥55% 主区宽度
      // 检查器折叠时视频占满；否则检查器最小 280px（紧凑模式，表单仍可用）
      let maxW: number;
      if (inspectorCollapsed) {
        maxW = mainW; // 折叠状态：视频吃满主区
      } else {
        // 动态比例：视频至少 55%，检查器至少 280px + 间距 12px
        const inspectorMin = 280;
        const gap = 12;
        const ratioMin = Math.floor(mainW * 0.55); // 视频 ≥55%
        const inspectorBound = mainW - inspectorMin - gap; // 检器保底后的上限
        maxW = Math.max(ratioMin, inspectorBound); // 取两者中更宽的（保证视频够大）
      }
      const next = Math.round(Math.max(280, Math.min(needW, maxW)));
      setStageW((prev) => (prev === next ? prev : next));
    };
    fit();
    // 双保险：首帧布局未必稳定（顶栏折行、时间线条收放都会改变主区高度），
    // 观察主区 + 屏幕容器两者，任何一方变化都重算一次即收敛（画面宽变、高不变）
    const ro = new ResizeObserver(fit);
    ro.observe(main);
    ro.observe(stageEl);
    ro.observe(screenEl);
    const raf = requestAnimationFrame(fit);
    return () => { ro.disconnect(); cancelAnimationFrame(raf); };
  }, [videoAr, isFull, tlOpen, loaded, inspectorCollapsed]);

  /** 全屏（把整个工作台铺满屏幕：视频、检查器、时间线一起变大，探索式查看用） */
  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await wbRef.current?.requestFullscreen?.();
    } catch { /* 浏览器拒绝（非用户手势等）时静默 */ }
  }, []);

  useEffect(() => {
    const onFs = () => setIsFull(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  /** 采样真实帧率：播放中收集 12 个相邻帧间隔，取中位数并吸附到常见档位后停止。
      服务端 canonical fps 已供数时跳过（不覆盖服务端口径，ADR-VID-001 决策 6）。 */
  useEffect(() => {
    if (fpsSampled.current || !videoUrl || serverFpsRef.current) return;
    const v = videoRef.current as any;
    if (!v || typeof v.requestVideoFrameCallback !== 'function') return;
    let last = -1;
    const samples: number[] = [];
    const onFrame = (_now: number, meta: any) => {
      const t = meta.mediaTime * 1000;
      if (last >= 0) {
        const d = t - last;
        if (d > 1 && d < 120) samples.push(d);
      }
      last = t;
      if (samples.length < 12) { v.requestVideoFrameCallback(onFrame); return; }
      samples.sort((a, b) => a - b);
      const guess = 1000 / samples[Math.floor(samples.length / 2)];
      const COMMON = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 120];
      const best = COMMON.reduce((prev, cur) => (Math.abs(cur - guess) < Math.abs(prev - guess) ? cur : prev), COMMON[0]);
      fpsSampled.current = true;
      setFps(best);
    };
    v.requestVideoFrameCallback(onFrame);
  }, [videoUrl]);

  /** 帧步进引擎配置同步（SPEC-VID-P0 §6）：切源 / 帧率变化 / 代理就绪时重绑。
      keyframeList（P0.5 服务端来源）：index.json 的 keyframes（源 I 帧时刻，毫秒）→ 秒——
      代理未就绪回退原始视频时吸附最近 I 帧（原为退化 1/fps 网格）；代理就绪后步进逐帧精确。 */
  useEffect(() => {
    engine.load(videoRef.current, { fps, proxyActive, keyframeList: keyframesSec });
  }, [engine, fps, proxyActive, videoUrl, keyframesSec]);

  /** 定位播放头（行业惯例：定位即暂停——帧级查看模式，空格恢复播放） */
  const seek = (ms: number) => {
    const v = videoRef.current;
    const maxMs = v && Number.isFinite(v.duration) ? v.duration * 1000 : Math.max(0, ms);
    const clamped = Math.round(Math.min(maxMs, Math.max(0, ms)));
    setPlayhead(clamped);
    segEndRef.current = null;
    segFinishedRef.current = false;
    if (v) {
      if (!v.paused) v.pause();
      v.currentTime = clamped / 1000;
    }
  };

  const onVideoTime = () => {
    const v = videoRef.current;
    // 暂停后的迟到 timeupdate 不得覆盖停止回调写入的真实呈现帧；定位/帧步进本身会显式回写播放头。
    if (v && !v.paused) setPlayhead(Math.round(v.currentTime * 1000));
  };

  /** 帧级定位（useVideoEngine 版 seek：定位即暂停 + 播放头回写，语义与 seek 一致） */
  const seekFrame = (frame: number) => {
    const v = videoRef.current;
    if (v && !v.paused) v.pause();
    engine.seekToFrame(frame);
    segEndRef.current = null;
    segFinishedRef.current = false;
    if (v) setPlayhead(Math.round(v.currentTime * 1000));
  };

  /** 单帧步进（v3.57 收编：←/→ 键与传输条 ←/→ 按钮统一入口）。
      旧实现 seek(playhead ± frameMs) 吃闭包陈旧 playhead + 浏览器 seek 关键帧吸附，
      连点会漂移；改走 engine.stepFrame（SPEC-VID-P0 §6：以 v.currentTime 为真值源，
      f=round(t×fps)+dir 帧网格精确落帧；代理视频逐帧精确，原始视频 1/fps 网格 = 原精度不劣化）。
      Shift/Alt 步长变体保持旧 seek 路径（1s 粗跳 / 1/4 帧——后者低于帧网格精度，语义不变）。 */
  const stepFrameBy = (dir: -1 | 1) => {
    const v = videoRef.current;
    if (!v) { seek(Math.max(0, playhead + dir * frameMs)); return; }
    if (!v.paused) v.pause();
    engine.stepFrame(dir);
    setPlayhead(Math.round(v.currentTime * 1000));
    segEndRef.current = null;
    segFinishedRef.current = false;
  };

  /* rAF 平滑播放头；单次片段另用 requestVideoFrameCallback 在实际呈现帧到止点时暂停。
     不再先越过止点再回写 currentTime——反向 seek 会让用户看到明确的回帧。 */
  useEffect(() => {
    if (!playing) return;
    const v = videoRef.current as any;
    let raf = 0;
    let videoFrame = 0;
    const hasFrameCallback = Boolean(v && typeof v.requestVideoFrameCallback === 'function');
    const stopSingle = () => {
      const sel = selRef.current;
      if (!v || !sel) return;
      v.pause();
      // 停止后的时间码显示清单的逻辑止点；视频真实停帧不回写，避免视觉回帧。
      setPlayhead(elEndMs(sel));
      segEndRef.current = null;
      segFinishedRef.current = true;
    };

    if (hasFrameCallback) {
      const onFrame = (_now: number, metadata: { mediaTime: number }) => {
        const sel = selRef.current;
        if (!v.paused && sel && segEndRef.current != null && !segLoopRef.current &&
            metadata.mediaTime * 1000 >= elEndMs(sel)) {
          stopSingle();
          return;
        }
        if (!v.paused) videoFrame = v.requestVideoFrameCallback(onFrame);
      };
      videoFrame = v.requestVideoFrameCallback(onFrame);
    }

    const tick = () => {
      if (v && !v.paused) {
        const ms = Math.round(v.currentTime * 1000);
        const sel = selRef.current;
        if (sel && segEndRef.current != null && ms >= elEndMs(sel)) {
          if (segLoopRef.current) {
            const from = Math.max(0, sel.start_ms - PREROLL_MS);
            v.currentTime = from / 1000;
            setPlayhead(from);
          } else if (!hasFrameCallback) {
            // 无 rVFC 的浏览器由 rAF 兜底：同样直接暂停，绝不向后 seek。
            stopSingle();
          } else {
            // 等本轮呈现回调停止；播放头钳在止点，避免先向右越界再向左回写。
            setPlayhead(elEndMs(sel));
          }
        } else {
          setPlayhead(ms);
        }
      }
      if (!v || !v.paused) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      if (hasFrameCallback && videoFrame) v.cancelVideoFrameCallback(videoFrame);
    };
  }, [playing]);

  /** 选中要素变化：同步 selRef；取消选中即退出片段模式 */
  useEffect(() => {
    selRef.current = selectedElement;
    segFinishedRef.current = false;
    if (!selectedElement) segEndRef.current = null;
  }, [selectedElement]);

  /* 播放速度即时应用（video.playbackRate） */
  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = speed;
  }, [speed, videoUrl]);

  /** 起播（空格 / 播放按钮 / 点击视频共用；L 连续正放另有独立入口）：选中要素时进入片段模式——
      默认单次：从「起点-预卷0.4s」起播，实际呈现帧到达止点即停，不再回退 seek；
      循环开关开启则回到起点反复播。片段区间随拖拽边界实时生效。 */
  const startPlay = useCallback((rate?: number, selectedOverride?: Draft) => {
    const v = videoRef.current;
    if (!v) return;
    const replayFinished = segFinishedRef.current;
    segFinishedRef.current = false;
    const sel = selectedOverride ?? selRef.current;
    if (sel) {
      const end = elEndMs(sel);
      const from = Math.max(0, sel.start_ms - PREROLL_MS);
      const ph = Math.round(v.currentTime * 1000);
      // 自然播完后第一次空格直接重播；呈现帧到止点时 currentTime 可能仍略早于 end。
      if (replayFinished || ph < from || ph >= end) {
        v.currentTime = from / 1000;
        setPlayhead(from);
      }
      segEndRef.current = end;
    } else {
      segEndRef.current = null;
      segFinishedRef.current = false;
    }
    v.playbackRate = rate ?? speed;
    void v.play().catch(() => setPlaying(false));
  }, [speed]);

  /** 播放/暂停（空格键与按钮共用；play() 异步需 catch）。 */
  const togglePlay = useCallback((selectedOverride?: Draft) => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) startPlay(undefined, selectedOverride);
    else v.pause();
  }, [startPlay]);

  /**
   * JKL 传输三键：
   *  J 按住 = 按帧回退倒放，Shift+J = 后退 10 帧；L 按住 = 连续正放，松开即停帧对齐。
   *  K = 播放/暂停：暂停时从当前播放头连续正放，播放时暂停并帧对齐。
   *  K/L 连续正放都不进片段模式、不设止点、不回卷；空格与播放按钮才负责片段单次/循环播放。
   */
  const lHeldRef = useRef(false);
  const jHeldRef = useRef(false);
  const jTimerRef = useRef<number | null>(null);
  /** 连续恢复播放：清除片段止点哨兵，尤其不能在要素止点处重新预卷起播。 */
  const playContinuous = () => {
    const v = videoRef.current;
    if (!v) return;
    segEndRef.current = null;
    segFinishedRef.current = false;
    v.playbackRate = speed;
    void v.play().catch(() => setPlaying(false));
  };
  /** K 播放/暂停：恢复时走连续正放，避免在片段止点重新预卷起播。 */
  const toggleContinuousPlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) { playContinuous(); return; }
    v.pause();
    const stopped = Math.round(v.currentTime * 1000);
    const snapped = Math.round(Math.round(stopped / frameMs) * frameMs);
    setPlayhead(snapped);
    segEndRef.current = null;
    segFinishedRef.current = false;
  };
  const shuttleHoldStart = () => {
    if (lHeldRef.current) return;
    lHeldRef.current = true;
    playContinuous();
  };
  const shuttleHoldEnd = () => {
    if (!lHeldRef.current) return;
    lHeldRef.current = false;
    const v = videoRef.current;
    if (v && !v.paused) {
      v.pause();
      /* 松开即停：与 K 同样帧对齐——走 useVideoEngine.snapToFrameGrid（SPEC-VID-P0 §6：
         代理吸附最近 1/fps 吸收浮点误差；非代理吸附最近关键帧；v3.29 取整到整数毫秒） */
      engine.snapToFrameGrid();
      setPlayhead(Math.round(v.currentTime * 1000));
      segEndRef.current = null;
      segFinishedRef.current = false;
    }
  };
  /** J 倒放结束（先声明：jShuttleStart 的首帧 tick 同步路径可能立即触底调用） */
  const jShuttleEnd = () => {
    if (!jHeldRef.current && jTimerRef.current == null) return;
    jHeldRef.current = false;
    if (jTimerRef.current != null) {
      window.clearInterval(jTimerRef.current);
      jTimerRef.current = null;
    }
  };
  /** J 按帧倒放：暂停态 + 定时器步进退帧；以 v.currentTime 为真值源。 */
  const jShuttleStart = () => {
    const v = videoRef.current;
    if (!v || jHeldRef.current) return;
    jHeldRef.current = true;
    segFinishedRef.current = false;
    if (!v.paused) v.pause();
    const interval = Math.max(16, Math.round(frameMs / speed));
    const tick = () => {
      engine.stepFrame(-1);
      const next = v.currentTime;
      setPlayhead(Math.round(next * 1000));
      if (next <= 0) jShuttleEnd();
    };
    tick();
    jTimerRef.current = window.setInterval(tick, interval);
  };
  useEffect(() => () => { if (jTimerRef.current != null) window.clearInterval(jTimerRef.current); }, []);

  /** 边界集合：所有要素起止点去重升序（↑/↓ 在边界间跳转） */
  const boundaries = useMemo(() => {
    const set = new Set<number>();
    for (const d of draft) { set.add(Math.round(d.start_ms)); set.add(elEndMs(d)); }
    return [...set].sort((a, b) => a - b);
  }, [draft]);

  const jumpBoundary = (dir: 'prev' | 'next') => {
    const eps = frameMs / 2;
    if (dir === 'prev') {
      const prev = [...boundaries].reverse().find((b) => b < playhead - eps);
      if (prev !== undefined) seek(prev);
    } else {
      const next = boundaries.find((b) => b > playhead + eps);
      if (next !== undefined) seek(next);
    }
  };

  /** 找覆盖播放头的要素（分割动作的目标：无需先点选） */
  const elementAtPlayhead = useCallback(() =>
    draft.find((d) => playhead >= d.start_ms && playhead < elEndMs(d)) ?? null,
    [draft, playhead]);

  const splitAtPlayhead = (key?: string) => {
    const targetKey = key ?? elementAtPlayhead()?.key ?? null;
    if (!targetKey) return;
    setSubmitted(false); // v3.45 草稿脏检查（P1-1）：结构性变更复位 submitted
    setDraft((prev) => {
      const target = prev.find((d) => d.key === targetKey);
      if (!target) return prev;
      const end = elEndMs(target);
      /* v3.29：分割点取整到整数毫秒（播放头可能是帧量化分数值，如 2066.67ms） */
      const splitMs = Math.max(0, Math.round(playhead));
      if (splitMs <= target.start_ms + frameMs || splitMs >= end - frameMs) return prev;
      const firstDur = durToGrid((splitMs - target.start_ms) / 1000);
      /* 第二半起点 = 第一半起点 + 第一半网格化时长——恒等于后端 V2 止点公式，
         两半在服务端判定中逐毫秒连续，杜绝 1~5ms 幻影"时间重叠"（根因：旧实现第二半
         起点取分数播放头原值，而第一半时长按 10ms 取整，两端舍入方向不一致） */
      const secondStart = target.start_ms + Math.round(firstDur * 1000);
      const first: Draft = { ...target, dur_s: firstDur };
      const second: Draft = {
        ...target,
        key: `${target.key}-s${Date.now()}`,
        start_ms: secondStart,
        dur_s: durToGrid((end - secondStart) / 1000),
      };
      return prev.flatMap((d) => (d.key === targetKey ? [first, second] : d));
    });
  };

  /** 使时间段连续（v3.55，用户需求）：右键片段 → 弹出确认 → 把该片段起点对齐到
      「相邻上一个片段」（按 start_ms 升序的前一个要素）的止点。
      **止点保持不变**：新起点 = 上一片段止点，新时长 = 原止点 - 新起点（长度可变、止点不动）。
      目标已是第一个片段（无前一个）时提示；起点与目标一致时无操作；
      上一片段止点已 ≥ 本片段止点（新时长为非正）时提示无法操作。 */
  const makeContiguous = () => {
    if (!contiguousTarget) return;
    const target = contiguousTarget.el;
    const sorted = draft.filter((element) => element.activity_kind !== 'periodic' && element.actor_kind !== 'machine')
      .sort((a, b) => a.start_ms - b.start_ms);
    const idx = sorted.findIndex((d) => d.key === target.key);
    if (idx <= 0) {
      setFlash(`#${target.seq} 已是第一个片段，没有可对齐的上一个片段`);
      setTimeout(() => setFlash(null), 2200);
      setContiguousTarget(null);
      return;
    }
    const prev = sorted[idx - 1];
    const prevEnd = elEndMs(prev);
    const curEnd = elEndMs(target); // 止点，保持不变
    if (Math.round(target.start_ms) === prevEnd) {
      setFlash(`#${target.seq} 起点已与 #${prev.seq} 止点连续（${fmtTimecode(prevEnd)}）`);
      setTimeout(() => setFlash(null), 2200);
      setContiguousTarget(null);
      return;
    }
    const newDurMs = curEnd - prevEnd; // 新时长（ms）
    if (newDurMs <= 0) {
      setFlash(`#${target.seq} 无法连续：#${prev.seq} 止点（${fmtTimecode(prevEnd)}）已在本片段止点之后`);
      setTimeout(() => setFlash(null), 2600);
      setContiguousTarget(null);
      return;
    }
    /* 止点不动、长度可变：起点对齐上一止点，时长改为「原止点 - 新起点」并量化到 10ms 网格 */
    update(target.key, {
      start_ms: Math.round(prevEnd),
      dur_s: durToGrid(newDurMs / 1000),
    });
    setFlash(`#${target.seq} 起点 → ${fmtTimecode(prevEnd)}（止点 ${fmtTimecode(curEnd)} 不变）`);
    setTimeout(() => setFlash(null), 2500);
    setContiguousTarget(null);
  };

  /** 新增要素：dupFrom 传入时复制其属性（“同上”快速记录：流水线动作类型重复率高）。
      手别默认"双手"并跨要素延续（用户反馈：选过 L/R 后续要素沿用，省去逐要素点选）。
      v3.26 连续生成（用户反馈）：时间起点=前一动作要素的止点（首条例外：落播放头）——各片段拼接为连续时间轴，不留空缺；
      默认时长取交付参数区「新要素默认时长」设定（同上新增沿用来源要素时长）。
      v3.65（用户反馈）：选中中间要素后点「新增」，新要素插到**该要素之后**。
      T143：在当前循环插入不超过 1 秒的新片段，并将本循环后续动作等长后移（纯设备模式包含设备动作）；
      插入不改变其它循环/周期作业及循环止点，空间不足时阻止并提示。 */
  const addElement = (dupFrom?: Draft): Draft | null => {
    const key = `new-${Date.now()}`;
    setSubmitted(false); // v3.45 草稿脏检查（P1-1）：新增要素复位 submitted（addSameAsLast/commitAndNext 同走此函数）
    /* 追加起点=全部要素的最大止点（止点按 elEndMs=后端 V2 同公式计算，链接起点与落库止点逐毫秒一致；
       不取"最后起始要素"的止点——拖拽交叉时后者会回退重叠）。插入起点=选中要素止点。 */
    const sorted = draft.filter((element) => element.activity_kind !== 'periodic')
      .sort((a, b) => a.start_ms - b.start_ms);
    const anchorIdx = !dupFrom && selected ? sorted.findIndex((d) => d.key === selected) : -1;
    const anchor = anchorIdx >= 0 ? sorted[anchorIdx] : null;
    const timedDraft = draft.filter((element) => element.activity_kind !== 'periodic'
      && (loaded?.operationMode === 'machine_only' || element.actor_kind !== 'machine'));
    const prevEnd = timedDraft.reduce((m, d) => Math.max(m, elEndMs(d)), 0);
    const startMs = anchor
      ? Math.round(elEndMs(anchor))
      : (timedDraft.length > 0 ? Math.round(prevEnd) : Math.max(0, Math.round(playhead)));
    let durS = durToGrid(dupFrom ? dupFrom.dur_s : anchor ? Math.min(newDurS, 1) : newDurS);
    let next: Draft | null = null;
    if (anchor) {
      next = sorted[anchorIdx + 1] ?? null;
      durS = Math.max(durToGrid(frameMs / 1000), durS);
    }
    const defaultMachineActor = loaded?.operationMode === 'machine_only';
    const defaultType = defaultMachineActor ? '机器自动' : '拿取';
    const base: Draft = {
      key,
      seq: 0, // 插入后按时间轴统一重排（见下方 setDraft）
      start_ms: startMs,
      /* v3.29：默认时长量化到 10ms 网格（与 DECIMAL(10,2) 存储一致，杜绝链接/落库舍入错位） */
      dur_s: durS,
      actor_kind: defaultMachineActor ? 'machine' : 'person',
      hand: defaultMachineActor ? 'B' : dupFrom ? dupFrom.hand : handMemo,
      type: defaultType,
      desc: defaultMachineActor ? '新设备作业' : '新要素',
      va_class: typeDefaultOf(defaultType),
      va_reason: '',
      outlier_flag: 0,
      outlier_reason: '',
      rating: 1,
      allowance: 0.02,
      cycle_id: anchor ? anchor.cycle_id : cycleForRange(startMs, durS)?.cycle_id,
      cycle_action_key: newCycleActionKey(),
      // 新建要素未评定：界面显"未评定"，督促提交前集中评定（会审 P0-1）
      rated: undefined,
    };
    if (dupFrom && (!defaultMachineActor || dupFrom.actor_kind === 'machine')) {
      Object.assign(base, {
        actor_kind: dupFrom.actor_kind ?? 'person',
        hand: dupFrom.hand, type: dupFrom.type, va_class: dupFrom.va_class,
        rating: dupFrom.rating, allowance: dupFrom.allowance,
        desc: dupFrom.desc, outlier_flag: 0, outlier_reason: '',
        rated: dupFrom.rated,
      });
    }
    setHandMemo(base.hand);
    let shiftedCount = 0;
    if (anchor) {
      const cycleEndMs = cycleObservations.find((cycle) => cycle.cycle_id === anchor.cycle_id)?.end_ms;
      const plan = rippleInsert(
        draft,
        anchor.key,
        base,
        cycleEndMs,
        loaded?.operationMode === 'machine_only',
      );
      if (!plan) {
        setError(`无法在循环 ${cycleObservations.find((cycle) => cycle.cycle_id === anchor.cycle_id)?.cycle_no ?? ''} 插入 ${durS.toFixed(2)} 秒片段：后续动作将超出已标记循环止点。请先调整循环止点或缩短新要素默认时长。`);
        return null;
      }
      shiftedCount = plan.shiftedCount;
      const ordered = reindexByStart(shiftMachineIntervalsForMovedElements(draft, plan.elements));
      draftRef.current = ordered;
      setDraft(ordered);
    } else {
      setDraft((prev) => reindexByStart([...prev, base]));
    }
    setSelected(key);
    // 只在「插到中间」时提示；追加到末尾（含 完成·下一个 的连续新建）不抢「已记录 #N」的提示
    const insertedMid = Boolean(anchor && next);
    if (insertedMid && anchor) {
      setFlash(`已在 #${anchor.seq} 后插入 ${durS.toFixed(2)} 秒片段，后续动作已后移 ${shiftedCount} 项`);
      setTimeout(() => setFlash(null), 2500);
    }
    /* v3.26 对象继承预填：不整体复制上一要素——结构化字段草稿按「上一动作→拿取（默认型）」判定重建
       （yes/conditional 才带对象值进来，其余字段一律空，由用户按新动作填）；真正的预填发生在
       用户选定下一动作类型的 onChange（彼时才知道下一动作是什么）。插入时以锚点为上一动作。 */
    const prevEl = anchor ?? (timedDraft.length > 0
      ? timedDraft.reduce((best, d) => (elEndMs(d) > elEndMs(best) ? d : best))
      : null);
    const { vals, hint } = carrySdFor(prevEl, base.type);
    setSdCustomVerb('');
    setSdValues(vals);
    setSdReach('');
    setCarryHint(hint ? { key, msg: hint } : null);
    return base;
  };

  const addSameAsLast = () => {
    const sorted = draft.filter((element) => element.activity_kind !== 'periodic')
      .sort((a, b) => a.start_ms - b.start_ms);
    addElement(sorted[sorted.length - 1] ?? undefined);
  };

  /**
   * 完成当前要素并进入下一个（回车 / "完成·下一个"按钮 / Ctrl+Enter / 工具箱共用）。
   * 语义：本地草稿即刻记录（最终入库仍走提交分解）→ 选中下一要素并把播放头带过去。
   * 已是最后一个则按连续生成新建一个（起点=当前止点，v3.26），形成流水线式连续记录。
   * v3.27 焦点策略（用户实测反馈）：完成后**不聚焦描述框，主动失焦到 body**——
   * 现场习惯是「填完本条 → 紧接按 L 播视频 → 用 I/O 定下一要素起止点」，
   * 焦点落输入框会把 L 吃成文本（全局快捷键在 INPUT 聚焦时整体让位），还要多点一次鼠标。
   * 需要填描述/结构化字段时点一下即可（Tab 亦可）；「编辑」按钮仍聚焦描述框（显式编辑意图）。
   */
  const commitAndNext = () => {
    const sorted = draft.filter((element) => element.activity_kind !== 'periodic')
      .sort((a, b) => a.start_ms - b.start_ms);
    const idx = selected ? sorted.findIndex((d) => d.key === selected) : -1;
    const current = idx >= 0 ? sorted[idx] : null;
    const next = idx >= 0 ? sorted[idx + 1] : sorted[0] ?? null;
    setSubmitted(false); // v3.45 草稿脏检查（P1-1）：记录流转中视为草稿变更（无下一条时经 addElement 新建）
    if (current) {
      setFlash(`已记录 #${current.seq} ${current.desc}（共 ${draft.length} 条）`);
      setTimeout(() => setFlash(null), 2000);
    }
    if (next) {
      setSelected(next.key);
      seek(next.start_ms);
    } else {
      const created = addElement();
      if (created) seek(created.start_ms);
    }
    // 主动失焦：按钮/输入框都不留焦点——L/J/K/I/O/空格等全局快捷键即时生效，
    // 也避免焦点留在「完成·下一个」按钮上时空格/回车重复触发提交。
    (document.activeElement as HTMLElement | null)?.blur();
  };

  /**
   * 设起点 / 设止点（剪辑软件 I/O 惯例，快捷键 I / O）：把选中要素的边界直接落到播放头。
   * 修正误标的快速回路：←→ 逐帧对准 → 按 I/O 即改——不拖块、不滚检查器、不敲数字。
   * 边界非法（起点≥止点）时自动顺延一帧，时长恒为正（最小时长 = 1 帧）。
   */
  const setStartAtPlayhead = (targetKey?: string | null) => {
    const key = targetKey ?? selected;
    if (!key) { setFlash('先在时间线上选中一个要素，再设起点'); setTimeout(() => setFlash(null), 2000); return; }
    const el = draftRef.current.find((d) => d.key === key);
    if (!el) return;
    const s = Math.max(0, Math.round(playhead));
    const end = elEndMs(el);
    /* v3.29：时长按 10ms 网格量化——止点恒等于 s + round(dur*1000)，与后端存储口径一致 */
    if (s + frameMs >= end) update(key, { start_ms: s, dur_s: durToGrid(frameMs / 1000) });
    else update(key, { start_ms: s, dur_s: durToGrid((end - s) / 1000) });
    setSelected(key);
    tlPendingFocusMsRef.current = s;
    setTlFocusRequest((request) => request + 1);
    setFlash(`#${el.seq} 起点 → ${fmtTime(s)}`);
    setTimeout(() => setFlash(null), 2000);
  };

  const applyEndTrim = (key: string, requestedEndMs: number) => {
    const element = draftRef.current.find((item) => item.key === key);
    if (element?.actor_kind === 'machine') {
      const minimumDurationMs = Math.max(10, Math.ceil(durToGrid(frameMs / 1000) * 1000 / 10) * 10);
      const requested = Math.max(element.start_ms + minimumDurationMs, Math.round(requestedEndMs / 10) * 10);
      const cycle = element.cycle_id
        ? cycleObservations.find((item) => item.cycle_id === element.cycle_id)
        : undefined;
      const actualEndMs = cycle ? Math.min(requested, cycle.end_ms) : requested;
      if (actualEndMs <= element.start_ms) return null;
      const duration = durToGrid((actualEndMs - element.start_ms) / 1000);
      const next = draftRef.current.map((item) => item.key === key ? { ...item, dur_s: duration } : item);
      draftRef.current = next;
      setDraft(next);
      setCycleMetrics(null);
      setSubmitted(false);
      return {
        elements: next,
        actualEndMs: element.start_ms + Math.round(duration * 1000),
        shiftedCount: 0,
        machineIntervalSynced: false,
        cycleEndClamped: actualEndMs < requested,
        clamped: actualEndMs !== Math.round(requestedEndMs),
      };
    }
    const cycleEndMs = element?.cycle_id
      ? cycleObservations.find((cycle) => cycle.cycle_id === element.cycle_id)?.end_ms
      : undefined;
    const result = rippleResizeEnd(
      draftRef.current,
      key,
      requestedEndMs,
      durToGrid(frameMs / 1000) * 1000,
      cycleEndMs,
    );
    if (!result) return null;
    const shiftedElements = shiftMachineIntervalsForMovedElements(draftRef.current, result.elements);
    draftRef.current = shiftedElements;
    setDraft(shiftedElements);
    setCycleMetrics(null);
    setSubmitted(false);
    return result;
  };

  const applyDurationTrim = (key: string, durationS: number) => {
    const element = draftRef.current.find((item) => item.key === key);
    if (!element || !Number.isFinite(durationS) || durationS <= 0) return null;
    return applyEndTrim(key, element.start_ms + Math.round(durToGrid(durationS) * 1000));
  };

  const rippleSummary = (result: NonNullable<ReturnType<typeof applyEndTrim>>, previousEndMs: number) => {
    const deltaMs = result.actualEndMs - previousEndMs;
    const shifted = result.shiftedCount > 0
      ? `，后续 ${result.shiftedCount} 个动作整体${deltaMs > 0 ? '后移' : '前移'}`
      : '';
    const limited = result.cycleEndClamped
      ? '（已限制在循环止点内；如需继续扩展请先调整循环止点）'
      : result.clamped
        ? '（已按最小时长或 10ms 网格修正）'
        : '';
    return `${shifted}${limited}`;
  };

  const setEndAtPlayhead = (targetKey?: string | null) => {
    const key = targetKey ?? selected;
    if (!key) { setFlash('先在时间线上选中一个要素，再设止点'); setTimeout(() => setFlash(null), 2000); return; }
    const el = draftRef.current.find((d) => d.key === key);
    if (!el) { setFlash('当前选中的动作已变化，请重新选择后再设止点'); setTimeout(() => setFlash(null), 2400); return; }
    const end = Math.max(0, Math.round(playhead));
    const result = applyEndTrim(key, end);
    if (!result) {
      setFlash(`#${el.seq} 止点未调整：请确认这是当前循环内的视频动作`);
      setTimeout(() => setFlash(null), 2400);
      return;
    }
    // Ripple moves later actions; keep the edited row selected rather than shifting focus with them.
    setSelected(key);
    tlPendingFocusMsRef.current = result.actualEndMs;
    setTlFocusRequest((request) => request + 1);
    const machineSync = result.machineIntervalSynced ? '（设备区间已同步）' : '';
    setFlash(`#${el.seq} 止点已设为 ${fmtTime(result.actualEndMs)}${machineSync}${rippleSummary(result, elEndMs(el))}`);
    setTimeout(() => setFlash(null), 3000);
  };

  /**
   * 边界微调（NLE Trim 惯例，v3.19）：选中要素的起/止点按帧步进——
   * `,` 起点−1帧 · `.` 起点+1帧 · `[` 止点−1帧 · `]` 止点+1帧；Shift = ×10 帧。
   * 与 I/O（边界落到播放头）互补：I/O 适合"先逐帧对准再落点"，Trim 键适合"边看边拧"——
   * 不拖块、不滚检查器、不敲数字。拖拽只适合粗调（40px/s 刻度下 1 帧≈1.3px，鼠标不可能准），
   * 精修必须走键盘——这是 Premiere/Resolve/剪映的共同答案。非法边界自动顺延一帧（最小时长 1 帧）。
   */
  const nudgeEdge = (side: 'start' | 'end', dir: -1 | 1, frames = 1, targetKey?: string | null) => {
    const key = targetKey ?? selected;
    if (!key) { setFlash('先在时间线上选中一个要素，再微调边界'); setTimeout(() => setFlash(null), 2000); return; }
    const el = draftRef.current.find((d) => d.key === key);
    if (!el) return;
    const step = frameMs * frames;
    const end = elEndMs(el);
    /* v3.29：边界取整到整数毫秒、时长量化到 10ms 网格——止点恒等于 start + round(dur*1000) */
    if (side === 'start') {
      const s = Math.round(Math.max(0, Math.min(el.start_ms + dir * step, end - frameMs)));
      update(key, { start_ms: s, dur_s: durToGrid((end - s) / 1000) });
      setSelected(key);
      setFlash(`#${el.seq} 起点 ${dir < 0 ? '−' : '+'}${frames} 帧 → ${fmtTime(s)}`);
    } else {
      const requestedEnd = Math.round(Math.max(el.start_ms + frameMs, end + dir * step));
      const result = applyEndTrim(key, requestedEnd);
      if (!result) return;
      setSelected(key);
      setFlash(`#${el.seq} 止点 ${dir < 0 ? '−' : '+'}${frames} 帧 → ${fmtTime(result.actualEndMs)}${rippleSummary(result, end)}`);
    }
    setTimeout(() => setFlash(null), 2000);
  };

  /** 删除要素（单级可撤销，避免误删重录） */
  const deleteElement = (key: string) => {
    const index = draft.findIndex((d) => d.key === key);
    if (index === -1) return;
    const item = draft[index];
    setSubmitted(false); // v3.45 草稿脏检查（P1-1）：删除复位 submitted
    const plan = rippleDelete(draft, key);
    if (!plan) return;
    const ordered = reindexByStart(shiftMachineIntervalsForMovedElements(draft, plan.elements));
    draftRef.current = ordered;
    setDraft(ordered);
    if (selected === key) setSelected(null);
    setLastDeleted({ item, index, shifted: plan.shifted });
    setTimeout(() => setLastDeleted((cur) => (cur?.item.key === key ? null : cur)), 30000);
  };

  const addPeriodicElement = () => {
    if (loaded?.operationMode === 'machine_only') {
      setFlash('纯设备工位不支持人员周期作业');
      window.setTimeout(() => setFlash(null), 2200);
      return;
    }
    const startMs = draft
      .filter((element) => element.activity_kind !== 'periodic')
      .reduce((latest, element) => Math.max(latest, elEndMs(element)), 0);
    const item: Draft = {
      key: `periodic-${newCycleId()}`,
      seq: draft.length + 1,
      start_ms: startMs,
      dur_s: 1,
      actor_kind: 'person',
      hand: 'B',
      type: '其他',
      desc: '',
      va_class: typeDefaultOf('其他'),
      va_reason: '',
      outlier_flag: 0,
      outlier_reason: '',
      rating: batchRating,
      allowance: batchAllowance,
      activity_kind: 'periodic',
      frequency_qty: 1,
      frequency_unit: 'piece',
      source: 'manual',
    };
    setDraft((current) => [...current, item]);
    setSubmitted(false);
    setCycleMetrics(null);
  };

  const undoDelete = () => {
    if (!lastDeleted) return;
    const { item, shifted } = lastDeleted;
    setSubmitted(false); // v3.45 草稿脏检查（P1-1）：撤销删除同样是草稿变更
    setDraft((prev) => {
      const restored = prev.map((element) => {
        const move = shifted.find((entry) => entry.before.key === element.key);
        return move && element.start_ms === move.afterStartMs
          ? {
            ...element,
            start_ms: move.before.start_ms,
            machine_start_ms: move.before.machine_start_ms,
            machine_end_ms: move.before.machine_end_ms,
          }
          : element;
      });
      return reindexByStart([...restored, item]);
    });
    setSelected(item.key);
    setLastDeleted(null);
    setFlash(`已恢复「${item.desc}」`);
    setTimeout(() => setFlash(null), 2000);
  };

  /** 一键清空（v3.41，用户需求）：清空当前未提交的全部草稿要素重新开始；二次确认防误触 */
  const clearAll = () => {
    if (draft.length === 0) return;
    const okGo = window.confirm(
      `清空当前全部 ${draft.length} 条未提交的动作要素？\n\n`
      + '此操作只影响本地草稿（未提交到服务器），清空后从零重新开始记录；已提交过的版本数据不受影响。',
    );
    if (!okGo) return;
    setDraft([]);
    setSelected(null);
    setLastDeleted(null);
    setSubmitted(false);
    setIssues([]); setWarnings([]); setMsg(null);
    setFlash(`已清空 ${draft.length} 条草稿要素，可重新开始`);
    setTimeout(() => setFlash(null), 2500);
    // 清空后焦点回 body（v3.27 焦点策略：不留焦点在按钮上，L/I/O 立即可用）
    (document.activeElement as HTMLElement | null)?.blur?.();
  };

  const setHandOfSelected = (hand: Draft['hand']) => {
    if (selected) { update(selected, { hand }); setHandMemo(hand); }
  };

  const stepSpeed = (dir: -1 | 1) => {
    const idx = SPEED_STEPS.findIndex((v) => v === speed);
    const next = SPEED_STEPS[Math.min(SPEED_STEPS.length - 1, Math.max(0, (idx === -1 ? SPEED_STEPS.length - 1 : idx) + dir))];
    setSpeed(next);
  };

  /* ---- 快捷键（对齐 OTRS/视频标注惯例；不在界面上展示提示，仅 ? 浮层可查） ---- */
  /** 动作要素下拉打开中：屏蔽全局快捷键（↑↓/Enter/Esc 交给下拉自身消费，避免双重触发） */
  const typeMenuOpenRef = useRef(false);
  /** 类型按钮聚焦中（v3.20 typeahead）：单键快捷键让位给类型检索（Esc 例外，仍可取消选中） */
  const typeBtnFocusRef = useRef(false);
  const keyboardHandlersRef = useRef<WorkbenchKeyboardHandlers>({
    keydown: () => undefined,
    keyup: () => undefined,
  });
  useEffect(() => attachWorkbenchKeyboardHandlers(window, keyboardHandlersRef), []);
  useLayoutEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (typeMenuOpenRef.current) return;
      const target = e.target as HTMLElement | null;
      const inField = Boolean(target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName));
      const focusedMachineKey = focusedMachineTimelineKey(target);
      const timelineEditKey = resolveTimelineEditKey(selected, focusedMachineKey);

      // Ctrl/Cmd+Enter = 完成·下一个：输入框聚焦时同样生效（描述框内回车已单触，这里防重）
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (canWrite) commitAndNext();
        return;
      }
      // Ctrl/Cmd+K = 快捷工具箱（v3.20 命令面板）：输入框聚焦时同样可唤起
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        setToolboxOpen((v) => !v);
        return;
      }
      if (e.key === ' ' && e.shiftKey && focusedMachineKey) {
        e.preventDefault();
        const machineElement = draftRef.current.find((element) => element.key === focusedMachineKey);
        if (machineElement) {
          if (selected !== focusedMachineKey) setSelected(focusedMachineKey);
          togglePlay(machineElement);
        }
        return;
      }
      if (shouldYieldSpaceToTimelineBlock(e.key, target)) return;
      if (typeBtnFocusRef.current && e.key !== 'Escape') return;
      if (inField && e.key !== 'Escape') return;

      const k = e.key;
      if (k === 'f' || k === 'F') { e.preventDefault(); void toggleFullscreen(); return; }
      if (k === 'Escape') { setShowHelp(false); setSelected(null); target?.blur?.(); return; }
      if (k === '?') { e.preventDefault(); setShowHelp((v) => !v); return; }
      if (k === ' ') { e.preventDefault(); togglePlay(); return; }
      if (k === 'ArrowLeft' || k === 'ArrowRight') {
        e.preventDefault();
        const dir = k === 'ArrowLeft' ? -1 : 1;
        // v3.57 收编引擎：默认一帧走 stepFrameBy（帧网格精确，连点不漂移）；
        // Shift = 1 秒粗跳、Alt = 1/4 帧（低于帧网格精度）仍走 seek（旧路径语义不变）
        if (e.shiftKey || e.altKey) {
          const step = e.shiftKey ? 1000 : frameMs / 4;
          seek(Math.max(0, playhead + dir * step));
        } else {
          stepFrameBy(dir);
        }
        return;
      }
      if (k === 'ArrowUp') { e.preventDefault(); jumpBoundary('prev'); return; }
      if (k === 'ArrowDown') { e.preventDefault(); jumpBoundary('next'); return; }
      if (k === 'Home') { e.preventDefault(); seek(0); return; }
      if (k === 'End') { e.preventDefault(); seek(totalMs); return; }
      if (k === '-') { e.preventDefault(); stepSpeed(-1); return; }
      if (k === '+' || k === '=') { e.preventDefault(); stepSpeed(1); return; }
      // J 按住倒放；K 播放/暂停；L 按住正放、松开即停。
      if (k === 'j' || k === 'J') {
        e.preventDefault();
        if (e.shiftKey) {
          seekFrame(engine.currentFrame() - 10);
        } else if (!e.repeat) {
          jShuttleStart();
        }
        return;
      }
      if (k === 'k' || k === 'K') {
        e.preventDefault();
        // 屏蔽系统自动重复，避免长按 K 在播放与暂停之间反复切换。
        if (!e.repeat) toggleContinuousPlay();
        return;
      }
      if (k === 'l' || k === 'L') {
        e.preventDefault();
        // 按住式（用户定稿：无加速档）：首个 keydown（非 repeat）起播，松开（keyup）即停
        if (!e.repeat) shuttleHoldStart();
        return;
      }
      if (!canWrite) return;
      if (k === 's' || k === 'S') { splitAtPlayhead(); return; }
      if (k === 'n' || k === 'N') { addElement(); return; }
      if (k === 'd' || k === 'D') { addSameAsLast(); return; }
      if ((k === 'Delete' || k === 'Backspace') && timelineEditKey) {
        e.preventDefault();
        deleteElement(timelineEditKey);
        return;
      }
      if (k === '1') { setHandOfSelected('L'); return; }
      if (k === '2') { setHandOfSelected('R'); return; }
      if (k === '3') { setHandOfSelected('B'); return; }
      // 设起点 / 设止点（剪辑软件 I/O 惯例）：边界落到播放头，逐帧对准后一键修正
      if (k === 'i' || k === 'I') { setStartAtPlayhead(timelineEditKey); return; }
      if (k === 'o' || k === 'O') { e.preventDefault(); setEndAtPlayhead(timelineEditKey); return; }
      // 边界微调（NLE Trim 惯例，v3.19）：, . [ ] 按帧拧选中要素的起/止点，Shift = ×10 帧。
      // 拖拽只适合粗调（40px/s 下 1 帧≈1.3px，鼠标不可能准）；精修走键盘，边看边拧不掉焦点。
      // Shift 变体（美式键盘 Shift+, = '<' 等）同样识别，frames 由 shiftKey 决定，与具体字符无关。
      const trimKey = k === ',' || k === '<' ? 'start-' : k === '.' || k === '>' ? 'start+' : k === '[' || k === '{' ? 'end-' : k === ']' || k === '}' ? 'end+' : null;
      if (trimKey) {
        e.preventDefault();
        const frames = e.shiftKey ? 10 : 1;
        if (trimKey === 'start-') nudgeEdge('start', -1, frames, timelineEditKey);
        else if (trimKey === 'start+') nudgeEdge('start', 1, frames, timelineEditKey);
        else if (trimKey === 'end-') nudgeEdge('end', -1, frames, timelineEditKey);
        else nudgeEdge('end', 1, frames, timelineEditKey);
        return;
      }
    };
    /* L/J 松开即停：L 帧对齐，J 清倒放定时器。 */
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'l' || e.key === 'L') shuttleHoldEnd();
      else if (e.key === 'j' || e.key === 'J') jShuttleEnd();
    };
    keyboardHandlersRef.current = { keydown: onKeyDown, keyup: onKeyUp };
  });

  /**
   * 拖拽要素边界（磁吸版 v3.15.2）：
   * 候选目标 = 其他要素的起/止边界 + 播放头 + 0 点，12px 内最近者优先吸附（同时间轴对齐，跨手也算——
   * 双手并行时视觉上仍要落在同一刻度上）；命中后再按实测帧长量化，保证帧级精确。
   * 拖拽中：轨道上出竖向参考线（蓝），光标旁出时间提示浮签——松手即得"紧密贴合"的边界。
   *
   * 磁吸阈值从 8px 提高到 12px（更易触发吸附，减少微调操作）；
   * 吸附结果精确等于候选值（不做额外舍入），候选集合包含所有其他要素的 start_ms/end_ms。
   */
  const startDrag = (event: React.PointerEvent, element: Draft, side: 'l' | 'r') => {
    event.stopPropagation();
    event.preventDefault();
    draggingRef.current = true; // v3.49 自动跟随抑制：拖拽中不滚动（见 followRightEdge）
    const originDraftEndMs = draftRef.current.reduce((latest, item) =>
      item.activity_kind === 'periodic' ? latest : Math.max(latest, elEndMs(item)), 0);
    const startX = event.clientX;
    const originStart = element.start_ms;
    /* v3.29：止点按 elEndMs（后端 V2 同公式）取——拖拽中时长量化后止点不漂移 */
    const originEnd = elEndMs(element);
    const msPerPx = 1000 / PX_PER_SEC;
    const SNAP_PX = 12; // 磁吸阈值（像素）：从 8px 提高到 12px，更易触发吸附
    const snapTol = SNAP_PX * msPerPx;

    // 收集所有磁吸候选锚点（其他要素的起止边界 + 播放头 + 零点）
    const candidates: number[] = [];
    for (const d of draft) {
      if (d.key === element.key) continue;
      candidates.push(d.start_ms, elEndMs(d));
    }
    candidates.push(playhead, 0);
    console.debug('[snap] candidates=', candidates.map(c => `${c}ms`).join(', '), `tol=${snapTol.toFixed(1)}ms`);

    const onMove = (ev: PointerEvent) => {
      const rawDelta = (ev.clientX - startX) * msPerPx;
      const rawTarget = side === 'l'
        ? Math.max(0, Math.min(originStart + rawDelta, originEnd - frameMs))
        : Math.max(originStart + frameMs, originEnd + rawDelta);
      // 磁吸：阈值内取最近候选（精确等于候选值，不做帧量化——候选本身就是边界）
      let snap: number | null = null;
      let bestDist = Infinity;
      for (const c of candidates) {
        const dist = Math.abs(c - rawTarget);
        if (dist <= snapTol && dist < bestDist) { snap = c; bestDist = dist; }
      }
      /* v3.29：落点一律取整到整数毫秒（与 start_ms 的 INT 列一致）——旧实现磁吸命中
         分数播放头（帧量化 33.33ms 步进）时 start_ms 为分数，与 10ms 网格时长叠加产生幻影重叠 */
      const edgeMs = snap != null ? Math.round(snap) : Math.round(Math.round(rawTarget / frameMs) * frameMs);
      // 磁吸调试日志：吸附结果精确等于候选值，不做额外舍入
      if (snap !== null) {
        console.debug(`[snap] HIT → edge=${edgeMs}ms (dist=${bestDist.toFixed(1)}ms, candidate exact)`);
      }
      let nextStart = originStart;
      let nextEnd = originEnd;
      if (side === 'l') {
        nextStart = Math.round(Math.max(0, Math.min(edgeMs, originEnd - frameMs)));
        nextEnd = originEnd;
      } else {
        nextEnd = Math.round(Math.max(originStart + frameMs, edgeMs));
      }
      /* v3.29：时长按 10ms 网格量化——止点恒等于 nextStart + round(dur*1000) */
      let dur = durToGrid((nextEnd - nextStart) / 1000);
      let rippleText = '';
      if (side === 'r') {
        const previousEndMs = elEndMs(draftRef.current.find((item) => item.key === element.key) ?? element);
        const result = applyEndTrim(element.key, nextEnd);
        if (!result) return;
        nextEnd = result.actualEndMs;
        dur = durToGrid((nextEnd - nextStart) / 1000);
        rippleText = rippleSummary(result, previousEndMs);
      } else {
        update(element.key, { start_ms: nextStart, dur_s: dur });
      }
      setDragInfo({
        snapMs: snap,
        x: ev.clientX,
        y: ev.clientY,
        text: side === 'l'
          ? `起点 ${nextStart}ms · 时长 ${dur}s`
          : `止点 ${nextEnd}ms · 时长 ${dur}s${rippleText}`,
      });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setDragInfo(null);
      /* v3.49：只有拖动止点并确实扩展了时间线右缘时才跟随；起点拖拽保持用户当前视口。 */
      draggingRef.current = false;
      if (side === 'r') requestAnimationFrame(() => {
        const currentDraftEndMs = draftRef.current.reduce((latest, item) =>
          item.activity_kind === 'periodic' ? latest : Math.max(latest, elEndMs(item)), 0);
        if (currentDraftEndMs - originDraftEndMs >= 10) followRightEdge();
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  /**
   * 时间线空白定位（v3.22 双击语义）：双击空白道 = 定位播放头；
   * 单击空白道**不再移动播放头**（用户反馈：误触即偏移，找回来要重新逐帧对准）。
   * I/O 精修回路不受影响：定位（dblclick）→ 选中丢失时点块选中（单击）→ I/O 落边界。
   */
  const onLaneClick = (_hand: 'L' | 'R' | 'B', _event: React.MouseEvent) => {
    /* v3.22：单击空白道 = 无操作（保留 hook 以便未来加 hover 态）；定位一律双击 */
  };

  const onLaneDoubleClick = (hand: 'L' | 'R' | 'B', event: React.MouseEvent) => {
    const lane = lanesRef.current[hand];
    if (!lane) return;
    const rect = lane.getBoundingClientRect();
    const px = event.clientX - rect.left;
    seek(Math.max(0, Math.round(px / PX_PER_SEC * 1000)));
  };

  const buildPayload = (): SubmitPayload => {
    const serializeDrafts = (items: Draft[]) => [...items]
      .sort((a, b) => a.start_ms - b.start_ms)
      .map((d, index) => {
      const def = typeDefaultOf(d.type);
      let desc = d.desc.trim();
      if (d.va_class !== def && !desc.includes('[VA改判') && d.va_reason.trim()) {
        desc = `${desc} [VA改判|原:${def}|新:${d.va_class}|理由:${d.va_reason.trim()}|人:IE|${today()}]`;
      }
      // 无理由的改判不追加标记 → 后端 V1 校验拦截（va_class 与类型默认不一致须带改判标记），强制补理由
      return {
        seq: index + 1,
        start_ms: Math.round(d.start_ms),
        /* v3.29：传输前量化到 10ms 网格——线上前端任何入口（含手输）都不会把
           非网格时长送上接口，校验/落库/自动链三方口径恒等 */
        dur_s: durToGrid(d.dur_s),
        actor_kind: d.actor_kind ?? 'person',
        hand: d.actor_kind === 'machine' ? 'B' : d.hand,
        type: d.type,
        desc,
        va_class: d.va_class,
        outlier_flag: d.outlier_flag,
        outlier_reason: d.outlier_reason,
        ...(d.actor_kind === 'machine' ? {} : { rating: d.rating, allowance: d.allowance }),
        /* v3.47 双线隔离：来源必须显式回传。AI 自动分解写入的要素保持 'ai_assisted'，
           其余一律 'manual'。不传会被 elements.service 兜底成 manual，造成 AI 成果静默降级。 */
        source: d.source === 'ai_assisted' ? ('ai_assisted' as const) : ('manual' as const),
        cycle_id: d.cycle_id,
        cycle_action_key: d.cycle_action_key,
        template_element_id: d.template_element_id,
        activity_kind: d.activity_kind ?? 'cycle',
        frequency_qty: Number(d.frequency_qty ?? 1),
        frequency_unit: d.frequency_unit ?? 'piece',
        ...(d.actor_kind === 'machine' ? {} : {
          machine_enabled: d.machine_enabled === true,
          machine_desc: d.machine_enabled ? d.machine_desc?.trim() ?? '' : null,
          machine_start_ms: d.machine_enabled ? d.machine_start_ms ?? null : null,
          machine_end_ms: d.machine_enabled ? d.machine_end_ms ?? null : null,
          wait_mode: timeBucketOf(d.type) === 'wait' ? d.wait_mode ?? 'free_to_leave' : null,
        }),
      };
    });
    const serializeCycles = (items: CycleDraft[]) => items.map((cycle) => ({
      cycle_id: cycle.cycle_id,
      cycle_no: cycle.cycle_no,
      good_qty: cycle.good_qty,
      start_ms: Math.round(cycle.start_ms),
      end_ms: Math.round(cycle.end_ms),
      status: cycle.status,
      include_in_stats: cycle.include_in_stats,
      reason: cycle.reason,
      ...(cycle.cycle_template_id ? { cycle_template_id: cycle.cycle_template_id } : {}),
      ...(cycle.template_name?.trim()
        ? { template_name: cycle.template_name.trim(), template_kind: cycle.template_kind ?? 'normal' as const }
        : {}),
    }));
    const segments = (loaded?.segments ?? []).map((segment) => {
      const current = segment.segment_id === activeSegmentId;
      const cached = current ? null : segmentWorkspaceRef.current.get(segment.segment_id);
      const serverElements = segment.elements.map((element) => ({
        seq: element.seq,
        start_ms: element.start_ms,
        dur_s: element.dur_s,
        hand: element.hand,
        type: element.type,
        desc: element.desc,
        va_class: element.va_class,
        outlier_flag: element.outlier_flag,
        outlier_reason: element.outlier_reason ?? '',
        rating: Number(element.rating ?? 1),
        allowance: Number(element.allowance ?? 0.15),
        source: element.source ?? 'manual' as const,
        cycle_id: element.cycle_id ?? undefined,
        cycle_action_key: element.cycle_action_key ?? undefined,
        template_element_id: element.template_element_id ?? undefined,
        activity_kind: element.activity_kind ?? 'cycle' as const,
        frequency_qty: Number(element.frequency_qty ?? 1),
        frequency_unit: element.frequency_unit ?? 'piece' as const,
      }));
      return {
        segment_id: segment.segment_id,
        segment_no: segment.segment_no,
        segment_name: segment.segment_name,
        segment_kind: segment.segment_kind,
        video_id: (current ? serverName : cached?.serverName) ?? segment.video_id,
        is_required: segment.is_required === true || Number(segment.is_required) === 1,
        include_in_ct: segment.include_in_ct === true || Number(segment.include_in_ct) === 1,
        cycles: current
          ? serializeCycles(cycleObservations)
          : cached
            ? serializeCycles(cached.cycleObservations)
            : serializeCycles(segment.cycles.map(cycleDraftFromObservation)),
        elements: current
          ? serializeDrafts(draft)
          : cached
            ? serializeDrafts(cached.draft)
            : serverElements,
      };
    });
    return {
      bol_version: loaded?.station.version,
      cycle_count: localCycleMetrics?.sample_count ?? cycles,
      cv: localCycleMetrics?.cv ?? cv,
      sample_override_reason: sampleOverrideReason,
      cycles: [],
      elements: [],
      segments,
    };
  };

  const exportDraftCsv = () => {
    try {
      const stationCode = loaded?.station.station_code || '未设置工位编码';
      const csv = buildWorkbenchDraftCsv({
        stationCode,
        version: loaded?.station.version,
        elements: draft,
        cycles: cycleObservations,
        standardTime: (element) => {
          const observedStd = stdTime(element.dur_s, element.rating, element.allowance);
          if (element.activity_kind === 'periodic') {
            const samples = cycleObservations.filter((cycle) => cycle.include_in_stats
              && cycle.good_qty > 0
              && (cycle.status === 'normal' || cycle.status === 'variant'));
            const averageQty = samples.length
              ? samples.reduce((sum, cycle) => sum + cycle.good_qty, 0) / samples.length
              : 0;
            const divisor = element.frequency_unit === 'cycle'
              ? Number(element.frequency_qty ?? 1) * averageQty
              : Number(element.frequency_qty ?? 1);
            return divisor > 0 ? Math.round((observedStd / divisor) * 100) / 100 : 0;
          }
          const cycle = cycleObservations.find((item) => item.cycle_id === element.cycle_id);
          return cycle?.good_qty
            ? Math.round((observedStd / cycle.good_qty) * 100) / 100
            : observedStd;
        },
      });
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `elements-${stationCode.replace(/[\\/:*?"<>|]/g, '_')}-draft.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFlash(`已导出当前草稿（${draft.length} 条，包含未提交修改）`);
      window.setTimeout(() => setFlash(null), 2500);
    } catch (err) {
      setError(`CSV 导出失败：${(err as Error).message}`);
    }
  };

  const exportDraftBackup = () => {
    if (!loaded || !taskId || !activeSegment) {
      setError('当前缺少任务或作业段信息，无法导出草稿备份。');
      return;
    }
    try {
      const context = draftContext(stationId, taskId, activeSegment.segment_id);
      const payload: StoredDraft = {
        v: 1,
        stationVersion: loaded.station.version,
        savedAt: new Date().toISOString(),
        elements: draft,
        cycles,
        cv,
        cycle_observations: cycleObservations,
        sample_override_reason: sampleOverrideReason,
      };
      const backup = createWorkbenchDraftBackup(context, activeSegment.segment_name, payload, previousDrafts);
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const safeName = [taskId, loaded.station.station_code, activeSegment.segment_name]
        .filter(Boolean)
        .join('-')
        .replace(/[\\/:*?"<>|]/g, '_');
      a.href = url;
      a.download = `workbench-draft-${safeName}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFlash(`已导出 JSON 草稿备份（${draft.length} 条，含循环与样本参数）`);
      window.setTimeout(() => setFlash(null), 2500);
    } catch (err) {
      setError(`JSON 备份导出失败：${(err as Error).message}`);
    }
  };

  const importDraftBackup = async (file?: File) => {
    if (!file) return;
    if (!loaded || !taskId || !activeSegment || !canWrite) {
      if (draftBackupFileRef.current) draftBackupFileRef.current.value = '';
      return;
    }
    try {
      const parsed = parseWorkbenchDraftBackup<Draft, CycleDraft>(await file.text());
      if (!parsed.ok) {
        const messages = {
          'too-large': '备份文件超过 10 MB，无法导入。',
          'invalid-json': '备份文件不是有效的 JSON。',
          'invalid-format': '文件不是本工作台生成的 JSON 草稿备份。',
          'invalid-data': '备份数据不完整或格式不受支持。',
        } as const;
        throw new Error(messages[parsed.reason]);
      }
      const backup = parsed.backup;
      const compatibility = checkWorkbenchDraftBackupCompatibility(
        backup, draftContext(stationId, taskId, activeSegment.segment_id), loaded.station.version,
      );
      if (!compatibility.ok) {
        throw new Error(compatibility.reason === 'context-mismatch'
          ? '备份所属任务、工位或作业段与当前页面不一致。'
          : `备份属于工位版本 v${backup.draft.stationVersion}，当前为 v${loaded.station.version}；为避免覆盖新版本，未恢复。`);
      }
      const context = draftContext(stationId, taskId, activeSegment.segment_id);
      const existing = readWorkbenchDraft(localStorage, context, loaded.station.version);
      if ((hasUnsavedLocalDraft || existing) && !window.confirm('导入将替换当前作业段的未提交草稿。是否继续？')) return;

      for (const previous of backup.previousVersions) {
        if (previous.stationVersion === loaded.station.version) continue;
        const currentPrevious = readWorkbenchDraft(localStorage, context, previous.stationVersion);
        if (!currentPrevious) {
          const result = writeWorkbenchDraft(localStorage, context, previous);
          if (result !== 'saved') {
            throw new Error(result === 'too-large'
              ? `旧版本 v${previous.stationVersion} 草稿过大，未能恢复全部备份。`
              : `旧版本 v${previous.stationVersion} 草稿无法保存到本机。`);
          }
        }
      }
      const saved = writeWorkbenchDraft(localStorage, context, backup.draft);
      if (saved !== 'saved') {
        throw new Error(saved === 'too-large'
          ? '草稿超过本机保存上限；备份文件仍完整，请保留该文件。'
          : '浏览器本地存储不可用；备份文件仍完整，请保留该文件。');
      }
      setDraft(backup.draft.elements);
      setCycles(backup.draft.cycles);
      setCv(backup.draft.cv);
      setCycleObservations(backup.draft.cycle_observations ?? loaded.cycles);
      setSampleOverrideReason(backup.draft.sample_override_reason ?? '');
      if (currentDraftKey) setSampleParamsDraftKey(currentDraftKey);
      setPreviousDrafts(listPreviousStoredDrafts(
        stationId, loaded.station.version, taskId, activeSegment.segment_id,
      ));
      setDraftSaveState('saved');
      setDraftSavedAt(backup.draft.savedAt);
      setError(null);
      setMsg(`已从 JSON 备份恢复 ${backup.draft.elements.length} 条动作及循环样本；尚未提交到服务器。`);
    } catch (err) {
      setError(`草稿恢复失败：${(err as Error).message}`);
    } finally {
      if (draftBackupFileRef.current) draftBackupFileRef.current.value = '';
    }
  };

  const runValidate = async () => {
    setBusy(true); setError(null); setIssues([]); setWarnings([]); setMsg(null); setSubmitted(false);
    try {
      const res = await api.validateElements(stationId, buildPayload(), taskId);
      setIssues(res.errors);
      setWarnings(res.warnings);
      setCycleMetrics(res.cycle_metrics ?? null);
      setMsg(res.errors.length === 0 ? `校验通过（${res.warnings.length} 条提示）` : `校验发现 ${res.errors.length} 个问题`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!loaded) return;
    const hasPeriodicJob = draft.some((element) => element.activity_kind === 'periodic'
      && element.desc.trim().length > 0
      && Number.isFinite(Number(element.dur_s)) && Number(element.dur_s) > 0
      && Number.isFinite(Number(element.frequency_qty ?? 1)) && Number(element.frequency_qty ?? 1) > 0);
    if (!hasPeriodicJob) {
      setFlash('尚未填写有效的周期作业信息；若当前工位没有周期作业，可忽略此提示，本次提交会继续。');
      window.setTimeout(() => setFlash(null), 4500);
    }
    setBusy(true); setError(null); setIssues([]); setWarnings([]); setMsg(null); setSubmitted(false);
    try {
      const res = await api.submitElements(stationId, buildPayload(), taskId);
      setCycleMetrics(res.cycle_metrics ?? null);
      setMsg(`提交成功：${res.element_count} 个要素，CT=${res.ct}s（v${res.version}）`);
      setWarnings(res.warnings ?? []);
      setSubmitted(true);
      for (const segment of loaded?.segments ?? []) {
        clearStoredDraft(stationId, taskId, loaded.station.version, segment.segment_id);
      }
      clearStoredDraft(stationId, taskId, loaded.station.version);
      if (taskId) {
        try { localStorage.removeItem(segmentManifestKey(stationId, taskId)); } catch { /* ignore */ }
      }
      segmentWorkspaceRef.current.clear();
      setSampleParamsDraftKey(null);
      setDraftSaveState('clean');
      setDraftSavedAt(null);
      clearPendingRetestVersion(stationId, taskId);
      await load({ discardLocal: true, version: res.version });
    } catch (err) {
      if (err instanceof ApiError && err.status === 400 && (err.errors?.length ?? 0) > 0) {
        setIssues(err.errors!);
        setWarnings(err.warnings ?? []);
        setError(err.message);
      } else if (err instanceof ApiError && err.status === 409 && /AI 自动分解要素/.test(err.message)) {
        // AI 版本守卫：给出可操作路径，并说明本地草稿不会丢
        setError(`${err.message}　→ 点上方提示条「复测并继续」，你的本地草稿会自动带到新版本。`);
      } else {
        setError((err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  };

  /**
   * 复测开新版本时重建作业段 ID：作业段记录按版本独立，旧 ID 已绑定被封存版本，
   * 直接沿用会让服务端判为「已属于其他任务、工位或版本」。各段的本地草稿随新 ID 搬到新版本。
   */
  const carrySegmentsToNewVersion = (version: number): Map<string, string> => {
    const stored = readStoredSegments(stationId, taskId);
    const source: StoredSegmentMetadata[] = stored.length
      ? stored
      : (loaded?.segments ?? []).map((segment) => ({
        segment_id: segment.segment_id,
        segment_no: segment.segment_no,
        segment_name: segment.segment_name,
        segment_kind: segment.segment_kind,
        video_id: segment.video_id,
        is_required: segment.is_required,
        include_in_ct: segment.include_in_ct,
      }));
    const ids = new Map<string, string>();
    const next = source.map((segment) => {
      const segmentId = newCycleId();
      ids.set(segment.segment_id, segmentId);
      return { ...segment, segment_id: segmentId };
    });
    writeStoredSegments(stationId, taskId, next);
    for (const segment of source) {
      const draft = readStoredDraft(stationId, taskId, segment.segment_id, loaded!.station.version);
      const segmentId = ids.get(segment.segment_id);
      if (!draft || !segmentId) continue;
      writeStoredDraft(stationId, taskId, version, draft.elements, draft.cycles, draft.cv,
        draft.cycle_observations ?? [], draft.sample_override_reason ?? '', segmentId);
    }
    return ids;
  };

  const startRetest = async () => {
    if (!loaded) return;
    // v3.19：空版本护栏的客户端预检（服务端同样校验，双保险）——当前版本无要素时复测无意义，
    // 且旧实现缺此护栏，"开始复测"被误点/测试点击会无限堆积空壳版本（L01-ST01 曾积到 v45）
    if (committedElements.length === 0) {
      setError(`当前版本 v${loaded?.station.version} 还没有任何要素，无需复测——直接在本版本继续分解即可`);
      return;
    }
    if (!window.confirm(`开始复测会把当前版本 v${loaded?.station.version}（${committedElements.length} 条要素）封存为只读，并新建下一版本空白分解。继续？`)) return;
    setBusy(true); setError(null);
    try {
      const res = await api.startRetest(stationId, taskId);
      writePendingRetestVersion(stationId, taskId, res.version);
      const segmentIds = carrySegmentsToNewVersion(res.version);
      /* 未提交的本地草稿跟到新版本：复测封存的是服务端版本，不应连带丢掉用户正在做的人工分解 */
      const carried = readStoredDraft(stationId, taskId, activeSegmentId ?? undefined, loaded.station.version);
      const carriedSegmentId = activeSegmentId ? segmentIds.get(activeSegmentId) : undefined;
      if (carried && carried.elements.length > 0 && carriedSegmentId) {
        writeStoredDraft(
          stationId, taskId, res.version, carried.elements, carried.cycles, carried.cv,
          carried.cycle_observations ?? cycleObservations, carried.sample_override_reason ?? sampleOverrideReason,
          carriedSegmentId,
        );
      }
      const carriedNote = carried && carried.elements.length > 0 ? '（本地草稿已带到新版本）' : '';
      setMsg(res.version === loaded.station.version
        ? `当前版本 v${res.version} 仍是未提交的复测修订，作业段已按本机草稿重新整理${carriedNote}——点「提交分解」才会写入服务端`
        : `已封存 v${loaded.station.version}，当前版本 v${res.version}${carriedNote}`);
      await load({ version: res.version });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const cancelRetest = async () => {
    if (!window.confirm('作废复测会删除当前版本草稿并回退到上一版本。继续？')) return;
    setBusy(true); setError(null);
    try {
      const res = await api.cancelRetest(stationId, taskId);
      clearPendingRetestVersion(stationId, taskId);
      setMsg(`已作废复测，当前版本回退为 v${res.version}`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /**
   * v3.45 手工分解线「AI自动识别浪费」（P0-4/P0-5，设计 D1/D6）：
   * submitted 态 → POST generate-manual（source=manual，与 AI 线端点/幂等/single-flight 完全隔离）。
   * 200：toast「识别完成：N 个浪费点 / M 条建议」+「前往浪费识别 →」链接；
   * 409：进行中提示 + 同链接；400：后端文案透传（无 manual 要素等）；其余：错误消息。
   * 焦点策略（v3.27 提交类动作）：finally blur 回 body，快捷键立即可用。
   */
  const runWasteAnalysis = async () => {
    setWasteBusy(true); setError(null); setMsg(null);
    try {
      const res = await api.aiWaste.generateManual(stationId);
      setMsg(`识别完成：${res.finding_count ?? res.findings?.length ?? 0} 个浪费点 / ${res.issue_count ?? res.issues?.length ?? 0} 条建议`);
      setWasteLink(`#/ai-waste/${encodeURIComponent(stationId)}${manualWasteQuery}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError('已有识别任务进行中：请稍候到「浪费识别」页签查看');
        setWasteLink(`#/ai-waste/${encodeURIComponent(stationId)}${manualWasteQuery}`);
      } else if (err instanceof ApiError && err.status === 400) {
        setError(err.message);
      } else {
        setError((err as Error).message);
      }
    } finally {
      setWasteBusy(false);
      // 提交类动作焦点策略（v3.27）：焦点回 body，L/J/K/I/O 立即可用
      (document.activeElement as HTMLElement | null)?.blur?.();
    }
  };

  const pickVideo = (file: File | null | undefined) => {
    if (!file) return;
    if (activeSegmentId) updateSegmentMetadata(activeSegmentId, { video_id: null });
    // v3.28：留文件引用与 object URL——浏览器不能直播的格式（AVI/MKV/FLV/HEVC…）
    // 由 video onError 触发后端 ffmpeg 转码回退（每文件只试一次，防循环）
    pendingFileRef.current = file;
    serverTriedRef.current = false;
    netRetriedRef.current = false;
    setVideoConverting(null);
    // 新文件：清服务端派生轮询键、代理态、关键帧清单与上传进度（本地 object URL 无派生可言）
    setServerName(null);
    setProxyActive(false);
    setUploadPct(0);
    serverFpsRef.current = null;
    keyframesRef.current = [];
    setKeyframesSec([]);
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    const url = URL.createObjectURL(file);
    objectUrlRef.current = url;
    setVideoUrl(url);
    setVideoName(file.name);
    setPlayhead(0);
    setPlaying(false);
  };

  /**
   * v3.28 格式兼容回退：浏览器无法直播（MediaError 3=SRC_NOT_SUPPORTED / 4=DECODE_ERROR）→
   * 先尝试无损重封装；否则服务器保存源片并后台生成无音轨 HLS 流。
   * 播放地址带 ?token=（video 标签发不了 Authorization 头，后端 file 端点回退查询参数鉴权）。
   * 失败走 error 横幅（v3.28 起三态有底色），明确告知原因与替代方案，不黑屏静默。
   */
  const convertOnServer = async (file: File) => {
    const segmentIdAtStart = activeSegmentIdRef.current;
    const sourceObjectUrl = objectUrlRef.current;
    setVideoConverting(file.name);
    setUploadPct(0);
    setStreamMeta(null);
    setMp4Meta(null);
    setTranscodeEstimate(null);
    setError(null);
    try {
      // SPEC-VID-P0 §7.1：≤8MB 单文件直传、>8MB 自动分片（规避 IIS 28.6MB 413 拦截）
      const res = await uploadVideo(file, { onProgress: setUploadPct });
      if (sourceObjectUrl) {
        URL.revokeObjectURL(sourceObjectUrl);
        if (objectUrlRef.current === sourceObjectUrl) objectUrlRef.current = null;
      }
      if (pendingFileRef.current === file) pendingFileRef.current = null;
      netRetriedRef.current = false; // 新服务端 URL：鉴权自动重试额度重置
      // v3.63：先申领长时效媒体令牌。access token 从登录时刻起算 15min，若转码/上传耗时较长，
      // 直接用它拼 src 会让视频几分钟后就到期重载——这正是"放着不动视频自己刷新"的根因。
      await ensureMediaToken(res.name);
      const label = res.streaming
        ? `${file.name}（后台生成边播流）`
        : res.remuxed
          ? `${file.name}（快速封装）`
          : res.transcoded
            ? `${file.name} → MP4（已转换）`
            : `${file.name}（格式可直接播放）`;
      const sourceUrl = res.streaming ? videoDerivatives.streamUrl(res.name) : videoFileUrl(res.name);
      if (segmentIdAtStart) {
        updateSegmentMetadata(segmentIdAtStart, { video_id: res.name });
        writeStoredVideo(stationId, res.name, label, segmentIdAtStart);
      } else {
        writeStoredVideo(stationId, res.name, label);
      }
      if (activeSegmentIdRef.current === segmentIdAtStart) {
        setVideoUrl(sourceUrl);
        setServerName(res.name);
        setVideoName(label);
      } else if (segmentIdAtStart) {
        const previous = segmentWorkspaceRef.current.get(segmentIdAtStart) ?? {
          draft: [], cycles: 3, cv: 0.1, cycleObservations: [], sampleOverrideReason: '',
          videoUrl: null, videoName: null, serverName: null, objectUrl: null,
        };
        segmentWorkspaceRef.current.set(segmentIdAtStart, {
          ...previous, videoUrl: sourceUrl, videoName: label, serverName: res.name, objectUrl: null,
        });
      }
      setVideoConverting(null);
      setMsg(res.streaming
        ? '上传已完成，后台正在生成可边转边播的视频流'
        : res.remuxed
          ? '视频已快速封装为 MP4（未重编码，未保留音轨）'
          : `视频已就绪：${res.transcoded ? '服务器已转换为 MP4（H.264）' : '该格式浏览器可直接播放'}`);
    } catch (err) {
      setVideoConverting(null);
      setError(`视频转换失败：${(err as Error).message}`);
    }
  };

  const estimateFullTranscode = async () => {
    if (!serverName) return;
    setEstimateBusy(true);
    setError(null);
    try {
      setTranscodeEstimate(await videoDerivatives.estimateTranscode(serverName));
    } catch (err) {
      setError(`耗时估算失败：${(err as Error).message}`);
    } finally {
      setEstimateBusy(false);
    }
  };

  const startFullTranscode = async () => {
    if (!serverName || !transcodeEstimate) return;
    const min = transcodeEstimate.estimate_seconds_min;
    const max = transcodeEstimate.estimate_seconds_max;
    const timeLabel = max >= 60
      ? `${Math.max(1, Math.round(min / 60))}–${Math.max(1, Math.round(max / 60))} 分钟`
      : `${min}–${max} 秒`;
    if (!window.confirm(`服务器实测估算完整转码约需 ${timeLabel}。确认开始后台转码？`)) return;
    setFullTranscodeBusy(true);
    setError(null);
    try {
      const rows = await videoDerivatives.transcode(serverName);
      setMp4Meta(rows.find((row) => row.kind === 'mp4') ?? null);
      setMsg('完整 MP4 转码已加入后台队列，可继续等待进度或稍后回来');
    } catch (err) {
      setError(`无法开始完整转码：${(err as Error).message}`);
    } finally {
      setFullTranscodeBusy(false);
    }
  };

  /**
   * v3.28/v3.63：令牌轮换后的 src 换新——但只在**当前 URL 内令牌确实将过期**时才换。
   * 此前的实现每一次 access token 刷新都无条件换 src：派生轮询/其它页 API 触发的 401 刷新
   * 也会让正在看的视频整段重载（表现为"没操作，视频却自己刷新了"）。
   * 媒体令牌（4h）有效期内一律不动 src；只有临近/已过期才重建。
   * 本地 object URL 不含 /videos/file/ 或 /derivative/proxy，自动跳过。
   */
  useEffect(() => {
    const onRefresh = () => {
      if (!videoUrl || (!videoUrl.includes('/videos/file/') && !videoUrl.includes('/derivative/proxy')
        && !videoUrl.includes('/stream/index.m3u8') && !videoUrl.includes('/derivative/mp4'))) return;
      const left = videoUrlTokenLeft(videoUrl);
      if (left != null && left > 60) return; // 本次刷新与该视频无关
      if (videoUrl.includes('/videos/file/')) {
        const name = videoUrl.split('/videos/file/')[1]?.split('?')[0];
        if (name) applyVideoSrc(videoFileUrl(name));
        return;
      }
      const m = /\/videos\/([0-9a-f-]{36}\.mp4)\/derivative\/proxy/.exec(videoUrl);
      if (m) applyVideoSrc(videoDerivatives.fileUrl(m[1], 'proxy'));
      const stream = /\/videos\/([0-9a-f-]{36}\.mp4)\/stream\/index\.m3u8/.exec(videoUrl);
      if (stream) applyVideoSrc(videoDerivatives.streamUrl(stream[1]));
      const converted = /\/videos\/([0-9a-f-]{36}\.mp4)\/derivative\/mp4/.exec(videoUrl);
      if (converted) applyVideoSrc(videoDerivatives.fileUrl(converted[1], 'mp4'));
    };
    window.addEventListener(AUTH_REFRESHED_EVENT, onRefresh);
    return () => window.removeEventListener(AUTH_REFRESHED_EVENT, onRefresh);
  }, [videoUrl, applyVideoSrc]);

  /**
   * v3.63：闲置/回来时代币只做"将过期才轮换"。优先续媒体令牌（4h，会话内基本不触发；
   * 触发时换一次 src 属必要，且恢复播放头）；媒体令牌未申领（回退 access token）时
   * 才按 access token 剩余寿命 <120s 静默刷新并换源。
   * 目标：放着不动几分钟，视频不再自己刷新；切回窗口也不重载。
   */
  useEffect(() => {
    const src = videoUrl;
    if (!src || (!src.includes('/videos/file/') && !src.includes('/derivative/proxy')
      && !src.includes('/stream/index.m3u8') && !src.includes('/derivative/mp4'))) return;
    const isProxy = src.includes('/derivative/proxy');
    const isStream = src.includes('/stream/index.m3u8');
    const isFullMp4 = src.includes('/derivative/mp4');
    const nameOf = serverName
      ?? (isProxy
        ? /\/videos\/([0-9a-f-]{36}\.mp4)\/derivative\/proxy/.exec(src)?.[1] ?? null
        : isStream
          ? /\/videos\/([0-9a-f-]{36}\.mp4)\/stream\/index\.m3u8/.exec(src)?.[1] ?? null
          : isFullMp4
            ? /\/videos\/([0-9a-f-]{36}\.mp4)\/derivative\/mp4/.exec(src)?.[1] ?? null
            : src.split('/videos/file/')[1]?.split('?')[0] ?? null);
    const rotate = () => {
      if (!nameOf) return;
      applyVideoSrc(isProxy
        ? videoDerivatives.fileUrl(nameOf, 'proxy')
        : isStream
          ? videoDerivatives.streamUrl(nameOf)
          : isFullMp4
            ? videoDerivatives.fileUrl(nameOf, 'mp4')
            : videoFileUrl(nameOf));
    };
    const maybeRefresh = async () => {
      if (document.visibilityState !== 'visible') return;
      if (nameOf) {
        const mediaLeft = mediaTokenLeftSec(nameOf);
        if (mediaLeft != null) {
          if (mediaLeft > 300) return;
          if (await ensureMediaToken(nameOf, 300)) rotate();
          return;
        }
      }
      const left = videoUrlTokenLeft(src);
      if (left != null && left < 120) {
        if (await refreshTokens()) rotate();
      }
    };
    document.addEventListener('visibilitychange', maybeRefresh);
    window.addEventListener('focus', maybeRefresh);
    const timer = window.setInterval(() => { void maybeRefresh(); }, 60_000);
    return () => {
      document.removeEventListener('visibilitychange', maybeRefresh);
      window.removeEventListener('focus', maybeRefresh);
      window.clearInterval(timer);
    };
  }, [videoUrl, serverName, applyVideoSrc]);

  /**
   * SPEC-VID-P0 §4/§5/§6：服务端派生懒生成 + 5s 轮询（复用 ai-task 轮询范式，进度不上 SSE）。
   * 载入服务端视频时自动触发一次 derive（幂等：ready 不重转；error 且 retry<2 由 worker 重入），
   * 之后轮询 derivatives：
   *  - index ready 且带 fps → 服务端 canonical fps 供数（决策 6；rVFC 采样让位）；
   *  - proxy ready → src 切代理 URL（all-intra，J/L 逐帧精确、无跨 GOP 抖动），保留播放头与播放态；
   *  - proxy error 且 retry≥2（终态）或 30min 兜底 → 停轮询，保持原始视频（§6 已定义降级行为）。
   * 无 station:read 权限等失败场景静默降级：派生是帧级精度的增强项，不阻断分解主流程。
   */
  useEffect(() => {
    if (!serverName) { setProxyActive(false); return; }
    let alive = true;
    let timer: number | null = null;
    let polls = 0;
    const POLL_MS = 5000;
    const POLL_MAX = 360; // 30min 兜底（worker retry<2 自动重入；终态 error 会提前停）
    const stop = () => { if (timer != null) { window.clearInterval(timer); timer = null; } };
    const findKind = (list: DerivativeMeta[], kind: string) => list.find((d) => d.kind === kind) ?? null;
    /** 切代理 src：保留当前播放头与播放态（与令牌轮换换 URL 同款恢复逻辑） */
    const switchToProxy = (url: string) => { setProxyActive(true); applyVideoSrc(url); };
    const poll = async () => {
      try {
        const list = await videoDerivatives.list(serverName);
        if (!alive) return;
        const stream = findKind(list, 'stream');
        const mp4 = findKind(list, 'mp4');
        setStreamMeta(stream);
        setMp4Meta(mp4);
        const idx = findKind(list, 'index');
        if (idx?.status === 'ready' && idx.fps && idx.fps > 0) {
          fpsSampled.current = true; // 服务端 canonical fps 优先，rVFC 不再覆盖
          serverFpsRef.current = idx.fps;
          setFps(idx.fps);
          // P0.5 关键帧清单：index ready 后单次拉 meta 载荷（keyframes 随 index.json 下发），
          // 只在尚未拿到时拉（避免每 5s 重复拉大数组）；载荷缺失/失败保持空 = 原 1/fps 网格
          if (!keyframesRef.current.length) {
            try {
              const m = await videoDerivatives.meta(serverName, 'index');
              if (!alive) return;
              const kf = (m.payload as { keyframes?: unknown } | undefined)?.keyframes;
              if (Array.isArray(kf) && kf.length > 0) {
                const sec = kf.map((v) => Number(v) / 1000).filter((n) => Number.isFinite(n) && n >= 0);
                keyframesRef.current = sec;
                setKeyframesSec(sec);
              }
            } catch { /* 载荷拉取失败静默：吸附回退 1/fps 网格 */ }
          }
        }
        if (mp4?.status === 'ready') {
          stop();
          await ensureMediaToken(serverName);
          if (!alive) return;
          setProxyActive(false);
          applyVideoSrc(videoDerivatives.fileUrl(serverName, 'mp4'));
          setMsg('完整 MP4 转码完成，已切换到兼容视频');
          return;
        }
        const proxy = findKind(list, 'proxy');
        if (proxy?.status === 'ready') {
          await ensureMediaToken(serverName);
          if (!alive) return; // 等令牌期间可能已卸载（切页/换视频）
          switchToProxy(videoDerivatives.fileUrl(serverName, 'proxy'));
          if (!['pending', 'running'].includes(stream?.status ?? '')
            && !['pending', 'running'].includes(mp4?.status ?? '')) {
            stop();
          }
        } else if (proxy?.status === 'error' && proxy.retry >= 2) {
          if (!['pending', 'running'].includes(stream?.status ?? '')
            && !['pending', 'running'].includes(mp4?.status ?? '')) stop();
        } else if (proxy?.status === 'evicted') {
          // P0-1 磁盘治理 LRU 已淘汰代理（源视频保留）：按终态回落原视频，不空轮询。
          // 再次进入工作台时 derive 会把 evicted 重置为 pending，实现"按需重生成"。
          if (!['pending', 'running'].includes(stream?.status ?? '')
            && !['pending', 'running'].includes(mp4?.status ?? '')) stop();
        }
      } catch { /* 轮询失败静默下一拍重试（增强项不阻断分解） */ }
      polls += 1;
      if (polls >= POLL_MAX) stop();
    };
    videoDerivatives.derive(serverName).catch(() => undefined); // 入队（幂等）
    void poll();
    timer = window.setInterval(poll, POLL_MS);
    return () => { alive = false; stop(); };
  }, [serverName, applyVideoSrc]);

  /* 首次使用自动打开一次帮助（localStorage 一次性标记；页面仍零常驻提示） */
  useEffect(() => {
    if (!loaded) return;
    try {
      if (!localStorage.getItem('wb-help-seen')) {
        setShowHelp(true);
        localStorage.setItem('wb-help-seen', '1');
      }
    } catch { /* 隐私模式下静默跳过 */ }
  }, [loaded]);

  const descHints = useMemo(() => {
    const cycleNoById = new Map(cycleObservations.map((cycle) => [cycle.cycle_id, cycle.cycle_no]));
    const cycleNoOf = (element: Draft) => element.cycle_id ? cycleNoById.get(element.cycle_id) ?? 0 : 0;
    const ordered = [...draft.filter((element) => element.activity_kind !== 'periodic')].sort((a, b) =>
      cycleNoOf(a) - cycleNoOf(b) || a.seq - b.seq || a.start_ms - b.start_ms);
    const descriptions = new Set<string>();
    for (const element of ordered) {
      const description = String(element.desc ?? '').replace(/\[VA[^\]]*\]/g, '').trim();
      if (description && description.length <= 50) descriptions.add(description);
    }
    for (const template of cycleTemplates) {
      if (!template.same_station || template.station_id !== stationId) continue;
      for (const element of template.elements) {
        const description = String(element.desc ?? '').replace(/\[VA[^\]]*\]/g, '').trim();
        if (description && description.length <= 50) descriptions.add(description);
      }
    }
    return [...descriptions];
  }, [cycleObservations, cycleTemplates, draft, stationId]);

  /* 复用弹窗打开时，拉同线工位清单（含要素数）作为来源选项 */
  useEffect(() => {
    if (!showReuse || !loaded) return;
    let alive = true;
    api.lineAnalysis(loaded.station.line_id, taskId)
      .then((la) => {
        if (!alive) return;
        setSiblings(la.rows
          .filter((r) => r.station_id !== loaded.station.station_id && r.element_count > 0)
          .map((r) => ({ station_id: r.station_id, station_code: r.station_code, name: r.name, element_count: r.element_count })));
      })
      .catch(() => { if (alive) setSiblings([]); });
    return () => { alive = false; };
  }, [showReuse, loaded, taskId]);

  /**
   * 复用要素结构（跨循环 / 跨工位）：把来源要素按当前播放头（追加）或从 0（替换）铺进草稿。
   * 典型场景：同一工位第 2 个循环、同一线相似工位、复测沿用上一版结构。
   */
  const applyReuse = async (src: { kind: 'prev'; version: number; count: number } | { kind: 'station'; stationId: string; name: string }) => {
    if (!loaded) return;
    if (reuseMode === 'replace' && draft.length > 0 && !window.confirm(`将用来源的要素替换当前 ${draft.length} 条要素，继续？`)) return;
    setSubmitted(false); // v3.45 草稿脏检查（P1-1）：复用铺入草稿即变更
    setReuseBusy(true); setError(null);
    try {
      const res = src.kind === 'prev'
        ? await api.elements(loaded.station.station_id, src.version, taskId)
        : await api.elements(src.stationId, undefined, taskId);
      const els = res.elements ?? [];
      if (els.length === 0) { setError('该来源没有可复用的要素'); return; }
      const base = reuseMode === 'append' ? Math.round(playhead) : 0;
      const converted: Draft[] = els.map((el, i) => ({
        key: `reuse-${Date.now()}-${i}`,
        seq: i + 1,
        /* v3.29：起点取整（与 INT 列一致）、时长网格化（与 DECIMAL(10,2) 一致） */
        start_ms: el.activity_kind === 'periodic' ? 0 : base + Math.round(Number(el.start_ms)),
        dur_s: durToGrid(Number(el.dur_s)),
        actor_kind: el.actor_kind ?? 'person',
        hand: (el.hand as Draft['hand']) ?? 'R',
        type: el.type,
        desc: el.desc,
        va_class: el.va_class,
        va_reason: '',
        outlier_flag: Number(el.outlier_flag) === 1 ? 1 : 0,
        outlier_reason: el.outlier_reason ?? '',
        // 评比/宽放默认不随结构复制：跨工位沿用会造成 ST 虚假一致（工时专家会审 P1-2）
        rating: reuseCopyRating ? Number(el.rating) || 1 : 1,
        allowance: reuseCopyRating ? Number(el.allowance ?? 0.02) : 0.02,
        activity_kind: el.activity_kind ?? 'cycle',
        frequency_qty: Number(el.frequency_qty ?? 1),
        frequency_unit: el.frequency_unit ?? 'piece',
        // 复制了评比宽放才算已评定；否则落"未评定"，逼复用后按本工位重新评定
        rated: reuseCopyRating ? ('hand' as const) : undefined,
      }));
      const timedEnd = converted
        .filter((element) => element.activity_kind !== 'periodic')
        .reduce((latest, element) => Math.max(latest, elEndMs(element)), base);
      for (const element of converted) {
        if (element.activity_kind === 'periodic') element.start_ms = timedEnd;
      }
      const merged = [...(reuseMode === 'append' ? draft : []), ...converted].sort((a, b) => a.start_ms - b.start_ms);
      merged.forEach((d, i) => { d.seq = i + 1; });
      setDraft(merged);
      setSelected(merged[0]?.key ?? null);
      setShowReuse(false);
      setFlash(`已复用 ${converted.length} 条要素（${reuseMode === 'append' ? '从播放头追加' : '替换全部'}${reuseCopyRating ? '' : '，评比/宽放未复制'}` + '）');
      setTimeout(() => setFlash(null), 2500);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setReuseBusy(false);
    }
  };

  const rulerTicks = useMemo(() => {
    const step = totalMs > 60000 ? 5000 : 1000;
    const ticks: number[] = [];
    for (let ms = 0; ms <= totalMs; ms += step) ticks.push(ms);
    return ticks;
  }, [totalMs]);

  if (!loaded) {
    return <div className="card empty">{error ?? '加载中…'}</div>;
  }

  /** 快捷工具箱动作清单（v3.20）：全部复用既有 handler，不新增业务路径。
   *  排序即推荐路径：录入加速（最高频）→ 播放与帧 → 要素结构 → 评定与交付。
   *  disabled 语义与界面按钮一致（无选中/无草稿时置灰，回车不执行）。 */
  const toolActions: ToolAction[] = [
    // —— 录入加速（高频）——
    { id: 'commit', group: '录入加速', label: '完成·下一个', hint: '记录本条并跳到下一要素', kbd: 'Ctrl+↵', run: commitAndNext, disabled: !canWrite },
    { id: 'add', group: '录入加速', label: '新增要素', hint: '选中要素后插入到其后；未选中追加到末尾（初始时长按「新要素默认时长」设定）', kbd: 'N', run: () => addElement(), disabled: !canWrite },
    { id: 'add-same', group: '录入加速', label: '同上新增', hint: '沿用末条属性（重复动作免重设），片段仍拼接连续', kbd: 'D', run: addSameAsLast, disabled: !canWrite },
    { id: 'sd-clear', group: '录入加速', label: '清空结构化字段草稿', hint: '清掉跨要素延续的描述/行程草稿', run: () => { setSdCustomVerb(''); setSdValues({}); setSdReach(''); } },
    ...(loaded.operationMode === 'machine_only' ? [] : [
      { id: 'hand-l', group: '录入加速', label: '手别：左手', hint: '选定后新要素沿用', kbd: '1', run: () => setHandOfSelected('L'), disabled: !selected || !canWrite },
      { id: 'hand-r', group: '录入加速', label: '手别：右手', kbd: '2', run: () => setHandOfSelected('R'), disabled: !selected || !canWrite },
      { id: 'hand-b', group: '录入加速', label: '手别：双手', hint: '左右手同时完成的合并口径', kbd: '3', run: () => setHandOfSelected('B'), disabled: !selected || !canWrite },
    ]),
    // —— 播放与帧 ——
    { id: 'play', group: '播放与帧', label: '播放 / 暂停', hint: '选中要素时 = 片段播放（默认单次）', kbd: 'Space', run: togglePlay },
    { id: 'shuttle-f', group: '播放与帧', label: '按住 L 前进播放', hint: '连续正放（不受片段止点拦截），松开即停；变速用倍率按钮', kbd: 'L', run: () => undefined, disabled: true },
    { id: 'shuttle-b', group: '播放与帧', label: '按住 J 倒放', hint: '按帧回退（受倍率控制）；Shift+J = 后退 10 帧', kbd: 'J', run: () => jShuttleStart(), disabled: false },
    { id: 'pause', group: '播放与帧', label: 'K 播放 / 暂停', hint: '暂停时从当前播放头连续正放；播放时暂停并帧对齐', kbd: 'K', run: toggleContinuousPlay },
    { id: 'slow', group: '播放与帧', label: '减速', kbd: '−', run: () => stepSpeed(-1) },
    { id: 'fast', group: '播放与帧', label: '加速', kbd: '+', run: () => stepSpeed(1) },
    { id: 'set-start', group: '播放与帧', label: '设起点', hint: '选中要素起点移到播放头（先 ←→ 逐帧对准）', kbd: 'I', run: setStartAtPlayhead, disabled: !selected || !canWrite },
    { id: 'set-end', group: '播放与帧', label: '设止点', hint: '选中要素止点移到播放头', kbd: 'O', run: setEndAtPlayhead, disabled: !selected || !canWrite },
    { id: 'trim-s-', group: '播放与帧', label: '起点 −1 帧', hint: 'Shift = 10 帧；拖拽只适合粗调', kbd: ',', run: () => nudgeEdge('start', -1, 1), disabled: !selected || !canWrite },
    { id: 'trim-s+', group: '播放与帧', label: '起点 +1 帧', kbd: '.', run: () => nudgeEdge('start', 1, 1), disabled: !selected || !canWrite },
    { id: 'trim-e-', group: '播放与帧', label: '止点 −1 帧', kbd: '[', run: () => nudgeEdge('end', -1, 1), disabled: !selected || !canWrite },
    { id: 'trim-e+', group: '播放与帧', label: '止点 +1 帧', kbd: ']', run: () => nudgeEdge('end', 1, 1), disabled: !selected || !canWrite },
    { id: 'fullscreen', group: '播放与帧', label: '全屏工作台', hint: '再按一次退出', kbd: 'F', run: () => void toggleFullscreen() },
    // —— 要素结构 ——
    { id: 'split', group: '要素结构', label: '播放头分割', hint: '在播放头处切分要素（自动定位）', kbd: 'S', run: () => splitAtPlayhead(), disabled: !canWrite },
    { id: 'del', group: '要素结构', label: '删除选中要素', hint: '30 秒内可撤销', kbd: 'Del', run: () => selected && deleteElement(selected), disabled: !selected || !canWrite },
    { id: 'undo-del', group: '要素结构', label: '撤销删除', run: undoDelete, disabled: !lastDeleted },
    { id: 'clear-all', group: '要素结构', label: `一键清空草稿（${draft.length} 条）`, hint: '清空未提交要素重新开始（二次确认）', run: clearAll, disabled: draft.length === 0 || !canWrite },
    // —— 评定与交付 ——
    { id: 'batch', group: '评定与交付', label: '批量评定', hint: '按循环整体表现统一选档', run: () => setShowBatch(true), disabled: !canWrite },
    { id: 'reuse', group: '评定与交付', label: '复用要素', hint: '从历史版本/同线工位套用结构', run: () => setShowReuse(true), disabled: !canWrite },
    { id: 'submit', group: '评定与交付', label: '提交分解', hint: '本地草稿 → 正式 ST（可返工）', run: () => void submit(), disabled: busy || loaded?.line === 'ai' },
    { id: 'waste', group: '评定与交付', label: 'AI 识别浪费', hint: '基于已提交的手工分解要素生成待审问题清单', run: () => void runWasteAnalysis(), disabled: !can('suggestion:generate') || draftDirty || !hasCommitted || busy || wasteBusy },
    { id: 'retest', group: '评定与交付', label: '开始复测', hint: '封存当前版本并开新版', run: () => void startRetest(), disabled: busy },
    { id: 'help', group: '评定与交付', label: '作业指导与快捷键', kbd: '?', run: () => setShowHelp(true) },
  ];

  const sealed = loaded.versions.filter((v) => v.is_sealed && v.element_count > 0);
  /** v3.19 有效版本 = 有要素的版本 + 当前版本；空壳版本（开始复测但未提交要素）不计入展示与对比。
   *  历史教训：L01-ST01 曾被误点/测试点击堆积到 v45，而只有 v1 有要素——全量平铺既无意义又吓人。
   *  （服务端已加空版本护栏，此处同时治理存量展示。） */
  const effVersions = loaded.versions.filter((v) => v.element_count > 0 || v.is_current);
  const emptyVerCount = loaded.versions.length - effVersions.length;
  /** 可复用的历史版本（曾经的循环/复测结构） */
  const prevVersions = loaded.versions.filter((v) => v.version < loaded.station.version && v.element_count > 0).sort((a, b) => b.version - a.version);
  const tt = loaded.station.tt;
  const overTt = tt != null && stationStats.ct > tt;
  const frameNo = Math.round(playhead / frameMs);
  /** 交付条引导语：样本门槛由服务端规则集校验；此处仅提示未评定与双手分配。 */
  const abHint: { text: string; level: 'warn' | 'info'; title?: string } | null =
    unratedCount > 0
      ? { text: `${unratedCount}/${draft.length} 未评定`, level: 'warn', title: '软提示：不拦提交；用检查器顶部「批量评定」按循环整体表现选档' }
      : draft.length >= 5 && handCount.B / draft.length > 0.7 && handCount.L === 0 && handCount.R === 0
        ? { text: '全部为双手：需分左右手请改 L/R', level: 'info', title: '双手 B = 左右手同时完成同一动作的合并口径；双手图与单手平衡分析按 L/R 配对，全 B 时无法拆手' }
        : null;

  return (
    <div ref={wbRef}
      style={{
        ['--wb-ar' as any]: videoAr,
        ['--wb-stage-w' as any]: stageW ? `${stageW}px` : undefined,
      }}
      className={`wb${isFull ? ' wb-full' : ''}${tlOpen ? '' : ' tl-closed'}`}>
      {/* v3.61：AI 调用全局横幅（统一反馈件；portal 挂 body）。结果 toast 走既有 msg/error 通道 */}
      <AiCallBanner active={wasteBusy} label="正在执行 AI 浪费识别" phase="LLM 生成中，通常需要数十秒" />
      {/* 顶栏（单行紧凑菜单栏 ≈40px）：身份 + 作业段 + 本地即时指标 + 全部配置/切换动作。 */}
      <header className="wb-topbar no-print">
        <div className="wb-id">
          <h1>{loaded.station.name}</h1>
          <div className="wb-meta mono">
            {loaded.station.station_code ?? loaded.station.station_id} <i>·</i>{' '}
            <b className={`wb-line-badge ${loaded.line}`}
              title={loaded.line === 'ai' ? 'AI 自动分解版本（人工内容不能提交到此版本）' : '人工分解版本'}>
              {loaded.line === 'ai' ? 'A' : 'M'}-{String(loaded.lineNo).padStart(2, '0')}
            </b>{' '}
            <i>·</i>{' '}
            {effVersions.length >= 2 ? (
              <a href={`#/diff/${encodeURIComponent(loaded.station.station_id)}/${effVersions[effVersions.length - 2].version}/${loaded.station.version}${taskQuery}`}
                title={`版本 Diff：相邻两版要素结构逐条比对（有效版本 ${effVersions.length} 个${emptyVerCount > 0 ? `，另有 ${emptyVerCount} 个空版本未计入` : ''}）`}>{effVersions.length} 个有效版本 ⤫</a>
            ) : (
              <>{effVersions.length === 1 ? '首个版本' : `${loaded.versions.length} 个版本`}</>
            )}{' '}
            <i>·</i> {loaded.station.line_id}
            {taskId && (
              <>
                <i>·</i> 作业模式：
                <b className="wb-mode-badge">
                  {loaded.operationMode ? STATION_OPERATION_MODE_LABELS[loaded.operationMode] : '当前版本未配置'}
                </b>
              </>
            )}
          </div>
        </div>
        {activeSegment && (
          <div className="wb-segment-inline" aria-label="独立作业段工作区">
            <select
              aria-label="选择作业段"
              value={activeSegment.segment_id}
              disabled={busy}
              onChange={(event) => activateSegment(event.target.value)}
            >
              {loaded.segments.map((segment) => (
                <option key={segment.segment_id} value={segment.segment_id}>
                  {segment.segment_no}. {segment.segment_name}
                </option>
              ))}
            </select>
            <span className="wb-segment-count" title={`当前段：${draft.length} 个动作 · ${cycleObservations.length} 个循环样本`}>
              {loaded.segments.length} 段 · {draft.length} 动作 · {cycleObservations.length} 样本
            </span>
            <details className="wb-segment-settings">
              <summary className="wb-top-btn" aria-label="作业段设置">段设置</summary>
              <div className="wb-segment-popover">
                <label className="wb-segment-field">
                  <span>段名</span>
                  <input
                    value={activeSegment.segment_name}
                    maxLength={128}
                    disabled={!canWrite || busy}
                    onChange={(event) => updateSegmentMetadata(activeSegment.segment_id, {
                      segment_name: event.target.value,
                    })}
                  />
                </label>
                <label className="wb-segment-field">
                  <span>作业方式</span>
                  <select
                    value={activeSegment.segment_kind}
                    disabled={!canWrite || busy}
                    onChange={(event) => updateSegmentMetadata(activeSegment.segment_id, {
                      segment_kind: event.target.value as WorkSegmentRecord['segment_kind'],
                    })}
                  >
                    <option value="per_piece">单件作业</option>
                    <option value="per_batch">批量作业</option>
                  </select>
                </label>
                <label className="wb-segment-include">
                  <input
                    type="checkbox"
                    checked={activeSegment.include_in_ct === true || Number(activeSegment.include_in_ct) === 1}
                    disabled={!canWrite || busy}
                    onChange={(event) => updateSegmentMetadata(activeSegment.segment_id, {
                      include_in_ct: event.target.checked,
                    })}
                  />
                  <span>计入工位 CT</span>
                </label>
                {canWrite && (
                  <div className="wb-segment-actions">
                    <button type="button" className="wb-top-btn" disabled={busy} onClick={addWorkSegment}>
                      + 增加作业段
                    </button>
                    {loaded.segments.length > 1 && (
                      <button type="button" className="wb-top-btn" disabled={busy} onClick={removeActiveWorkSegment}
                        title="删除当前作业段；已有动作或循环时会先确认">
                        删除当前段
                      </button>
                    )}
                  </div>
                )}
              </div>
            </details>
          </div>
        )}
        <div className="wb-stats">
          <div className="ws" title="所有作业段的动作要素数，包含不计入工位 CT 的作业段">
            <b>{stationStats.elementCount}</b><span>要素</span>
          </div>
          <div className={`ws${overTt ? ' bad' : ''}`}
            title={stationStats.unratedCount > 0
              ? '汇总所有计入工位 CT 的作业段；未评定要素按默认 1.00/0.02 预估'
              : '汇总所有计入工位 CT 的作业段'}>
            <b>{stationStats.ct.toFixed(2)}{stationStats.unratedCount > 0 ? <i className="ct-star">*</i> : ''}<i>s</i></b>
            <span>预览 CT{stationStats.unratedCount > 0 ? ' · 含未评定' : ''}</span>
          </div>
          <div className="ws" title="工位/产线目标节拍，由所有作业段共用，不按段重复相加">
            <b>{tt ?? '—'}<i>{tt != null ? 's' : ''}</i></b><span>TT</span>
          </div>
          <div className="ws" title="所有计入工位 CT 的作业段 VA 标准工时合计 ÷ 汇总 CT">
            <b>{stationStats.vaPct}<i>%</i></b><span>VA 占比</span>
          </div>
          {stationStats.outliers > 0 && <div className="ws warn"><b>{stationStats.outliers}</b><span>异常</span></div>}
        </div>
        <div className="wb-top-acts">
          <span className="wb-vfile mono" title={videoName ?? undefined}>{videoName ?? '未载入视频'}</span>
          {taskId && (
            <TaskLineBalancePanel
              taskId={taskId}
              lineId={loaded.station.line_id}
              presentation="dialog"
              triggerClassName="wb-top-btn"
            />
          )}
          {taskId && (
            <button type="button" className="wb-top-btn wb-batch-video-btn"
              onClick={() => setBatchVideoPreparationOpen(true)}
              aria-label="批量视频准备"
              title="一次选择多个视频，分别分配到本任务的工位/作业段并按序上传">
              多视频
            </button>
          )}
          {videoUrl && (
            <label className="wb-top-btn" title="更换当前作业段的视频（MP4/MOV/WebM 浏览器直接播放；AVI/MKV/FLV 等自动转码）">
              更换视频
              <input type="file" accept={VIDEO_ACCEPT} onChange={(e) => { pickVideo(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          )}
          <button className="wb-top-btn icon" onClick={() => setToolboxOpen(true)} title="快捷工具箱（Ctrl+K）——全部操作一处唤起，输入即过滤" aria-label="快捷工具箱"><IconToolbox /></button>
          <button
            type="button"
            className={`wb-top-btn wb-mode-toggle${beginnerMode ? ' on' : ''}`}
            aria-pressed={beginnerMode}
            aria-label={`新手辅助，当前${beginnerMode ? '开启' : '关闭'}`}
            title={beginnerMode ? '关闭新手辅助，返回熟练模式' : '开启新手辅助；熟练模式为默认模式'}
            onClick={toggleBeginnerMode}
          >
            新手辅助 <span>{beginnerMode ? '开' : '关'}</span>
          </button>
          <button className="wb-top-btn" onClick={() => setShowHelp(true)}
            title="查看动作分解步骤、循环复用和周期作业维护方法" aria-label="动作分解作业指导">作业指导</button>
          <button className="wb-top-btn icon" onClick={() => void toggleFullscreen()}
            title={isFull ? '退出全屏（Esc / F）' : '全屏工作台（F）——视频、检查器、时间线一起放大'}
            aria-label="全屏切换">{isFull ? '⤡' : '⤢'}</button>
        </div>
      </header>
      {batchVideoPreparationOpen && taskId && (
        <BatchVideoPreparation
          taskId={taskId}
          onClose={() => setBatchVideoPreparationOpen(false)}
          onVideoSaved={saveBatchVideo}
        />
      )}
      {!modePreference.persistenceAvailable && (
        <div className="wb-mode-save-warning" role="status">
          新手辅助设置无法保存在此浏览器；当前选择仅在本次页面打开期间有效。
        </div>
      )}
      {beginnerMode && (
        <section className="wb-guidance-strip no-print" aria-label="新手操作引导">
          <div className="wb-guidance-content">
            <span className="wb-guidance-step">
              {beginnerGuidance.step === 0 ? '只读模式' : `步骤 ${beginnerGuidance.step}/${beginnerGuidance.totalSteps}`}
            </span>
            <strong>{beginnerGuidance.title}</strong>
            <span>{beginnerGuidance.detail}</span>
          </div>
          <button type="button" className="wb-top-btn" onClick={() => setShowHelp(true)}>
            完整作业指导
          </button>
        </section>
      )}
      {aiCount > 0 && (
        <div className="wb-ai-notice no-print" role="status">
          <span>当前是 <b>A-{String(loaded.lineNo).padStart(2, '0')}</b>（AI 自动分解版本，{aiCount} 条）</span>
          <span className="muted">人工分解不能提交到此版本；点右侧新建 M 线版本，AI 结果原样保留、互不覆盖。</span>
          {canRetest && (
            <button className="wb-top-btn" onClick={() => void startRetest()} title="封存当前版本并新建空白版本（本地草稿会自动带过去）">
              复测并继续
            </button>
          )}
        </div>
      )}
      {taskId && !loaded.operationMode && (
        <div className="wb-mode-notice no-print" role="status">
          当前 BOL v{loaded.station.version} 尚未绑定为本任务分析依据或未配置作业模式；CT 预览暂按纯人工口径。
          <a className="btn sm ghost" href={`#/tasks/${encodeURIComponent(taskId)}`}>确认分析版本与模式</a>
        </div>
      )}
      {taskId && loaded.operationMode && operationModeIssues.length > 0 && (
        <div className="wb-mode-notice error no-print" role="region" aria-label="作业模式兼容性提示">
          <span>
            {STATION_OPERATION_MODE_LABELS[loaded.operationMode]}模式与 {operationModeIssues.length} 条要素不匹配
            （首条 #{operationModeIssues[0].seq}{operationModeIssues[0].segmentName ? ` · ${operationModeIssues[0].segmentName}` : ''}：{operationModeIssues[0].reason}）；提交会被服务端拒绝。
          </span>
          <a className="btn sm ghost" href={`#/tasks/${encodeURIComponent(taskId)}`}>检查任务模式</a>
        </div>
      )}

      {/* 瞬时提示一律浮层（flash/撤销/校验结果）：不占文档流，加要素、出提示都不再改变监看区高度 */}
      {flash && <div className="wb-toast wb-toast-flash" role="status" aria-live="polite" aria-atomic="true">{flash}</div>}
      {lastDeleted && (
        <div className="wb-toast wb-toast-undo">
          已删除 #{lastDeleted.item.seq} {lastDeleted.item.desc}
          <button className="btn sm" onClick={undoDelete}>撤销（30 秒内）</button>
          <button className="wb-undo-x" onClick={() => setLastDeleted(null)} aria-label="关闭">×</button>
        </div>
      )}

      {(error || msg || issues.length > 0 || warnings.length > 0) && (
        <div className="wb-toast wb-toast-banners">
          {error && (
            <AutoBanner key={error} kind="error" ms={10000} onClose={() => { setError(null); setWasteLink(null); }}>{error}
              {wasteLink && <a href={wasteLink} className="wb-inline-link">前往浪费识别 →</a>}
            </AutoBanner>
          )}
          {msg && (
            <AutoBanner key={msg} kind="success" ms={6000} onClose={() => { setMsg(null); setWasteLink(null); }}>
              {msg}
              {submitted && <a href={`#/analysis/${encodeURIComponent(loaded.station.station_id)}${taskQuery}`} className="wb-inline-link">查看分析结果 →</a>}
              {wasteLink && <a href={wasteLink} className="wb-inline-link">前往浪费识别 →</a>}
            </AutoBanner>
          )}
          {issues.length > 0 && (
            <AutoBanner key={issues.map((i) => i.code).join(',')} kind="error" ms={12000} onClose={() => setIssues([])}>
              {issues.map((issue, index) => <div key={index}>[{issue.code}] {issue.message}</div>)}
            </AutoBanner>
          )}
          {warnings.length > 0 && (
            <AutoBanner key={warnings.map((w) => w.code).join(',')} kind="warn" ms={10000} onClose={() => setWarnings([])}>
              {warnings.map((warning, index) => <div key={index}>[{warning.code}] {warning.message}</div>)}
            </AutoBanner>
          )}
        </div>
      )}

      {/* 主区：监看区（左列，吃满剩余空间）｜属性检查器（右列，常驻内部滚动）。
          两者同屏并存——填属性与看/拖时间线不再来回切换 */}
      <div className={`wb-main${inspectorCollapsed ? ' inspector-collapsed' : ''}`} ref={mainRef}>
        {/* 检查器折叠态：常驻悬浮展开入口（v3.19）。展开态的"收起"按钮在检查器内顶部，
            两者同一动作、两态各只有一个可见——不会出现"收起来就找不到"的死角 */}
        {inspectorCollapsed && (
          <button type="button" className="wb-insp-show" onClick={() => setInspectorCollapsed(false)}
            title="展开属性检查器（此前收起后只能靠新增要素间接恢复，v3.19 起常驻此入口）">
            ◀ 显示检查器
          </button>
        )}
        {/* 监看区：深色舞台，视频画面按实测容器取最大等比帧 */}
        <section className={`wb-stage${playing ? ' live' : ''}`}>
          <div className="wb-screen" ref={screenRef}>
            {selectedElement && playing && (
              <button type="button" className="wb-seg-chip"
                onClick={() => setSelected(null)}
                title={segLoop
                  ? '片段循环播放中：起点→止点反复播放；点击取消选中，恢复全片播放（Esc 同效）'
                  : '片段播放中：起点→止点播完即停（单次）；点击取消选中，恢复全片播放（Esc 同效）'}>
                {segLoop ? `片段 #${selectedElement.seq} 循环 ↻` : `片段 #${selectedElement.seq} 单次 ▶`}
              </button>
            )}
            {videoUrl ? (
              <div className="wb-frame" style={videoBox ? { width: videoBox.w, height: videoBox.h } : undefined}>
              <video
                ref={videoRef}
                src={videoUrl.includes('/stream/index.m3u8') ? undefined : videoUrl}
                tabIndex={-1}
                preload="metadata"
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onTimeUpdate={onVideoTime}
                onError={(e) => {
                  // v3.28 格式兼容回退：仅 SRC_NOT_SUPPORTED(3)/DECODE_ERROR(4) 走后端 ffmpeg 转码，
                  // 每文件只试一次（serverTriedRef 防循环）；其余错误明确提示，不黑屏静默
                  const v = e.currentTarget;
                  const code = v.error?.code;
                  const isServerSrc = !!(videoUrl && (videoUrl.includes('/videos/file/') || videoUrl.includes('/derivative/proxy')
                    || videoUrl.includes('/stream/index.m3u8') || videoUrl.includes('/derivative/mp4')));
                  if (videoUrl?.includes('/stream/index.m3u8')) {
                    setStreamPlaybackError('边转边播播放失败');
                  }
                  if ((code === 3 || code === 4) && pendingFileRef.current && !serverTriedRef.current) {
                    serverTriedRef.current = true;
                    void convertOnServer(pendingFileRef.current);
                    return;
                  }
                  /* 换源/拖动进度时浏览器会主动中止旧加载并报 ABORTED(1)——属正常，不当作错误 */
                  if (code === 1 && isServerSrc) return;
                  if (isServerSrc) {
                    /* v3.63：只有 URL 内令牌真已过期/将过期才按鉴权重试。
                       媒体令牌（长时效）有效期内的任何错误都是真实的网络/文件问题，不能靠换令牌掩盖，
                       更不能因一次偶发错误就整段重载视频。 */
                    const left = videoUrlTokenLeft(videoUrl ?? '');
                    if (left != null && left <= 60 && !netRetriedRef.current) {
                      netRetriedRef.current = true;
                      void (async () => {
                        const name = serverName
                          ?? (videoUrl?.includes('/videos/file/')
                            ? videoUrl.split('/videos/file/')[1]?.split('?')[0] ?? null
                            : /\/videos\/([0-9a-f-]{36}\.mp4)\/(?:derivative\/(?:proxy|mp4)|stream\/index\.m3u8)/.exec(videoUrl ?? '')?.[1] ?? null);
                        const minted = name ? await ensureMediaToken(name, 0, true) : false;
                        // 媒体令牌重签成功即够（它不依赖 access token）；重签不了才轮换 access token 走回落
                        const ok = minted || await refreshTokens();
                        if (!ok) { setError('视频加载失败：登录状态已过期，请重新登录后再载入视频。'); return; }
                        setMsg('视频鉴权已刷新，正在恢复播放…');
                        if (name) {
                          applyVideoSrc(videoUrl?.includes('/stream/index.m3u8')
                            ? videoDerivatives.streamUrl(name)
                            : videoUrl?.includes('/derivative/mp4')
                              ? videoDerivatives.fileUrl(name, 'mp4')
                              : videoUrl?.includes('/derivative/proxy')
                                ? videoDerivatives.fileUrl(name, 'proxy')
                                : videoFileUrl(name));
                        }
                      })();
                      return;
                    }
                  }
                  if (code) {
                    const reason = code === 1 ? '加载被中止' : code === 2 ? '网络中断或鉴权失败'
                      : code === 3 ? '视频解码失败' : code === 4 ? '该格式或编码无法播放' : '未知错误';
                    setError(`视频加载失败（${reason}）——可重试；若仍失败请使用 MP4(H.264、无需音轨)，建议 1080p/30fps、固定机位拍摄。`);
                  }
                }}
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  if (v.videoWidth > 0 && v.videoHeight > 0) setVideoAr(v.videoWidth / v.videoHeight);
                  // HEVC 静默黑屏补丁：真实设备 HEVC 文件在无解码能力的浏览器里
                  // 音轨正常、readyState 达标，却不触发 MediaError（videoWidth 恒 0）
                  // → onError 回退永远不启动 → 黑屏有声静默失败。
                  // 以「元数据已就绪但无视频尺寸」判定视频轨解码失败，走同一后端转码
                  // 回退；500ms 复核防元数据异步补齐，serverTriedRef 防循环。
                  if (v.videoWidth === 0 && v.videoHeight === 0 && pendingFileRef.current && !serverTriedRef.current) {
                    const vv = v;
                    window.setTimeout(() => {
                      if (vv.videoWidth === 0 && vv.videoHeight === 0 && pendingFileRef.current && !serverTriedRef.current) {
                        serverTriedRef.current = true;
                        void convertOnServer(pendingFileRef.current);
                      }
                    }, 500);
                  }
                }}
                onClick={() => togglePlay()}
              />
              </div>
            ) : (
              <button className="wb-drop" type="button" onClick={() => fileRef.current?.click()}>
                <span className="wb-drop-ico" aria-hidden>▶</span>
                <span className="wb-drop-t">载入工位视频开始分解</span>
                <span className="wb-drop-format">推荐 MP4(H.264/AVC) · 1080p/25–30fps · 无音轨</span>
                <span className="wb-drop-d">长视频或 HEVC/H.265：建议先转换为上述格式再导入；.mp4 后缀不代表视频编码一定是 H.264</span>
                <span className="wb-drop-k">点击选择文件</span>
              </button>
            )}
            {(videoConverting || streamMeta?.status === 'pending' || streamMeta?.status === 'running'
              || mp4Meta?.status === 'pending' || mp4Meta?.status === 'running') && (
              <div className="wb-converting">
                <span className="wb-converting-spin" aria-hidden="true">◌</span>
                <div className="wb-converting-txt">
                  {videoConverting && (
                    <>
                      <div className="wb-converting-t">上传视频…</div>
                      <div className="wb-converting-d">{videoConverting} · 上传 {uploadPct}%</div>
                      <progress max={100} value={uploadPct} aria-label={`视频上传 ${uploadPct}%`} style={{ width: '100%' }} />
                    </>
                  )}
                  {(streamMeta?.status === 'pending' || streamMeta?.status === 'running') && (
                    <>
                      <div className="wb-converting-t">后台生成边转边播流</div>
                      <div className="wb-converting-d">上传已完成；流生成进度 {streamMeta.progress_pct ?? 0}%</div>
                      <progress
                        max={100}
                        value={streamMeta.progress_pct ?? undefined}
                        aria-label="边转边播流生成进度"
                        style={{ width: '100%' }}
                      />
                    </>
                  )}
                  {(mp4Meta?.status === 'pending' || mp4Meta?.status === 'running') && (
                    <>
                      <div className="wb-converting-t">完整 MP4 后台转码</div>
                      <div className="wb-converting-d">转码进度 {mp4Meta.progress_pct ?? 0}%</div>
                      <progress
                        max={100}
                        value={mp4Meta.progress_pct ?? undefined}
                        aria-label="完整 MP4 转码进度"
                        style={{ width: '100%' }}
                      />
                    </>
                  )}
                </div>
              </div>
            )}
            {streamPlaybackError && (
              <div className="wb-converting" role="status">
                <div className="wb-converting-txt">
                  <div className="wb-converting-t">{streamPlaybackError}</div>
                  <div className="wb-converting-d">
                    可估算完整转码耗时后选择服务器转码；若耗时不合适，建议重拍为 MP4(H.264)、1080p/30fps、固定机位（无需音频）。
                  </div>
                  {transcodeEstimate && (
                    <div className="wb-converting-d">
                      实测 {transcodeEstimate.sample_seconds} 秒样片 · 预计 {transcodeEstimate.estimate_seconds_min}–{transcodeEstimate.estimate_seconds_max} 秒
                    </div>
                  )}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                    <button type="button" className="btn sm ghost" onClick={() => void estimateFullTranscode()} disabled={estimateBusy || !serverName}>
                      {estimateBusy ? '正在实测…' : transcodeEstimate ? '重新估算' : '估算完整转码时间'}
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => void startFullTranscode()}
                      disabled={!transcodeEstimate || fullTranscodeBusy || !serverName}
                    >
                      {fullTranscodeBusy ? '正在提交…' : '选择完整转码'}
                    </button>
                  </div>
                </div>
              </div>
            )}
            {streamMeta?.status === 'error' && streamMeta.retry >= 2 && !streamPlaybackError && (
              <div className="wb-converting">
                <div className="wb-converting-txt">
                  <div className="wb-converting-t">边转边播失败</div>
                  <div className="wb-converting-d">
                    可先估算服务器完整转码耗时；若耗时不合适，建议重拍为 MP4(H.264)、1080p/30fps、固定机位（无需音频）。
                  </div>
                  {transcodeEstimate && (
                    <div className="wb-converting-d">
                      实测 {transcodeEstimate.sample_seconds} 秒样片 · 预计 {transcodeEstimate.estimate_seconds_min}–{transcodeEstimate.estimate_seconds_max} 秒
                    </div>
                  )}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                    <button type="button" className="btn sm ghost" onClick={() => void estimateFullTranscode()} disabled={estimateBusy}>
                      {estimateBusy ? '正在实测…' : transcodeEstimate ? '重新估算' : '估算完整转码时间'}
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => void startFullTranscode()}
                      disabled={!transcodeEstimate || fullTranscodeBusy}
                    >
                      {fullTranscodeBusy ? '正在提交…' : '选择完整转码'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 单条控制栏：传输（播放/帧进/时间码/速度）与记录（分割/新增/同上）合并为一行，
              比旧的三条工具条少占约 46px 竖向空间——全部让给视频画面 */}
          <div className="wb-controls">
            <button className="wb-play" onClick={() => togglePlay()} title={playing ? '暂停（K）' : (selectedElement ? `播放片段 #${selectedElement.seq}（${segLoop ? '循环' : '单次，播完即停'}；Esc / 再点一次该块取消）` : '播放（Space；K 为播放/暂停，按住 L 为连续正放）')} aria-label={playing ? '暂停' : '播放'}>              {playing ? <IconPause /> : <IconPlay />}
            </button>
            <div className="wb-tp-group">
              <button className="wb-tp-btn" title={`后退一帧（${frameMs.toFixed(1)}ms @ ${fps}fps）`} aria-label="后退一帧"
                onClick={() => stepFrameBy(-1)}><IconPrevFrame /></button>
              <button className="wb-tp-btn" title={`前进一帧（${frameMs.toFixed(1)}ms @ ${fps}fps）`} aria-label="前进一帧"
                onClick={() => stepFrameBy(1)}><IconNextFrame /></button>
              <button className="wb-tp-btn sm" title="后退 1 秒" onClick={() => seek(Math.max(0, playhead - 1000))}>−1s</button>
              <button className="wb-tp-btn sm" title="前进 1 秒" onClick={() => seek(playhead + 1000)}>+1s</button>
              {/* v3.23：−1s/+1s 保留（粗跳）；↑↓ 边界按钮取消（时间线点选/拖拽已覆盖，键盘 ↑↓ 仍在）——
                  控制栏宽度让给记录动作组，＋新增 不再被挤到裁切区 */}
            </div>
            <div className="wb-tp-time mono" title={`播放头位置 · 步长 ${frameMs.toFixed(1)}ms/帧（按视频实测 ${fps}fps）`}>
              <b>{fmtTime(playhead)}</b><span>f{frameNo}</span><span className={`wb-fps${fps < 30 ? ' low' : ''}`} title={`步长 ${frameMs.toFixed(1)}ms/帧（按视频实测 ${fps}fps）`}>{fps}fps</span>
              {/* v3.23：「帧率不足 30」长文案取消——fps 徽标低于 30 已变琥珀色，重复提示挤占记录按钮空间 */}
            </div>
            <div className="wb-tp-speed" role="group" aria-label="播放速度">
              {SPEED_STEPS.map((s) => (
                <button key={s} type="button" className={speed === s ? 'on' : ''} onClick={() => setSpeed(s)} title={`${s} 倍速`}>{s}×</button>
              ))}
              {/* 片段循环开关（v3.22）：与倍率同行——选中要素播放默认单次（播完即停），
                  核对边界需要反复看时再开循环 */}
              <button type="button" className={`wb-loop-btn${segLoop ? ' on' : ''}`}
                onClick={() => setSegLoop((v) => !v)}
                title={segLoop ? '片段循环：开（选中要素播放到止点后回到起点反复播）——点击改回单次'
                            : '片段循环：关（选中要素播放到止点即停，单次）——点击开启循环'}
                aria-pressed={segLoop}>
                ↻ 循环{segLoop ? '开' : '关'}
              </button>
            </div>
            {canWrite && (
              <div className="wb-rec">
                {/* v3.23 重要性排序：＋新增（最高频入口 N）→ I/O 精修起止点 → 分割 → 同上（便利复制）；
                    此前 ＋新增 排第 4，窄舞台被 overflow 裁切到几乎不可见 */}
                <button className="wb-rec-btn" onClick={() => addElement()} title="新增要素：选中要素时插入到该要素之后，未选中时追加到末尾（快捷键 N）">＋<span className="lbl">新增</span></button>
                {/* 起止点快捷标记（剪辑软件 I/O 惯例）：逐帧对准播放头后一键落边界，修正误标不拖块 */}
                <button className="wb-rec-btn io" onClick={() => setStartAtPlayhead()}
                  title="设起点：把选中要素的起点移到播放头（快捷键 I）——先用 ←→ 逐帧对准，再按 I 即修正；也可用 , / . 按帧拧">
                  <span className="io-k">I</span><span className="lbl">起点</span>
                </button>
                <button className="wb-rec-btn io" onClick={() => setEndAtPlayhead()}
                  title="设止点：把选中要素的止点移到播放头（快捷键 O）——先用 ←→ 逐帧对准，再按 O 即修正；也可用 [ / ] 按帧拧">
                  <span className="io-k">O</span><span className="lbl">止点</span>
                </button>
                <button className="wb-rec-split" onClick={() => splitAtPlayhead()} title="在播放头分割要素（快捷键 S）">
                  <IconSplit /><span className="lbl">分割</span>
                </button>
                <button className="wb-rec-btn" onClick={addSameAsLast} title="同上新增：复制末要素类型与工时参数">⧉<span className="lbl">同上</span></button>
              </div>
            )}
          </div>
        </section>

        {/* 属性检查器：常驻右列、独立滚动，不随页面上下滚动；与时间线条同屏并存 */}
        <aside className={`wb-inspector${inspectorCollapsed ? ' collapsed' : ''}`}>
          {/* 检查器折叠/展开切换按钮 */}
          <div className="wb-insp-toggle-row">
            <button type="button" className="wb-insp-toggle-btn" onClick={() => setInspectorCollapsed((v) => !v)}
              title={inspectorCollapsed ? '展开属性检查器' : '收起检查器（视频全宽）'}>
              {inspectorCollapsed ? '◀ 显示检查器' : '▶ 收起'}
            </button>
          </div>

              {/* 批量评定（会审 P0-1）：按"操作者×循环"集中评定——工位级动作，未选中要素时常驻可见 */}
              <div className={`wb-batch${showBatch ? ' open' : ''}`}>
                <button type="button" className="wb-batch-sum" onClick={() => setShowBatch((v) => !v)}
                  title={showBatch ? '收起批量评定' : '展开批量评定：按循环整体表现选档，不用逐个评'}>
                  <span className="wb-batch-sum-t">批量评定</span>
                  {unratedCount > 0 ? (
                    <span className="wb-batch-sum-v warn">还没评定：{unratedCount} 个</span>
                  ) : (
                    <span className="wb-batch-sum-v">
                      {batchCount > 0 ? `${batchRating.toFixed(2)} / ${Math.round(batchAllowance * 100)}% · 批量 ${batchCount} 个` : '已逐要素评定'}
                      {handRatedCount > 0 ? ` · 手改 ${handRatedCount} 个` : ''}
                    </span>
                  )}
                  <span className="wb-batch-caret">{showBatch ? '▴' : '▾'}</span>
                </button>
                {showBatch && (
                  <div className="wb-batch-body">
                    <p className="wb-batch-tip">看一个完整循环，按整体表现选档；个别要素回上方单改。</p>
                    <div className="wb-batch-t">评比系数（西屋法四因子简化五档）</div>
                    <div className="wb-batch-tiers">
                      {RATING_TIERS.map((t) => (
                        <button key={t.v} type="button" className={`wb-tier${batchRating === t.v ? ' on' : ''}`}
                          onClick={() => pickRating(t.v)} title={t.hint}>
                          <b>{t.v.toFixed(2)}</b><span>{t.label}</span>
                        </button>
                      ))}
                    </div>
                    <label className="wb-batch-custom" title="自定义值不受预设档位限制；评比系数须大于 0。超 1.10 建议复核方法/治具">
                      <span>自定义</span>
                      <input type="number" step="0.01" value={batchRatingText}
                        onChange={(e) => {
                          setBatchRatingText(e.target.value);
                          const value = parseRatingText(e.target.value);
                          if (value !== null) setBatchRating(value);
                        }}
                        onBlur={commitRatingText}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitRatingText(); } }} />
                      {Number(batchRatingText) > 1.10 && <em className="warn">超 1.10 先查方法/治具是否不同</em>}
                    </label>
                    <div className="wb-batch-t">宽放率（默认值 + 常用档位）</div>
                    <div className="wb-batch-tiers">
                      {ALLOWANCE_TIERS.map((t) => (
                        <button key={t.v} type="button" className={`wb-tier${batchAllowance === t.v ? ' on' : ''}`}
                          onClick={() => pickAllowance(t.v)} title={t.hint}>
                          <b>{Math.round(t.v * 100)}%</b><span>{t.label}</span>
                        </button>
                      ))}
                    </div>
                    <label className="wb-batch-custom" title="自定义值不受预设档位限制；宽放率须为非负数，超出常见档位建议复核依据">
                      <span>自定义</span>
                      <input type="number" step="1" min={0} value={batchAllowanceText}
                        onChange={(e) => {
                          setBatchAllowanceText(e.target.value);
                          const value = parseAllowanceText(e.target.value);
                          if (value !== null) setBatchAllowance(value);
                        }}
                        onBlur={commitAllowanceText}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitAllowanceText(); } }} />
                      <span>%</span>
                      {batchAllowanceText !== '' && Number(batchAllowanceText) > 25 && <em className="warn">超 25% 建议复核宽放依据（不限制）</em>}
                      {batchAllowanceText !== '' && Number(batchAllowanceText) < 0 && <em className="warn">宽放率不能为负数</em>}
                    </label>
                    <div className="wb-batch-t">应用范围</div>
                    <div className="wb-batch-scope">
                      <label><input type="radio" checked={batchScope === 'unrated'} onChange={() => setBatchScope('unrated')} />
                        没动过的要素（{unratedCount} 个）</label>
                      <label className="disabled" title="逐要素手改的值也会被覆盖，应用前会确认"><input type="radio" checked={batchScope === 'all'} onChange={() => setBatchScope('all')} />
                        全部要素（{draft.length} 个）</label>
                    </div>
                    {batchOverwrite && (
                      <div className="wb-batch-warn">
                        将覆盖 {handRatedCount} 个已手工评定的值
                        <button type="button" className="btn sm" onClick={applyBatch}>覆盖</button>
                        <button type="button" className="btn sm ghost" onClick={() => { setBatchScope('unrated'); applyBatch(); }}>只填没评过的</button>
                      </div>
                    )}
                    <div className="wb-batch-foot">
                      <span>ST = 时长 × 评比 × (1+宽放)</span>
                      <button type="button" className="btn sm primary" onClick={applyBatch} disabled={batchScope === 'unrated' && unratedCount === 0}>
                        应用（{batchScope === 'all' ? draft.length : unratedCount} 个）
                      </button>
                    </div>
                  </div>
                )}
              </div>
          {selectedElement ? (
            <>
              <div className="wb-insp-head">
                <span className="wb-insp-seq mono">#{selectedElement.seq}</span>
                {/* 标题=描述框：结构化字段组合后自动写入此处（预览已取消，同内容不多处显示） */}
                <input
                  ref={descRef}
                  className="wb-desc"
                  list="wb-desc-hints"
                  value={selectedElement.desc}
                  aria-label={selectedActorKind === 'machine' ? '设备作业内容' : '动作描述'}
                  onChange={(e) => update(selectedElement.key, { desc: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); commitAndNext(); }
                  }}
                  placeholder={selectedActorKind === 'machine'
                    ? '设备作业内容（回车 = 完成并下一个）'
                    : '动作描述（回车 = 完成并下一个）'}
                  maxLength={selectedActorKind === 'machine' ? 120 : 50}
                />
                <button className="wb-icon" title="在播放头分割该要素" aria-label="分割" onClick={() => splitAtPlayhead(selectedElement.key)}><IconSplit /></button>
                <button className="wb-icon danger" title="删除该要素（30 秒内可撤销）" aria-label="删除" onClick={() => deleteElement(selectedElement.key)}><IconTrash /></button>
              </div>
              {matchCandidates.length > 0 && (
                <div className="wb-reuse-tools">
                  <button
                    type="button"
                    className="wb-reuse-next"
                    onClick={() => reuseSingleCandidate(matchCandidates[0])}
                    title={`复用后自动轮到下一项：${matchCandidates[0].source} · ${matchCandidates[0].type}：${matchCandidates[0].desc}。点击会替换当前选中要素的主体、类型和描述。`}
                  >
                    <span className="wb-reuse-next-label">顺序复用下一项</span>
                    <span className="wb-reuse-next-desc">{matchCandidates[0].desc}</span>
                    <span className="wb-reuse-next-meta">{matchCandidates[0].source} · {matchCandidates[0].actor_kind === 'machine' ? '设备' : `${matchCandidates[0].hand}手`}</span>
                  </button>
                  <button
                    type="button"
                    className="wb-reuse-choose"
                    onClick={() => { setStationReuseSearch(''); setShowStationReuse(true); }}
                    title="打开可搜索的本工位动作列表"
                  >
                    挑选 <span>{matchCandidates.length}</span>
                  </button>
                </div>
              )}

              {selectedActorMismatch && fixedActorKind && (
                <div className="wb-mode-repair">
                  <span>当前动作主体与工位模式不符</span>
                  {fixedActorKind === 'machine' && selectedElement.activity_kind === 'periodic' ? (
                    <button type="button" className="btn sm ghost" onClick={() => setShowPeriodicModal(true)}>
                      管理周期作业
                    </button>
                  ) : (
                    <button type="button" className="btn sm ghost" disabled={!canWrite} onClick={repairSelectedActor}>
                      转为{fixedActorKind === 'machine' ? '设备' : '人员'}动作
                    </button>
                  )}
                </div>
              )}
              {/* 结构化描述（v3.18）：按描述语序布置——动作要素（句首动词）→ 对象 → 位置 → 行程，
                  全部收在「结构化描述」小节内、紧挨标题行，比旧版（类型在头部行）更紧凑。
                  字段集合由所选类型的「描述格式」动态决定：拿取 → 对象·于·位置·距离（+行程部位）；
                  目检 → 对象·属性；转身 → 角度；弯腰 → 对象·程度；走动 → 步数。
                  选择/填写后自动写入上方描述框（标题处）；手改描述 / 改判标记永远优先，自动同步即停。
                  填写提示见《动作标准与填写说明》文档，不在界面内堆叠 */}
              {selectedActorKind === 'machine' ? (
                <div className="wb-sec wb-machine-actor-note">
                  <div className="wb-sec-t">独立设备作业<span className="wb-sec-t-sub">设备泳道 · 不计人员评比/宽放</span></div>
                  <p>填写上方设备作业内容，并在下方设置设备起止时间。</p>
                  {loaded.operationMode === 'human_machine' && (
                    <button
                      type="button"
                      className="btn sm ghost"
                      disabled={!canWrite}
                      onClick={() => {
                        update(selectedElement.key, {
                          actor_kind: 'person',
                          type: '拿取',
                          va_class: typeDefaultOf('拿取'),
                          va_reason: '',
                          machine_enabled: false,
                          machine_desc: undefined,
                          machine_start_ms: undefined,
                          machine_end_ms: undefined,
                          wait_mode: undefined,
                          rating: 1,
                          allowance: 0.02,
                          rated: undefined,
                        });
                        setSdCustomVerb('');
                        setSdValues({});
                        setSdReach('');
                      }}
                    >
                      改为人员动作
                    </button>
                  )}
                </div>
              ) : (
              <div className="wb-sec">
                <div className="wb-sec-t">结构化描述<span className="wb-sec-t-sub">{customActionSelected ? '自定义动词 + 对象 + 位置 + 距离' : sdEntry?.format ? '按标准格式自动写入' : '该类型无标准格式（描述手写）'}</span></div>
                <div className="wb-sd">
                  <div className="wb-field wb-sd-type">
                    <span>动作要素</span>
                    <TypeSelect
                      value={selectedElement.type}
                      groups={motionGroupsForMode}
                      classicOptions={THERBLIG_GROUPS.flatMap((g) => g.types)
                        .filter((t) => !motionStd.byType[t] && !(loaded.operationMode === 'person_only' && t === '机器自动'))
                        .concat('其他')}
                      byType={motionStd.byType}
                      onOpenChange={(o) => { typeMenuOpenRef.current = o; }}
                      onFocusChange={(f) => { typeBtnFocusRef.current = f; }}
                      onChange={(type) => {
                        // 类型变更 = 动作变化 → VA 类别按标准默认自动重判；旧改判标记随之失效，剥离避免陈旧备注。
                        // v3.26 对象继承预填（IE 专家团映射表）：字段草稿不整体复制——按「上一动作→本动作」
                        // 判定是否带入上一要素的对象（yes 静默 / conditional 带「请确认」/ no 留空），
                        // 位置/距离/属性等其余字段一律清空（多数情况下下一动作的位置参数不可复用）。
                        const prevEl = prevElementOf(selectedElement.key);
                        const { vals, hint } = carrySdFor(prevEl, type);
                        setSdCustomVerb('');
                        setSdValues(vals);
                        setSdReach('');
                        setCarryHint(hint ? { key: selectedElement.key, msg: hint } : null);
                        // 新循环断点（专家总则②）：下一为拿取/握取，或上一条为放置/放手 → 轻提示，防呆不错填
                        if (prevEl && isNewCycleBreak(prevEl.type, type)) {
                          setFlash('新对象/新循环？已从空白开始录入');
                          setTimeout(() => setFlash(null), 2000);
                        }
                        const nextActorKind = type === '机器自动' ? 'machine' : 'person';
                        const actorChanged = loaded.operationMode === 'human_machine'
                          && selectedActorKind !== nextActorKind;
                        update(selectedElement.key, {
                          type,
                          ...(loaded.operationMode === 'human_machine' ? { actor_kind: nextActorKind } : {}),
                          ...(actorChanged ? {
                            machine_enabled: false,
                            machine_desc: undefined,
                            machine_start_ms: undefined,
                            machine_end_ms: undefined,
                            wait_mode: undefined,
                            rating: 1,
                            allowance: 0.02,
                            rated: undefined,
                          } : {}),
                          va_class: typeDefaultOf(type),
                          va_reason: '',
                          desc: stripVaMarker(selectedElement.desc),
                        });
                      }}
                      onManual={(verb, rest, raw) => {
                        // 手动录入（v3.20）：动词已自动归类——沿用 onChange 全部语义（VA 重判/标记剥离/字段重置），
                        // 残留文本回填优先级：字段分段选项（"180"→"180°"）> 首个文本字段 > 仅动词本身。
                        // 显式整句录入 = 显式替换描述：用户刚用键盘写了这条内容，不适用"手改优先"保护。
                        if (verb === '其他') {
                          const text = raw.trim();
                          const parsed = parseCustomActionDesc(text);
                          const action = parsed?.action ?? text.split(/\s+/)[0] ?? '';
                          const fields = parseFormat(CUSTOM_ACTION_FORMAT, action || '自定义动作');
                          const fallback = parsed ?? parseDescToFields(CUSTOM_ACTION_FORMAT, action || '其他', text);
                          const desc = buildPreview(action || '其他', fields, fallback.values, fallback.reach);
                          setSdCustomVerb(action);
                          setSdValues(fallback.values);
                          setSdReach(fallback.reach);
                          setCarryHint(null);
                          lastAutoDescRef.current = desc;
                          update(selectedElement.key, {
                            type: '其他',
                            va_class: typeDefaultOf('其他'),
                            va_reason: '',
                            desc,
                          });
                          return;
                        }
                        setSdCustomVerb('');
                        setSdValues({});
                        setSdReach('');
                        const entry = motionStd.byType[verb];
                        const fields = entry?.format ? parseFormat(entry.format, verb) : [];
                        const nextVals: Record<string, string> = {};
                        for (const f of fields) {
                          if (!f.options) continue;
                          const hit = matchFieldOption(rest, f.options);
                          if (hit) { nextVals[f.name] = hit; break; }
                        }
                        if (Object.keys(nextVals).length === 0) {
                          const textField = fields.find((f) => !f.options);
                          if (textField && rest) nextVals[textField.name] = rest;
                        }
                        setSdValues(nextVals);
                          setSdReach('');
                        update(selectedElement.key, {
                          type: verb,
                          va_class: typeDefaultOf(verb),
                          va_reason: '',
                          desc: buildPreview(verb, fields, nextVals, ''),
                        });
                      }}
                    />
                  </div>
                  {customActionSelected && (
                    <label className="wb-field">
                      <span>自定义动作</span>
                      <input
                        value={sdCustomVerb}
                        placeholder="例如：蘸、撕、丢弃"
                        maxLength={20}
                        onChange={(e) => {
                          lastAutoDescRef.current = selectedElement.desc;
                          setSdCustomVerb(e.target.value);
                        }}
                      />
                    </label>
                  )}
                  {sdFields.map((f) => {
                    const carryPending = carryHint?.key === selectedElement.key && f.name === objectFieldName(sdFields) && !!carryHint;
                    return (
                    <Fragment key={f.name}>
                    <label className={`wb-field${f.kind === 'distance' ? ' wb-sd-dist' : ''}${carryPending ? ' wb-sd-carry' : ''}`}>
                      <span>
                        {f.name}{f.prep ? <i className="wb-sd-prep-tag">{f.prep}</i> : ''}
                        {f.kind === 'distance' && <em className="wb-sd-opt" title="选填：量得出才填（mm）——行程以部位档为准，距离只是档内细化依据">选填</em>}
                        {carryPending && <em className="wb-sd-confirm" title={carryHint.msg}>请确认</em>}
                      </span>
                      {f.options ? (
                        <div className="wb-seg sm">
                          {f.options.map((o) => (
                            <button key={o} type="button" className={sdValues[f.name] === o ? 'on' : ''}
                              onClick={() => { setSdValues((prev) => ({ ...prev, [f.name]: prev[f.name] === o ? '' : o })); if (carryPending) setCarryHint(null); }}>{o}</button>
                          ))}
                        </div>
                      ) : (
                        <input
                          value={sdValues[f.name] ?? ''}
                          onChange={(e) => {
                            const value = e.target.value;
                            setSdValues((prev) => ({ ...prev, [f.name]: value }));
                            if (f.name === '设备动作' && selectedTimeBucket === 'wait' && selectedElement.machine_enabled) {
                              update(selectedElement.key, { machine_desc: value });
                            }
                            if (carryPending) setCarryHint(null);
                          }}
                          inputMode={f.kind === 'distance' ? 'decimal' : 'text'}
                          maxLength={20}
                        />
                      )}
                    </label>
                    {f.name === '设备动作' && waitModeControl}
                    </Fragment>
                    );
                  })}
                </div>
                {!sdFields.some((field) => field.name === '设备动作') && waitModeControl}
                {sdFields.length === 0 && (() => {
                  // 一级分组入口若自身 format 为空（如尚未发布 MS1.5 的旧规则集），明确告诉用户
                  // 选二级可自动生成字段，避免"选了检查却没有检查内容输入框"的困惑（v3.64 用户反馈）。
                  const grp = motionStd.groups.find((g) => g.level1 === selectedElement.type);
                  return grp && grp.subs.length > 0 ? (
                    <div className="wb-sd-empty">
                      该一级为分组入口，选二级可自动生成描述字段：{grp.subs.map((s) => s.level2).join(' / ')}；也可直接在上方描述框手写
                    </div>
                  ) : (
                    <div className="wb-sd-empty">该类型无标准描述格式，请直接在上方描述框手写</div>
                  );
                })()}
                {/* 动作行程（部位档，v3.18 / v3.65）：视频场景不逐条量距离——部位即分档距离，
                    手臂档对应动作等级 手指1×/手腕2×/前臂3×（黄金作业域）/大臂4×/肩5×；
                    追加 躯干（超肩伸展）、眼/头（目视检查）、腿/脚（脚踏/踢踩）；「小臂」旧称统一为「前臂」。
                    转身=角度、弯腰=程度、走动=步数（各走字段分段，不在此行） */}
                {reachOpts && (
                  <div className="wb-sd">
                    <label className="wb-field wb-sd-reach">
                      <span>动作行程<i className="wb-sd-prep-tag">部位</i></span>
                      <div className="wb-seg">
                        {reachOpts.map((r) => (
                          <button key={r} type="button" className={sdReach === r ? 'on' : ''} onClick={() => setSdReach(sdReach === r ? '' : r)}>{r}</button>
                        ))}
                      </div>
                    </label>
                  </div>
                )}
                {/* 预览已取消（v3.18 用户反馈）：组合结果直接自动写入上方标题（描述框），同内容不多处显示。
                    主操作按钮放到预览原来的位置——结构化描述区下方，不滚滚动条即可够到；快捷键 Ctrl+Enter 同效 */}
                <div className="wb-insp-foot sd">
                  <button className="btn primary sm" onClick={commitAndNext} title="记录本条并跳到下一个要素（快捷键 Ctrl+Enter；描述框内回车同效）">✓ 完成·下一个</button>
                  <button type="button" className="btn sm ghost" title="清空本区结构化字段与行程草稿（跨要素保留的草稿在此一键清掉）"
                    onClick={() => { setSdCustomVerb(''); setSdValues({}); setSdReach(''); setCarryHint(null); }}>清空</button>
                  <button className="btn sm danger" onClick={() => deleteElement(selectedElement.key)}>删除</button>
                </div>
              </div>
              )}

              {selectedActorKind !== 'machine' && sdEntry && sdEntry.sp && (
                <div className="wb-boundary" title={`影响因素：${sdEntry.factors ?? '—'}`}>
                  <span className="wb-bd-t">分界</span>
                  <span className="wb-bd-item"><b>起</b>{sdEntry.sp}</span>
                  <span className="wb-bd-arrow">→</span>
                  <span className="wb-bd-item"><b>止</b>{sdEntry.ep}</span>
                  {sdEntry.factors && <span className="wb-bd-f">因素：{sdEntry.factors}</span>}
                </div>
              )}

              {selectedActorKind !== 'machine' && <div className="wb-sec">
                <div className="wb-sec-t">手别</div>
                <div className="wb-seg">
                  {(['L', 'R', 'B'] as const).map((h) => (
                    <button key={h} type="button" className={selectedElement.hand === h ? 'on' : ''}
                      onClick={() => { update(selectedElement.key, { hand: h }); setHandMemo(h); }} title={h === handMemo ? `${HAND_LABEL[h]}（后续新要素沿用此手别）` : HAND_LABEL[h]}>
                      {HAND_LABEL[h]}
                    </button>
                  ))}
                </div>
              </div>
              }

              {selectedActorKind === 'person' && selectedElement.activity_kind !== 'periodic' && operationModeAllowsAuxMachine && (
                <div className="wb-machine-run-inline">
                  <label className="wb-machine-toggle">
                    <input
                      type="checkbox"
                      checked={selectedElement.machine_enabled === true}
                      disabled={!canWrite}
                      aria-expanded={selectedElement.machine_enabled === true}
                      aria-controls={`machine-fields-${selectedElement.key}`}
                      aria-describedby={`machine-run-hint-${selectedElement.key}`}
                      onChange={(event) => {
                        const enabled = event.target.checked;
                        update(selectedElement.key, {
                          machine_enabled: enabled,
                          machine_desc: enabled
                            ? selectedElement.machine_desc?.trim() || previousMachineDesc || sdValues['设备动作']?.trim() || ''
                            : undefined,
                          machine_start_ms: enabled
                            ? selectedElement.machine_start_ms ?? selectedElement.start_ms
                            : undefined,
                          machine_end_ms: enabled
                            ? selectedElement.machine_end_ms ?? elEndMs(selectedElement)
                            : undefined,
                        });
                        if (enabled && selectedTimeBucket === 'wait') {
                          setSdValues((prev) => ({
                            ...prev,
                            设备动作: selectedElement.machine_desc?.trim()
                              || previousMachineDesc
                              || prev['设备动作']
                              || '',
                          }));
                        }
                      }}
                    />
                    <span>设备同时运行</span>
                    <span id={`machine-run-hint-${selectedElement.key}`} className="wb-machine-note">
                      内容沿用上次；起止默认复制本动作
                    </span>
                  </label>
                  <div
                    id={`machine-fields-${selectedElement.key}`}
                    className="wb-machine-fields"
                    hidden={selectedElement.machine_enabled !== true}
                  >
                    {selectedTimeBucket === 'wait' && (
                      <p className="wb-machine-note">等待动作请在下方「设备动作」字段填写内容（只录一次）。</p>
                    )}
                    <label className="wb-field" hidden={selectedTimeBucket === 'wait'}>
                      <span>设备作业内容 <b aria-hidden="true">*</b></span>
                      <input
                        value={selectedElement.machine_desc ?? ''}
                        maxLength={120}
                        disabled={!canWrite}
                        required={selectedElement.machine_enabled === true}
                        onChange={(event) => update(selectedElement.key, { machine_desc: event.target.value })}
                        placeholder="默认沿用上次设备作业内容，可修改"
                      />
                    </label>
                    <div className="wb-machine-time">
                      <TimecodeField
                        label="设备起点 *"
                        value={selectedElement.machine_start_ms ?? selectedElement.start_ms}
                        disabled={!canWrite}
                        required={selectedElement.machine_enabled === true}
                        onCommit={(ms) => update(selectedElement.key, { machine_start_ms: ms })}
                      />
                      <TimecodeField
                        label="设备止点 *"
                        value={selectedElement.machine_end_ms ?? elEndMs(selectedElement)}
                        disabled={!canWrite}
                        required={selectedElement.machine_enabled === true}
                        onCommit={(ms) => update(selectedElement.key, { machine_end_ms: ms })}
                      />
                    </div>
                    <button
                      type="button"
                      className="wb-machine-copy"
                      disabled={!canWrite}
                      onClick={() => update(selectedElement.key, {
                        machine_start_ms: selectedElement.start_ms,
                        machine_end_ms: elEndMs(selectedElement),
                      })}
                    >
                      复制人员动作起止时间
                    </button>
                    <p className="wb-machine-note">设备区间可与人员动作重叠；按实测时间记录，不套用人员评比或宽放。</p>
                  </div>
                </div>
              )}

              <div className="wb-sec">
                {selectedActorKind !== 'machine' && (
                  <>
                    <div className="wb-sec-t">标记<span className="wb-sec-t-sub">选类型即自动判定 VA 类别；手动改判须填理由（≥5字），提交自动备注 [VA改判] 标记</span></div>
                    <div className="wb-seg va">
                      {(['VA', 'RNVA', 'NVA'] as const).map((v) => (
                        <button key={v} type="button" className={`${v.toLowerCase()}${selectedElement.va_class === v ? ' on' : ''}`}
                          onClick={() => {
                            const def = typeDefaultOf(selectedElement.type);
                            if (v !== def) {
                              update(selectedElement.key, {
                                va_class: v,
                                va_reason: selectedElement.va_reason || `类型${selectedElement.type}默认${def}，改判${v}因`,
                              });
                              setFlash(`#${selectedElement.seq} 改判 ${v}：请补完改判理由（提交时自动备注标记）`);
                              setTimeout(() => setFlash(null), 2800);
                            } else {
                              update(selectedElement.key, { va_class: v });
                            }
                          }}
                          title={`${VA_CLASS_LABEL[v].full} — ${VA_CLASS_LABEL[v].hint}`}>{v}</button>
                      ))}
                    </div>
                    {selectedElement.va_class !== typeDefaultOf(selectedElement.type) && (
                      <label className="wb-field" style={{ marginTop: 8 }}>
                        <span>改判理由</span>
                        <input value={selectedElement.va_reason} onChange={(e) => update(selectedElement.key, { va_reason: e.target.value })}
                          placeholder="如：治具已定向（≥5字，提交时写入标记）" />
                      </label>
                    )}
                    {sdEntry?.vaNote && (
                      <div className="wb-va-note" title="来自公司 VA/N-VA 判定表，可在「动作标准库」配置页维护">
                        <b>判定依据</b>{sdEntry.vaNote}
                      </div>
                    )}
                  </>
                )}
                <div className="wb-mark-row">
                  <label className="wb-check">
                    <input type="checkbox" checked={selectedElement.outlier_flag === 1}
                      onChange={(e) => update(selectedElement.key, { outlier_flag: e.target.checked ? 1 : 0 })} />
                    <span>异常</span>
                  </label>
                  {selectedElement.outlier_flag === 1 && (
                    <input className="wb-mark-reason" value={selectedElement.outlier_reason}
                      onChange={(e) => update(selectedElement.key, { outlier_reason: e.target.value })}
                      placeholder="异常原因（如：设备停机-锁附枪卡死）" />
                  )}
                </div>
              </div>

              <div className="wb-sec">
                <div className="wb-sec-t">时间与工时</div>
                <div className="wb-row2">
                  <TimecodeField
                    label={selectedActorKind === 'machine' ? '设备起点' : '起点'}
                    value={selectedElement.start_ms}
                    onCommit={(ms) => {
                      const end = elEndMs(selectedElement);
                      if (ms >= end) { setFlash(`起点需小于止点（${fmtTime(end)}）`); setTimeout(() => setFlash(null), 2400); return; }
                      // 起点平移：时长不变，止点随起点右移
                      update(selectedElement.key, { start_ms: ms });
                    }}
                  />
                  <TimecodeField
                    label={selectedActorKind === 'machine' ? '设备止点' : '止点'}
                    value={elEndMs(selectedElement)}
                    onCommit={(ms) => {
                      if (ms <= selectedElement.start_ms) { setFlash(`止点需大于起点（${fmtTime(selectedElement.start_ms)}）`); setTimeout(() => setFlash(null), 2400); return; }
                      const previousEndMs = elEndMs(selectedElement);
                      const result = applyEndTrim(selectedElement.key, ms);
                      if (result) {
                        setFlash(`#${selectedElement.seq} 止点 → ${fmtTime(result.actualEndMs)}${rippleSummary(result, previousEndMs)}`);
                        setTimeout(() => setFlash(null), 2400);
                      }
                    }}
                  />
                  <label className="wb-field">
                    <span>{selectedActorKind === 'machine' ? '设备时长 s' : '时长 s'}</span>
                    <input type="number" step="0.01"
                      value={durationEdit?.key === selectedElement.key ? durationEdit.value : String(selectedElement.dur_s)}
                      onFocus={() => setDurationEdit({ key: selectedElement.key, value: String(selectedElement.dur_s) })}
                      onChange={(e) => setDurationEdit({ key: selectedElement.key, value: e.target.value })}
                      onBlur={(e) => {
                        const value = Number(e.currentTarget.value);
                        if (Number.isFinite(value) && value > 0) {
                          const previousEndMs = elEndMs(selectedElement);
                          const result = applyDurationTrim(selectedElement.key, value);
                          if (result) {
                            setFlash(`#${selectedElement.seq} 时长 → ${durToGrid((result.actualEndMs - selectedElement.start_ms) / 1000)}s${rippleSummary(result, previousEndMs)}`);
                            setTimeout(() => setFlash(null), 2400);
                          }
                        }
                        setDurationEdit(null);
                      }} />
                  </label>
                  {selectedActorKind !== 'machine' && <>
                  <label className={`wb-field${selectedElement.rated ? '' : ' unrated'}`}>
                    <span>评比系数{selectedElement.rated === 'batch' && <em className="rt-tag batch">批量</em>}</span>
                    <input type="number" step="0.01" value={selectedElement.rating}
                      placeholder={selectedElement.rated ? undefined : '未评定'}
                      onChange={(e) => update(selectedElement.key, { rating: Number(e.target.value), rated: 'hand' })} />
                    {!selectedElement.rated && <em className="rt-tag unrated">未评定</em>}
                  </label>
                  <label className={`wb-field${selectedElement.rated ? '' : ' unrated'}`}>
                    <span>宽放率{selectedElement.rated === 'batch' && <em className="rt-tag batch">批量</em>}</span>
                    <input type="number" step="0.01" value={selectedElement.allowance}
                      placeholder={selectedElement.rated ? undefined : '未评定'}
                      onChange={(e) => update(selectedElement.key, { allowance: Number(e.target.value), rated: 'hand' })} />
                    {!selectedElement.rated && <em className="rt-tag unrated">未评定</em>}
                  </label>
                  </>}
                </div>
                {selectedActorKind === 'machine' ? (
                  <div className="wb-st">
                    <span>设备作业时间（原始）</span>
                    <b>{Number(selectedElement.dur_s).toFixed(2)}<i>s</i></b>
                  </div>
                ) : <div className="wb-st">
                  <span title="时长 × 评比 × (1+宽放)">标准工时{!selectedElement.rated && <em className="rt-tag unrated" title="按默认 1.00/0.02 预估，提交前请批量或逐要素评定">默认值预估</em>}</span>
                  <b>{stdTime(selectedElement.dur_s, selectedElement.rating, selectedElement.allowance)}<i>s</i></b>
                </div>}
              </div>

              </>
            ) : (
            <div className="wb-insp-idle">
              <div className="wb-insp-idle-t">未选择要素</div>
              <details className="wb-insp-quick">
                <summary><b>快速操作</b><em>保存 · 循环 · 复用</em></summary>
                <div className="wb-insp-quick-body">
                  <span>保存草稿：底部「保存草稿」可立即保存；编辑内容也会在约 1 秒后自动保存在本机。</span>
                  <span>循环划分：展开下方说明；每段完整作业算一个循环，每行“合格件数”填这一段实际产量，不是循环数。</span>
                  <span>复用动作：选中要素后，在本区“本工位全部要素”列表点「复用此项」；整组复用请用顶栏按钮。</span>
                </div>
              </details>

              {/* 工位速览：不选要素时右侧不是空白，而是当前草稿的整体画面 */}
              <div className="wb-sec" style={{ marginTop: 14 }}>
                <div className="wb-sec-t">工位速览（全部 {loaded.segments.length} 段汇总）</div>
                <div className="stack-bar" title="所有计入工位 CT 的作业段 VA / RNVA / NVA 标准工时结构">
                  <span className="sb va" style={{ width: `${stationStats.vaPct}%` }} />
                  <span className="sb rnva" style={{ width: `${stationStats.ct > 0 ? (stationStats.rnva / stationStats.ct) * 100 : 0}%` }} />
                  <span className="sb nva" style={{ width: `${stationStats.ct > 0 ? (stationStats.nva / stationStats.ct) * 100 : 0}%` }} />
                </div>
                <div className="stack-legend">
                  <span><i className="va" />VA {stationStats.va}s</span>
                  <span><i className="rnva" />RNVA {stationStats.rnva}s</span>
                  <span><i className="nva" />NVA {stationStats.nva}s</span>
                </div>
                <table className="wb-idle-tbl">
                  <tbody>
                    <tr><td className="muted">预览 CT</td><td className="num">{stationStats.ct}s</td><td className="muted">VA 占比</td><td className="num">{stationStats.vaPct}%</td></tr>
                    <tr><td className="muted">节拍 TT</td><td className="num">{loaded.station.tt ?? '—'}s</td><td className="muted">异常要素</td><td className={`num${stationStats.outliers ? ' t-red' : ''}`}>{stationStats.outliers}</td></tr>
                    {loaded.operationMode === 'machine_only' ? (
                      <tr><td className="muted">分析</td><td colSpan={3} className="num"><a href={`#/analysis/${encodeURIComponent(loaded.station.station_id)}${taskQuery}`}>结果 →</a></td></tr>
                    ) : (
                      <>
                        <tr><td className="muted">左手 L</td><td className="num">{stationStats.handCount.L}</td><td className="muted">右手 R</td><td className="num">{stationStats.handCount.R}</td></tr>
                        <tr><td className="muted">双手 B</td><td className="num">{stationStats.handCount.B}</td><td className="muted">去分析</td><td className="num"><a href={`#/analysis/${encodeURIComponent(loaded.station.station_id)}${taskQuery}`}>结果 →</a></td></tr>
                      </>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="wb-sec" style={{ marginTop: 16 }}>
                <div className="wb-sec-t">版本<button type="button" className="wb-sec-t-sub" onClick={() => setVerExpanded((v) => !v)}>
                  {verExpanded ? '收起' : effVersions.length > VER_PAGE ? `展开全部 ${effVersions.length} 个` : ''}
                </button></div>
                {(verExpanded ? effVersions : effVersions.slice(-VER_PAGE)).map((v) => (
                  <div key={v.version} className={`wb-ver${v.is_current ? ' cur' : ''}`}>
                    <span className={`mono wb-ver-line ${v.line}`}>{v.line === 'ai' ? 'A' : 'M'}-{String(v.line_no).padStart(2, '0')}</span>
                    <span className="muted">{v.element_count} 要素 · CT {v.ct}s</span>
                    <span className={`tag ${v.is_current ? 't-blue' : v.is_sealed ? 't-gray' : 't-teal'}`}>
                      {v.is_current ? '当前' : v.is_sealed ? '封存' : '草稿'}
                    </span>
                  </div>
                ))}
                {!verExpanded && effVersions.length > VER_PAGE && (
                  <div className="wb-ver more" onClick={() => setVerExpanded(true)} title="点击展开全部有效版本">
                    更早的 {effVersions.length - VER_PAGE} 个有效版本…
                  </div>
                )}
                {emptyVerCount > 0 && (
                  <div className="wb-ver empty" title="开始复测但未提交要素的空壳版本（服务端已有护栏，不会再新增；不参与对比与复用）">
                    另有 {emptyVerCount} 个空版本（无要素，不计入）
                  </div>
                )}
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* 时间线条（通栏 · 默认展开）：与属性检查器同屏并存，填属性/拖边界互不遮挡。
          时间线/清单只是条内视图切换——不再有"关面板→切模式→再切回"的往返操作 */}
      <section className={`wb-tlstrip${tlOpen ? '' : ' closed'}`}>
          <div className={`wb-tlstrip-head${loaded.operationMode === 'machine_only' && panelTab === 'timeline' ? ' has-machine-shortcuts' : ''}`}>
            <div className="wb-tabs">
              <button type="button" className={panelTab === 'timeline' ? 'on' : ''} onClick={() => { setPanelTab('timeline'); setTlOpen(true); }}>时间线</button>
              <button type="button" className={panelTab === 'list' ? 'on' : ''} onClick={() => { setPanelTab('list'); setTlOpen(true); }}>
                清单<span className="cnt">{draft.length}</span>
              </button>
            </div>
            {selectedElement && (
              <div className="wb-panel-sel mono" title="当前选中要素；拖拽边界时此处实时显示起止时刻（ms）">
                #{selectedElement.seq} {selectedElement.desc} · {selectedElement.start_ms}→{selectedElement.start_ms + Math.round(selectedElement.dur_s * 1000)}ms
                {/* v3.22：片段播放态提示（默认单次；循环开时给出显式取消入口） */}
                {segLoop && (
                  <button type="button" className="wb-seg-cancel" onClick={() => setSelected(null)}
                    title="取消片段循环，恢复全片播放（Esc / 再点一次该块 同效）">↻ 循环中 · 取消</button>
                )}
              </div>
            )}
            {loaded.operationMode === 'machine_only' && panelTab === 'timeline' && (
              <span className="wb-machine-shortcut-hint">
                选中设备块：Space · I/O 设起止 · , . [ ] 微调 · K 播放 · J/L 穿梭
              </span>
            )}
            <div className="wb-legend" title="当前作业段的 VA / RNVA / NVA 工时结构">
              <span><i className="va" />VA {stats.va}s</span>
              <span><i className="rnva" />RNVA {stats.rnva}s</span>
              <span><i className="nva" />NVA {stats.nva}s</span>
              {(unratedCount > 0 || batchCount > 0) && (
                <span className="wb-legend-rt" title="ST 取值优先级：手改 > 批量 > 默认 1.00/0.02（未评定要素按默认值预估）">
                  <i className="rt-hand" />手改 {handRatedCount}
                  <i className="rt-batch" />批量 {batchCount}
                  <i className="rt-def" />未评 {unratedCount}
                </span>
              )}
            </div>
            <button className="wb-tlstrip-toggle" onClick={() => setTlOpen((v) => !v)}
              title={tlOpen ? '收起时间线：把纵向空间让给视频' : '展开时间线'}>
              {tlOpen ? '▾ 收起' : '▴ 展开时间线'}
            </button>
          </div>
          {tlOpen && (
          <div
            className={`wb-tlstrip-body${panelTab === 'list' ? ' is-list' : ''}`}
            style={loaded.operationMode === 'machine_only' && panelTab === 'timeline'
              ? { height: `${16 + machineTimelineRows.length * 28 + 9}px`, flex: '0 0 auto' }
              : undefined}
          >
            {panelTab === 'timeline' ? (
          <div className="timeline-wrap wb-tl" ref={tlWrapRef}>
            <div className="timeline" style={{ width: widthPx }}>
              <div className="tl-ruler">
                {rulerTicks.map((ms) => (
                  <span key={ms} style={{ left: 44 + (ms / 1000) * PX_PER_SEC }}>{(ms / 1000).toFixed(0)}s</span>
                ))}
              </div>
              {showHandLanes && (['L', 'R', 'B'] as const).map((hand) => (
                <div className="tl-row" key={hand}>
                  <div className="tl-label">{HAND_LABEL[hand]}</div>
                  <div
                    className="tl-lane"
                    ref={(node) => { lanesRef.current[hand] = node; }}
                    onClick={(event) => onLaneClick(hand, event)}
                    onDoubleClick={(event) => onLaneDoubleClick(hand, event)}
                  >
                    {cycleObservations.map((cycle) => (
                      <div
                        key={`cycle-range-${hand}-${cycle.cycle_id}`}
                        className={`wb-cycle-range ${cycle.status}`}
                        style={{
                          left: (cycle.start_ms / 1000) * PX_PER_SEC,
                          width: Math.max(0, ((cycle.end_ms - cycle.start_ms) / 1000) * PX_PER_SEC),
                        }}
                      />
                    ))}
                    {cycleObservations.map((cycle) => (
                      <div
                        key={`cycle-mark-${hand}-${cycle.cycle_id}`}
                        className={`wb-cycle-mark ${cycle.status}`}
                        style={{ left: (cycle.start_ms / 1000) * PX_PER_SEC }}
                        title={`循环 ${cycle.cycle_no} 起点 ${fmtTimecode(cycle.start_ms)} · ${cycle.status}`}
                      >
                        C{cycle.cycle_no}
                      </div>
                    ))}
                    {cycleObservations.map((cycle) => (
                      <div
                        key={`cycle-end-mark-${hand}-${cycle.cycle_id}`}
                        className={`wb-cycle-end-mark ${cycle.status}`}
                        style={{ left: (cycle.end_ms / 1000) * PX_PER_SEC }}
                        title={`循环 ${cycle.cycle_no} 止点 ${fmtTimecode(cycle.end_ms)} · ${cycle.status}`}
                      />
                    ))}
                    {draft.filter((d) => d.activity_kind !== 'periodic'
                      && d.actor_kind !== 'machine' && d.hand === hand).map((element) => (
                      <button
                        type="button"
                        key={element.key}
                        className={`block ${element.va_class === 'VA' ? 'va' : element.va_class === 'RNVA' ? 'rnva' : 'nva'} ${selected === element.key ? 'selected' : ''} ${element.outlier_flag === 1 ? 'outlier' : ''}`}
                        style={{ left: (element.start_ms / 1000) * PX_PER_SEC, width: Math.max(10, element.dur_s * PX_PER_SEC - 2) }}
                        data-wb-timeline-block
                        aria-label={`#${element.seq} ${element.desc}, ${element.dur_s} 秒`}
                        aria-pressed={selected === element.key}
                        aria-keyshortcuts="Enter Space"
                        onPointerDown={(event) => {
                          event.stopPropagation();
                          // v3.48 时间线点击联动（用户需求）：单击要素块 = 选中/取消选中，
                          // **且视频已加载时播放点自动跳到该片段计时起点**（无论当前视频是否为
                          // 该片段真实视频——重复查看作业内容用；无视频时仅移动时间线播放头）。
                          // 兼容说明：v3.22 曾因「点选即拽回块起点」与 O 设止点流程冲突而移除
                          // 该行为；本次按用户明确需求恢复，双击（定位到点击位置）与边界拖拽
                          // 语义不变，需要精确定位时仍用双击。
                          if (selected === element.key) { setSelected(null); return; }
                          setSelected(element.key);
                          seek(element.start_ms);
                        }}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (event.detail !== 0) return;
                          if (selected === element.key) { setSelected(null); return; }
                          setSelected(element.key);
                          seek(element.start_ms);
                        }}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          // v3.54 使时间段连续（用户需求）：右键片段 → 弹出确认 → 起点对齐相邻上一片段止点
                          setSelected(element.key);
                          setContiguousTarget({ el: element, x: event.clientX, y: event.clientY });
                        }}
                        onDoubleClick={(event) => {
                          event.stopPropagation();
                          // 双击块 = 定位播放头到双击位置（原单击行为）；仍保留分割？否——
                          // 分割移到 Shift+双击 与控制栏按钮/快捷键 S，双击定位是主路径
                          const lane = lanesRef.current[hand];
                          if (lane) {
                            const rect = lane.getBoundingClientRect();
                            seek(Math.max(0, Math.round((event.clientX - rect.left) / PX_PER_SEC * 1000)));
                          }
                        }}
                        title={`#${element.seq} ${element.desc} ${element.dur_s}s（Enter/空格选中；选中后可用现有快捷键编辑；单击选中并跳到片段起点；双击定位播放头到点击处；再点一次取消选中；右键使时间段连续）`}
                      >
                        <span className="grip l" onPointerDown={(event) => startDrag(event, element, 'l')} />
                        <span className="blk-seq">#{element.seq}</span> {element.desc}
                        <span className="grip r" onPointerDown={(event) => startDrag(event, element, 'r')} />
                      </button>
                    ))}
                    <div className="playhead" style={{ left: (playhead / 1000) * PX_PER_SEC }} />
                    {dragInfo?.snapMs != null && (
                      <div className="snap-guide" style={{ left: (dragInfo.snapMs / 1000) * PX_PER_SEC }}>
                        <em>{dragInfo.snapMs}ms</em>
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {machineTimelineRows.map((lane, laneIndex) => (
                <div className="tl-row wb-machine-row" key={`machine-lane-${laneIndex}`}>
                  <div className="tl-label">{laneIndex === 0 ? '设备' : `设备 ${laneIndex + 1}`}</div>
                  <div className="tl-lane wb-machine-lane" aria-label={`设备自主运行轨道 ${laneIndex + 1}`}>
                    {cycleObservations.map((cycle) => (
                      <div
                        key={`machine-cycle-range-${laneIndex}-${cycle.cycle_id}`}
                        className={`wb-cycle-range ${cycle.status}`}
                        style={{
                          left: (cycle.start_ms / 1000) * PX_PER_SEC,
                          width: Math.max(0, ((cycle.end_ms - cycle.start_ms) / 1000) * PX_PER_SEC),
                        }}
                      />
                    ))}
                    {lane.map((element) => {
                      const independentMachine = element.actor_kind === 'machine';
                      const startMs = independentMachine ? element.start_ms : Number(element.machine_start_ms);
                      const endMs = independentMachine ? elEndMs(element) : Number(element.machine_end_ms);
                      const duration = (endMs - startMs) / 1000;
                      const description = independentMachine ? element.desc.trim() : element.machine_desc?.trim() || '未填写';
                      const label = independentMachine
                        ? `设备 · ${description || '未填写'}，${fmtTimecode(startMs)}–${fmtTimecode(endMs)}，${duration.toFixed(3)} 秒`
                        : `设备 · ${description}，${fmtTimecode(startMs)}–${fmtTimecode(endMs)}，${duration.toFixed(3)} 秒；关联动作 #${element.seq} ${element.desc}`;
                      return (
                        <button
                          type="button"
                          key={`machine-${element.key}`}
                          className={`wb-machine-block${selected === element.key ? ' selected' : ''}`}
                          data-wb-timeline-block
                          data-wb-machine-element-key={element.key}
                          style={{
                            left: (startMs / 1000) * PX_PER_SEC,
                            width: Math.max(10, duration * PX_PER_SEC - 2),
                          }}
                          aria-label={label}
                          aria-pressed={selected === element.key}
                          aria-keyshortcuts="Enter Space Shift+Space I O K J L ArrowLeft ArrowRight"
                          title={`${label}；拖动左右边缘调整设备起止，也可在右侧编辑`}
                          onClick={() => {
                            if (selected === element.key) { setSelected(null); return; }
                            setSelected(element.key);
                            seek(startMs);
                          }}
                        >
                          {canWrite && (
                            <>
                              <span
                                className="grip l"
                                aria-hidden="true"
                                onPointerDown={(event) => {
                                  setSelected(element.key);
                                  startDrag(event, element, 'l');
                                }}
                                onClick={(event) => event.stopPropagation()}
                              />
                            </>
                          )}
                          <span>{`设备 · ${description || '未填写'}`}</span>
                          {canWrite && (
                            <span
                              className="grip r"
                              aria-hidden="true"
                              onPointerDown={(event) => {
                                setSelected(element.key);
                                startDrag(event, element, 'r');
                              }}
                              onClick={(event) => event.stopPropagation()}
                            />
                          )}
                        </button>
                      );
                    })}
                    <div className="playhead" style={{ left: (playhead / 1000) * PX_PER_SEC }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="wb-list">
            <table>
              <thead>
                <tr>
                  <th className="num">#</th><th>{loaded.operationMode === 'machine_only' ? '作业主体' : '主体/手别'}</th><th>类型</th><th>描述</th>
                  <th className="num">起点</th><th className="num">止点</th><th className="num">时长 s</th><th className="num">ST s</th><th>VA</th><th>设备/等待</th><th>异常</th>
                  {canWrite && <th>操作</th>}
                </tr>
              </thead>
              <tbody>
                {[...draft].filter((element) => element.activity_kind !== 'periodic')
                  .sort((a, b) => a.start_ms - b.start_ms).map((element) => (
                  <tr key={element.key} className={selected === element.key ? 'on' : ''} onClick={() => setSelected(element.key)}>
                    <td className="num">{element.seq}</td>
                    <td>{element.actor_kind === 'machine' ? '设备' : HAND_LABEL[element.hand]}</td>
                    <td>{element.type}</td>
                    <td>
                      {isBareVerbDesc(element.type, element.desc) ? (
                        <span className="wb-desc-missing" title="描述只有动素类型、缺少作业内容（对象/位置等）——点击编辑补全，否则提交会被拦截">
                          {element.desc || '（空）'}<span className="wb-desc-warn"><IconWarnTri /> 缺对象</span>
                        </span>
                      ) : (
                        element.desc
                      )}
                    </td>
                    <td className="num mono" title={`起点 ${element.start_ms} ms`}>{fmtTimecode(element.start_ms)}</td>
                    <td className="num mono" title={`止点 ${elEndMs(element)} ms`}>{fmtTimecode(elEndMs(element))}</td>
                    <td className="num">{element.dur_s}</td>
                    <td className="num">{element.actor_kind === 'machine' ? '—' : stdTime(element.dur_s, element.rating, element.allowance)}</td>
                    <td><span className={`tag ${element.va_class === 'VA' ? 't-teal' : element.va_class === 'RNVA' ? 't-amber' : 't-red'}`}>{element.va_class}</span></td>
                    <td className="wb-machine-list-cell">
                      {element.actor_kind === 'machine' && (
                        <span className="wb-machine-list-detail">
                          <strong>设备 · {element.desc}</strong>
                          <span>{fmtTimecode(element.start_ms)} – {fmtTimecode(elEndMs(element))} · {element.dur_s}s</span>
                        </span>
                      )}
                      {element.machine_enabled && (
                        <span className="wb-machine-list-detail">
                          <strong>{element.machine_desc?.trim() || '设备内容未填写'}</strong>
                          <span>
                            {element.machine_start_ms == null ? '—' : fmtTimecode(element.machine_start_ms)}
                            {' – '}
                            {element.machine_end_ms == null ? '—' : fmtTimecode(element.machine_end_ms)}
                            {element.machine_start_ms != null && element.machine_end_ms != null
                              && element.machine_end_ms > element.machine_start_ms
                              ? ` · ${((element.machine_end_ms - element.machine_start_ms) / 1000).toFixed(3)}s`
                              : ''}
                          </span>
                        </span>
                      )}
                      {timeBucketOf(element.type) === 'wait' && (
                        <span className="wb-wait-list-detail">
                          等待时人员：{element.wait_mode === 'must_attend' ? '必须守候' : '可离岗'}
                        </span>
                      )}
                      {!element.machine_enabled && element.actor_kind !== 'machine' && timeBucketOf(element.type) !== 'wait' && '—'}
                    </td>
                    <td className="muted">{element.outlier_flag === 1 ? element.outlier_reason : '—'}</td>
                    {canWrite && (
                      <td className="wb-row-acts">
                        <button className="btn sm ghost" title="编辑该要素" onClick={(e) => {
                          e.stopPropagation();
                          setSelected(element.key);
                          requestAnimationFrame(() => { descRef.current?.focus(); descRef.current?.select(); });
                        }}>编辑</button>
                        <button className="btn sm ghost danger" title="删除该要素（30 秒内可撤销）" onClick={(e) => { e.stopPropagation(); deleteElement(element.key); }}>删除</button>
                      </td>
                    )}
                  </tr>
                ))}
                {draft.every((element) => element.activity_kind === 'periodic') && (
                  <tr><td colSpan={canWrite ? 12 : 11} className="empty">还没有要素：在监看区记录动作，或从工位清单导入 CSV。</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
          </div>
          )}
      </section>

      <details className={`wb-cycle-panel card${cycleObservations.length ? ' has-cycles' : ''}`} open={cyclePanelOpen}
        onToggle={(event) => setCyclePanelOpen(event.currentTarget.open)}>
        <summary>
          <strong>作业循环划分与产量</strong>
          <span className="muted">
            · {cycleObservations.length
              ? `已划分 ${cycleObservations.length} 段 · 有效样本 ${sampleProgressLabel}`
              : `尚未划分 · 未标记样本 ${sampleProgressLabel}`}
          </span>
          <span className="wb-cycle-summary-action">{cyclePanelOpen ? '收起' : '查看循环说明与操作'}</span>
        </summary>
        <div className="wb-cycle-body">
          <details className="wb-cycle-guide">
            <summary>快捷说明：一整遍作业 = 1 个循环；合格件数填该遍产量（2 件填 2）。详细步骤见顶栏「作业指导」。</summary>
            <div className="wb-cycle-guide-grid">
              <span><b>循环边界</b>：首次标记作业起点；到下一次相同起点再点，会自动结束上一段并开始下一段。最后一段默认到视频结尾，可手动修正止点。</span>
              <span><b>合格件数</b>：填写该段实际产出的合格件数；一段做出 2 件就填 2。它是产量，不是循环数。</span>
              <span><b>纳入实测</b>：决定该循环是否作为实测 CT/CV 样本；异常或未完成循环默认不纳入。未逐段标记时，交付栏的“未标记循环样本数”才用于旧版统计。</span>
            </div>
          </details>
          {canWrite && (
            <div className="row">
              <button type="button" className="btn sm" onClick={markNextCycleStart}
                title={cycleObservations.length === 0
                  ? '将播放头当前位置设为第 1 个循环起点。'
                  : `在下一遍作业的相同起点点击：自动结束循环 ${cycleObservations.length}，并开始循环 ${cycleObservations.length + 1}。`}>
                {cycleObservations.length === 0
                  ? '标记第 1 个循环起点'
                  : `结束循环 ${cycleObservations.length}，标记第 ${cycleObservations.length + 1} 个起点`}
              </button>
              {cycleObservations.length > 0 && (
                <button type="button" className="btn sm ghost" onClick={resetCycleMarks}
                  title="清除循环分段并重新标注；保留动作草稿，确认后解除原循环关联">
                  重新标注
                </button>
              )}
              <button
                type="button"
                className="btn sm ghost"
                onClick={endCurrentCycleAtPlayhead}
                title={selectedElement
                  ? '按所选要素止点结束；所选要素必须是末循环中结束最晚的动作'
                  : '按当前播放头位置结束末循环'}
              >
                {selectedElement ? '按所选要素止点结束末循环' : '在播放头结束最后一个循环'}
              </button>
            </div>
          )}
          <div className={`wb-sample-meter ${sampleAdequacy.status}`} role="group" aria-label="循环样本充分度">
            <strong>样本充分度</strong>
            {sampleAdequacy.requiredCount !== null && sampleAdequacy.sampleCount !== null ? (
              <>
                <progress
                  max={sampleAdequacy.requiredCount}
                  value={Math.min(sampleAdequacy.sampleCount, sampleAdequacy.requiredCount)}
                  aria-label={sampleProgressLabel}
                />
                <b>{sampleProgressLabel}</b>
                <span className={`tag ${sampleStatusClass}`}>{sampleStatusText}</span>
                {currentSampleCv !== null && activeSamplePolicy && (
                  <span className={`wb-sample-cv${currentSampleCv > activeSamplePolicy.cv_threshold ? ' high' : ''}`}>
                    CV {(currentSampleCv * 100).toFixed(1)}%
                    {currentSampleCv > activeSamplePolicy.cv_threshold
                      ? ` · 高于阈值 ${(activeSamplePolicy.cv_threshold * 100).toFixed(1)}%`
                      : ` · 阈值 ${(activeSamplePolicy.cv_threshold * 100).toFixed(1)}%`}
                  </span>
                )}
              </>
            ) : (
              <>
                <b>{sampleProgressLabel}</b>
                <span className={`tag ${sampleStatusClass}`}>{sampleStatusText}</span>
                <span className="wb-sample-rule-note" title={samplePolicyState.status === 'unavailable' ? samplePolicyState.message : undefined}>
                  {samplePolicyState.status === 'loading'
                    ? '正在读取活动规则…'
                    : samplePolicyState.status === 'unavailable'
                      ? samplePolicyState.message
                      : '样本数需为非负整数。'}
                </span>
              </>
            )}
          </div>
          {cycleObservations.length === 0 ? (
            <p className="muted" style={{ marginBottom: 0 }}>
            未逐段标记时，使用交付栏“未标记循环样本数”；此数是样本循环数，不是合格件数。
            </p>
          ) : (
            <>
            <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
              <span className="tag t-gray">合格产量 {localCycleMetrics?.total_good_qty ?? 0} 件</span>
              <span className="tag t-gray">实测CT均值 {localCycleMetrics?.observed_ct_average ?? '—'}s</span>
              <span className="tag t-gray">标准CT均值 {localCycleMetrics?.standard_ct_average ?? '—'}s</span>
              <span className="tag t-gray">CV {localCycleMetrics?.cv == null ? '—' : (localCycleMetrics.cv * 100).toFixed(1) + '%'}</span>
              {cycleMetrics && <span className="muted">（已通过服务端校验计算）</span>}
              {cycleObservations.length > 1 && <span className="muted">向下滚动可查看更早循环</span>}
            </div>
            <div className="wb-cycle-list">
              {[...cycleObservations].reverse().map((cycle) => {
                const moreOpen = Boolean(cycleMoreOpen[cycle.cycle_id]);
                return (
                  <div className="wb-cycle-row" key={cycle.cycle_id}>
                    <strong className="wb-cycle-no">循环 {cycle.cycle_no}</strong>
                    <label className="wb-cycle-field wb-cycle-start">起点 ms
                      <input type="number" min={0} step={10} value={cycle.start_ms}
                        disabled={!canWrite}
                        onChange={(event) => patchCycle(cycle.cycle_id, { start_ms: Number(event.target.value) })} />
                    </label>
                    <label className="wb-cycle-field wb-cycle-end">止点 ms
                      <input type="number" min={0} step={10} value={cycle.end_ms}
                        disabled={!canWrite}
                        onChange={(event) => patchCycle(cycle.cycle_id, { end_ms: Number(event.target.value) })} />
                    </label>
                    <label className="wb-cycle-field wb-cycle-qty" title="该时间段实际产出的合格产品件数；一循环可产出多件。">合格件数
                      <input type="number" min={0} step={1} value={cycle.good_qty}
                        disabled={!canWrite}
                        onChange={(event) => patchCycle(cycle.cycle_id, { good_qty: Number(event.target.value) })} />
                    </label>
                    <label className="wb-cycle-field wb-cycle-status">状态
                      <SelectMenu ariaLabel={`循环 ${cycle.cycle_no} 状态`} value={cycle.status}
                        options={[
                          { value: 'normal', label: '正常' },
                          { value: 'variant', label: '重复变体' },
                          { value: 'abnormal', label: '异常' },
                          { value: 'incomplete', label: '未完成' },
                        ]}
                        disabled={!canWrite}
                        onChange={(value) => patchCycle(cycle.cycle_id, { status: value as CycleDraft['status'] })}
                        triggerStyle={{ width: '100%' }} />
                    </label>
                    <label className="wb-cycle-check" title="勾选后参与实测 CT/CV 样本统计">
                      <input type="checkbox" checked={cycle.include_in_stats} disabled={!canWrite}
                        onChange={(event) => {
                          const include = event.target.checked;
                          if (include && (cycle.status === 'abnormal' || cycle.status === 'incomplete')
                            && !window.confirm(`循环 ${cycle.cycle_no} 为${cycle.status === 'abnormal' ? '异常' : '未完成'}状态。重新纳入后只参与实测 CT/CV 与 CV 样本，不参与标准 CT。确认纳入？`)) return;
                          patchCycle(cycle.cycle_id, { include_in_stats: include });
                        }} />
                      纳入实测
                    </label>
                    {(cycle.status !== 'normal' || cycle.reason) && (
                      <label className="wb-cycle-field wb-cycle-reason">原因
                        <input value={cycle.reason} maxLength={256} disabled={!canWrite}
                          onChange={(event) => patchCycle(cycle.cycle_id, { reason: event.target.value })}
                          placeholder="变体/异常/未完成循环必填" />
                      </label>
                    )}
                    <label className="wb-cycle-reuse-inline">复用本视频循环
                      <SelectMenu ariaLabel={`循环 ${cycle.cycle_no} 复用本视频其他循环`}
                        value=""
                        options={[
                          { value: '', label: cycleObservations.length > 1 ? '选择来源循环…' : '暂无其他循环' },
                          ...cycleObservations.filter((item) => item.cycle_id !== cycle.cycle_id)
                            .map((item) => ({ value: item.cycle_id, label: `循环 ${item.cycle_no}` })),
                        ]}
                        disabled={!canWrite || cycleObservations.length <= 1}
                        onChange={(value) => { if (value) copyDraftCycle(value, cycle.cycle_id); }}
                        triggerStyle={{ width: '100%' }} />
                    </label>
                    {lastCycleReuse?.targetCycleId === cycle.cycle_id && (
                      <button type="button" className="btn sm ghost" onClick={undoCycleReuse}>
                        撤销复用（30 秒内）
                      </button>
                    )}
                    <button type="button" className={`btn sm ghost wb-cycle-more-toggle${moreOpen ? ' on' : ''}`}
                      title="展开/收起模板保存与已保存模板应用等低频操作"
                      onClick={() => setCycleMoreOpen((prev) => ({ ...prev, [cycle.cycle_id]: !prev[cycle.cycle_id] }))}>
                      {moreOpen ? '收起' : '更多 ▾'}
                    </button>
                    {moreOpen && (
                      <div className="wb-cycle-extra">
                        <label>另存为模板
                          <input value={cycle.template_name ?? ''} maxLength={128} disabled={!canWrite}
                            onChange={(event) => patchCycle(cycle.cycle_id, {
                              template_name: event.target.value,
                              template_kind: cycle.status === 'variant' ? 'variant' : 'normal',
                              cycle_template_id: event.target.value ? undefined : cycle.cycle_template_id,
                            })}
                            placeholder="例如：正常循环 A" />
                        </label>
                        <div className="wb-cycle-template-inline">
                          <div className="wb-cycle-template-select">
                            <span>应用已保存模板</span>
                            <SelectMenu ariaLabel={`循环 ${cycle.cycle_no} 应用已保存模板`}
                              value={cycle.cycle_template_id ?? ''}
                              options={[
                                { value: '', label: cycleTemplates.length ? '选择模板…' : '暂无已保存模板' },
                                ...cycleTemplates.map((template) => ({
                                  value: template.cycle_template_id,
                                  label: `${template.template_name} v${template.revision} · ${template.same_station ? '本工位' : template.same_task ? '本任务' : '同产线'}`,
                                })),
                              ]}
                              disabled={!canWrite || cycleTemplates.length === 0}
                              onChange={(value) => patchCycle(cycle.cycle_id, {
                                cycle_template_id: value || undefined,
                                template_name: value ? '' : cycle.template_name,
                              })}
                              triggerStyle={{ width: '100%' }} />
                          </div>
                          <button type="button" className="btn sm ghost wb-cycle-template-apply"
                            disabled={!canWrite || !cycle.cycle_template_id}
                            title="将选定模板应用到此循环"
                            onClick={() => cycle.cycle_template_id && applyCycleTemplate(cycle.cycle_id, cycle.cycle_template_id)}>
                            应用模板
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <label className="wb-cycle-override">
              样本不足覆盖理由（仅任务负责人/系统管理员可提交）
              <input value={sampleOverrideReason} maxLength={256} disabled={!canWrite}
                onChange={(event) => { setSampleOverrideReason(event.target.value); setCycleMetrics(null); setSubmitted(false); }}
                placeholder="仅当有效循环少于 3 个时填写；提交前自动保存本地草稿" />
            </label>
            </>
          )}
        </div>
      </details>

      {showPeriodicModal && (
        <div className="modal-mask" role="presentation"
          onClick={(event) => { if (event.target === event.currentTarget) setShowPeriodicModal(false); }}>
          <div className="modal wb-periodic-modal" role="dialog" aria-modal="true" aria-labelledby="wb-periodic-title"
            onClick={(event) => event.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <h3 id="wb-periodic-title">周期作业</h3>
                <p className="muted">独立于观察循环维护，不计入循环实测时长。单件分摊 = 单次ST ÷ 频次；按循环计频时再除以平均合格件/循环。</p>
              </div>
              <button type="button" className="btn sm ghost" onClick={() => setShowPeriodicModal(false)}>关闭</button>
            </div>
            {canWrite && <button type="button" className="btn sm" onClick={addPeriodicElement}
              disabled={loaded.operationMode === 'machine_only'}>+ 新增周期作业</button>}
            <div className="wb-periodic-list">
            {draft.filter((element) => element.activity_kind === 'periodic').map((element) => {
              const frequency = Number(element.frequency_qty ?? 1);
              const divisor = element.frequency_unit === 'cycle'
                ? frequency * periodicAverageGoodQty
                : frequency;
              const perPieceStd = divisor > 0
                ? Math.round((stdTime(element.dur_s, element.rating, element.allowance) / divisor) * 100) / 100
                : 0;
              return (
                <div className="wb-periodic-row" key={element.key}>
                  <label><span>作业描述</span>
                    <input value={element.desc} maxLength={50} disabled={!canWrite}
                      onChange={(event) => update(element.key, { desc: event.target.value })} />
                  </label>
                  <label><span>类型</span>
                    <SelectMenu ariaLabel="周期作业类型" value={element.type}
                      options={[...new Set([
                        element.type,
                        ...motionStd.groups.flatMap((group) => [group.level1, ...group.subs.map((sub) => sub.level2)]),
                        ...THERBLIG_GROUPS.flatMap((group) => group.types),
                        '其他',
                      ])].filter((type): type is string => Boolean(type))
                        .map((type) => ({ value: type, label: type }))}
                      disabled={!canWrite}
                      onChange={(type) => update(element.key, {
                        type,
                        va_class: typeDefaultOf(type),
                        va_reason: '',
                      })}
                      triggerStyle={{ width: '100%' }} />
                  </label>
                  <label><span>单次时长(s)</span>
                    <input type="number" min={0.01} step={0.01} value={element.dur_s} disabled={!canWrite}
                      onChange={(event) => update(element.key, { dur_s: Number(event.target.value) })} />
                  </label>
                  <label><span>频次</span>
                    <input type="number" min={0.01} step={0.01} value={element.frequency_qty ?? 1} disabled={!canWrite}
                      onChange={(event) => update(element.key, { frequency_qty: Number(event.target.value) })} />
                  </label>
                  <label><span>单位</span>
                    <SelectMenu ariaLabel="周期作业频次单位" value={element.frequency_unit ?? 'piece'}
                      options={[{ value: 'piece', label: '件' }, { value: 'cycle', label: '循环' }]}
                      disabled={!canWrite}
                      onChange={(value) => update(element.key, { frequency_unit: value as Draft['frequency_unit'] })}
                      triggerStyle={{ width: '100%' }} />
                  </label>
                  {loaded.operationMode !== 'machine_only' && (
                    <label><span>手别</span>
                      <SelectMenu ariaLabel="周期作业手别" value={element.hand}
                        options={[
                          { value: 'L', label: '左手' },
                          { value: 'R', label: '右手' },
                          { value: 'B', label: '双手' },
                        ]}
                        disabled={!canWrite}
                        onChange={(value) => update(element.key, { hand: value as Draft['hand'] })}
                        triggerStyle={{ width: '100%' }} />
                    </label>
                  )}
                  <label><span>VA类别</span>
                    <output className="wb-periodic-value">{element.va_class}</output>
                  </label>
                  <label><span>评比</span>
                    <input type="number" min={0.01} step={0.01} value={element.rating} disabled={!canWrite}
                      onChange={(event) => update(element.key, { rating: Number(event.target.value), rated: 'hand' })} />
                  </label>
                  <label><span>宽放率(%)</span>
                    <input type="number" min={0} step={1} value={Math.round(element.allowance * 100)} disabled={!canWrite}
                      onChange={(event) => update(element.key, { allowance: Number(event.target.value) / 100, rated: 'hand' })} />
                  </label>
                  <strong className="wb-periodic-st">单件 {perPieceStd.toFixed(2)}s</strong>
                  {canWrite && <button type="button" className="btn sm ghost danger"
                    onClick={() => deleteElement(element.key)}>删除</button>}
                  {element.frequency_unit === 'cycle' && periodicAverageGoodQty <= 0
                    && <span className="muted">按循环计频需先标记有效循环</span>}
                </div>
              );
            })}
            {draft.every((element) => element.activity_kind !== 'periodic')
              && <p className="muted">尚无周期作业。例：整理包装箱 10s、每 10 件一次。</p>}
            </div>
            <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
              <span className="muted">周期作业 {draft.filter((element) => element.activity_kind === 'periodic').length} 项 · 单件分摊 {periodicStandardTotal.toFixed(2)}s</span>
              <button type="button" className="btn primary sm" onClick={() => setShowPeriodicModal(false)}>完成</button>
            </div>
        </div>
        </div>
      )}

      {/* 交付条：参数与提交动作集中于此，常驻底部 */}
      <div className="wb-actionbar no-print">
        <div className="wb-deliver">
          {canWrite && <span className="wb-ab-label">交付参数</span>}
          {canWrite && (
            <>
              {cycleObservations.length === 0 ? (
                <>
                  <label className="wb-ab-field">
                    <span>未标记循环样本数</span>
                    <input type="number" min={0} value={cycles}
                      title="仅在没有逐个标记观察循环时作为旧版样本数；不是视频中已标记的循环数量"
                      onChange={(e) => {
                        setCycles(Number(e.target.value));
                        if (currentDraftKey) setSampleParamsDraftKey(currentDraftKey);
                      }} />
                  </label>
                  <label className="wb-ab-field">
                    <span>CV</span>
                    <input type="number" step="0.01" value={cv} title="样本数与CV阈值按管理员发布的系统规则在服务端校验" onChange={(e) => {
                      setCv(Number(e.target.value));
                      if (currentDraftKey) setSampleParamsDraftKey(currentDraftKey);
                    }} />
                  </label>
                </>
              ) : (
                <span className="tag t-blue">
                  {sampleCountLabel}
                </span>
              )}
              <span className={`tag ${sampleStatusClass}`} title={samplePolicyState.status === 'unavailable' ? samplePolicyState.message : undefined}>
                {sampleStatusText}
              </span>
              {/* 新增动作要素的默认时长，不代表整个循环或视频片段时长 */}
              <label className="wb-ab-field" title="新增动作要素时预设的片段长度，不是循环时长；新增后可在时间线上拖动边界调整。">
                <span>新要素默认时长</span>
                <input aria-label="新增动作要素默认时长（秒）" type="number" step="0.1" min="0.1" max="60" value={newDurS} onChange={(e) => setNewDurS(Math.min(60, Math.max(0.1, Number(e.target.value) || 1)))} />
                <i className="wb-ab-unit">秒</i>
              </label>
              {/* 固定高度提示条：仅在有动态提示时显示（无提示时留空，保持高度不抖动） */}
              <div className="wb-hint-strip" title={abHint?.title ?? undefined}>
                {abHint && <em className={`wb-hint ${abHint.level}`}>{abHint.text}</em>}
              </div>
            </>
          )}
          {!canWrite && <span className="muted" style={{ fontSize: 12 }}>只读视图 · 可查看分解结果，无编辑权限</span>}
          <button type="button" className="btn sm" onClick={() => setShowPeriodicModal(true)}
            disabled={loaded.operationMode === 'machine_only'}
            title={loaded.operationMode === 'machine_only' ? '纯设备工位不记录人员周期作业' : '独立于观察循环的周期作业在此维护'}>
            周期作业 {draft.filter((element) => element.activity_kind === 'periodic').length} 项 · {periodicStandardTotal.toFixed(2)}s/件
          </button>
        </div>
        <div className="wb-ab-actions">
          {canWrite && (
            <button type="button" className="btn sm" onClick={saveDraftNow}
              disabled={!hasUnsavedLocalDraft || busy}
              title="立即把未提交的要素、循环划分及样本参数保存到此浏览器；不会提交到服务器">
              保存草稿
            </button>
          )}
          <span className={`wb-draft-status${draftSaveState === 'too-large' || draftSaveState === 'unavailable' ? ' failed' : ''}`}
            role="status"
            title="草稿按任务、工位、作业段和版本保存在当前浏览器；旧版本草稿不会被新版本覆盖。JSON 备份包含动作、循环和样本参数；点击「提交分解」后才写入服务器。">
            {draftSaveLabel}
          </span>
          <details className="wb-more">
            <summary className="btn sm ghost">草稿备份</summary>
            <div className="wb-more-menu">
              <p className="muted">JSON 包含动作、循环与样本参数；仅恢复到相同任务、工位、作业段和版本。</p>
              <button type="button" className="btn sm" onClick={exportDraftBackup}>下载 JSON 备份</button>
              <button type="button" className="btn sm" disabled={!canWrite || !taskId || !activeSegment}
                onClick={() => draftBackupFileRef.current?.click()}>导入 JSON 备份</button>
              <button type="button" className="btn sm ghost" onClick={exportDraftCsv}>导出 CSV</button>
              {previousDrafts.length > 0 && (
                <p className="muted">旧版本 v{previousDrafts.map((item) => item.stationVersion).join('、')} 已单独保留，并包含在 JSON 备份中。</p>
              )}
            </div>
          </details>
          {canWrite && (
            <>
              <button className="btn sm" disabled={busy || draft.length === 0} onClick={runValidate}>校验</button>
              <button className="btn sm ghost danger" disabled={busy || draft.length === 0} onClick={clearAll}
                title={`一键清空当前 ${draft.length} 条未提交草稿，重新开始（二次确认；已提交的版本不受影响）`}>
                清空{draft.length > 0 ? `（${draft.length}）` : ''}
              </button>
              <button className="btn primary sm"
                disabled={busy || draft.length === 0 || loaded.line === 'ai'}
                title={loaded.line === 'ai'
                  ? '当前是 AI 自动分解版本（A 线），人工内容不能提交到此版本。请先点「开始复测」新建 M 线版本。'
                  : undefined}
                onClick={submit}>
                {busy ? '提交中…' : loaded.line === 'ai' ? 'AI 版本不可提交' : '提交分解'}
              </button>
            </>
          )}
          {canRetest && (
            <details className="wb-more">
              <summary className="btn sm ghost">版本</summary>
              <div className="wb-more-menu">
                <button className="btn sm" onClick={startRetest}
                  title={committedElements.length === 0 ? '当前版本还没有要素，无需复测' : '把当前版本封存为只读，新建下一版本空白分解'}>开始复测</button>
                <button className="btn sm danger" onClick={cancelRetest} disabled={loaded.station.version <= 1}>作废复测</button>
                {effVersions.length >= 2 && (
                  <a className="btn sm" href={`#/diff/${encodeURIComponent(loaded.station.station_id)}/${effVersions[effVersions.length - 2].version}/${loaded.station.version}${taskQuery}`}
                    title={`与上一个有效版本（v${effVersions[effVersions.length - 2].version}）逐条比对：改了什么、CT 影响多少`}>
                    对比上一有效版本 v{effVersions[effVersions.length - 2].version}→v{loaded.station.version}
                  </a>
                )}
                <div className="muted">已封存：{sealed.map((v) => v.version).join('、') || '无'}</div>
                {sealed.map((v) => {
                  // 对比目标 = 下一个有效版本（跳过中间的空壳版本，避免"和空版本对比"）
                  const next = effVersions.find((e) => e.version > v.version);
                  const target = next?.version ?? v.version + 1;
                  return (
                    <a key={v.version} className="wb-vs-row" href={`#/diff/${encodeURIComponent(loaded.station.station_id)}/${v.version}/${target}${taskQuery}`}
                      title={`对比 v${v.version} 与后继有效版本 v${target} 的要素结构差异`}>
                      <span className="mono">v{v.version}</span>
                      <span className="muted">{v.element_count} 要素 / CT {v.ct}s</span>
                      <span className="rz-go">对比 →</span>
                    </a>
                  );
                })}
              </div>
            </details>
          )}
        </div>
      </div>

      <input ref={draftBackupFileRef} type="file" accept=".json,application/json" className="wb-draft-file-input"
        tabIndex={-1} aria-label="选择工作台 JSON 草稿备份"
        onChange={(e) => { void importDraftBackup(e.target.files?.[0]); }} />
      <input ref={fileRef} type="file" accept={VIDEO_ACCEPT} style={{ display: 'none' }} onChange={(e) => { pickVideo(e.target.files?.[0]); e.target.value = ''; }} />

      {/* 拖拽边界时的光标旁时间提示（position:fixed，不占布局；含吸附状态） */}
      {dragInfo && (
        <div className="wb-drag-tip" style={{ left: dragInfo.x + 14, top: dragInfo.y + 14 }}>
          {dragInfo.text}{dragInfo.snapMs != null && <b> · 已吸附</b>}
        </div>
      )}

      {showStationReuse && selectedElement && (
        <div
          className="modal-mask wb-station-reuse-mask"
          role="dialog"
          aria-modal="true"
          aria-labelledby="wb-station-reuse-title"
          onClick={() => setShowStationReuse(false)}
        >
          <div
            className="modal wb-station-reuse-modal"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setShowStationReuse(false);
            }}
          >
            <div className="wb-station-reuse-head">
              <div>
                <h3 id="wb-station-reuse-title">挑选本工位动作</h3>
                <span className="muted">当前目标：#{selectedElement.seq} · 共 {matchCandidates.length} 项</span>
              </div>
              <button type="button" className="btn sm ghost" onClick={() => setShowStationReuse(false)}>关闭</button>
            </div>
            <p className="muted wb-station-reuse-help">
              选择一项会替换当前要素的类型、描述和手别；候选按循环与编号排序，复用后「顺序复用下一项」会自动前进。
            </p>
            <label className="wb-station-reuse-search">
              <span>搜索动作、编号、循环或模板</span>
              <input
                autoFocus
                value={stationReuseSearch}
                onChange={(event) => setStationReuseSearch(event.target.value)}
                placeholder="输入动作描述或循环号…"
              />
            </label>
            <div className="wb-station-reuse-list">
              {filteredMatchCandidates.map((candidate) => (
                <button
                  type="button"
                  className="wb-station-reuse-option"
                  key={candidate.id}
                  onClick={() => reuseSingleCandidate(candidate)}
                  title={`复用 ${candidate.source} · ${candidate.actor_kind === 'machine' ? '设备' : `${candidate.hand}手`} · ${candidate.type}：${candidate.desc}`}
                >
                  <span className="wb-station-reuse-option-copy">
                    <strong>{candidate.type}：{candidate.desc}</strong>
                    <small>{candidate.source} · {candidate.actor_kind === 'machine' ? '设备' : `${candidate.hand}手`}</small>
                  </span>
                  <span className="wb-station-reuse-option-action">复用</span>
                </button>
              ))}
              {filteredMatchCandidates.length === 0 && (
                <div className="wb-station-reuse-empty">没有匹配动作；可清空搜索，或在当前要素中手动录入。</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 复用要素结构（跨循环 / 跨工位）：IE 现场同一动作结构反复出现，不必每次从零录 */}
      {showReuse && (
        <div className="modal-mask" onClick={() => setShowReuse(false)}>
          <div className="modal rz" onClick={(e) => e.stopPropagation()}>
            <h3>复用要素结构</h3>
            <p className="muted">此处复用上一版本或同线工位的整组结构。复用当前工作稿中的单条动作，请先选中要素并在右侧点「复用此项」；复制本视频完整循环，请展开下方循环面板，在目标循环行选择来源循环。</p>
            <div className="rz-mode">
              <label><input type="radio" checked={reuseMode === 'append'} onChange={() => setReuseMode('append')} />
                追加到播放头之后（保留现有 {draft.length} 条）
              </label>
              <label><input type="radio" checked={reuseMode === 'replace'} onChange={() => setReuseMode('replace')} />
                替换当前全部要素
              </label>
            </div>
            <div className="rz-mode">
              <label title="跨工位沿用原评比/宽放会掩盖真实差异；默认不复制，提交前按本工位重新评定">
                <input type="checkbox" checked={reuseCopyRating} onChange={(e) => setReuseCopyRating(e.target.checked)} />
                同时复制评比与宽放（默认关闭——复用后请按本工位重新评定）
              </label>
            </div>
            <div className="rz-list">
              <div className="rz-group-t">本工位历史版本（复测结构）</div>
              {prevVersions.length === 0 && <div className="muted" style={{ padding: '4px 2px' }}>暂无可复用历史版本</div>}
              {prevVersions.map((v) => (
                <button key={v.version} className="rz-row" disabled={reuseBusy}
                  onClick={() => void applyReuse({ kind: 'prev', version: v.version, count: v.element_count })}>
                  <span className="rz-name"><span className={`mono wb-ver-line ${v.line}`}>{v.line === 'ai' ? 'A' : 'M'}-{String(v.line_no).padStart(2, '0')}</span> <span className="tag t-gray">{v.is_sealed ? '封存' : '历史'}</span></span>
                  <span className="muted">{v.element_count} 要素 · CT {v.ct}s</span>
                  <span className="rz-go">复用 →</span>
                </button>
              ))}
              <div className="rz-group-t">同线其他工位（{siblings.length}）</div>
              {siblings.length === 0 && <div className="muted" style={{ padding: '4px 2px' }}>同线暂无其他有分解数据的工位</div>}
              {siblings.map((sb) => (
                <button key={sb.station_id} className="rz-row" disabled={reuseBusy}
                  onClick={() => void applyReuse({ kind: 'station', stationId: sb.station_id, name: sb.name })}>
                  <span className="rz-name">{sb.name} <span className="mono muted">{sb.station_code ?? sb.station_id}</span></span>
                  <span className="muted">{sb.element_count} 要素</span>
                  <span className="rz-go">复用 →</span>
                </button>
              ))}
            </div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setShowReuse(false)}>取消</button>
            </div>
          </div>
        </div>
      )}

      {/* 使时间段连续（v3.55，用户需求）：右键片段弹出小上下文菜单，把其起点对齐到相邻上一片段止点（止点不动） */}
      {contiguousTarget && (() => {
        const target = contiguousTarget.el;
        const sorted = draft.filter((element) => element.activity_kind !== 'periodic')
          .sort((a, b) => a.start_ms - b.start_ms);
        const idx = sorted.findIndex((d) => d.key === target.key);
        const prev = idx > 0 ? sorted[idx - 1] : null;
        const prevEnd = prev ? elEndMs(prev) : null;
        return (
          <>
            {/* 透明遮罩：点击任意处关闭（不拦截滚动/其它交互，仅关闭菜单） */}
            <div className="ctx-mask" onClick={() => setContiguousTarget(null)} />
            <div
              className="ctx-menu"
              style={{
                left: Math.min(contiguousTarget.x, window.innerWidth - 330),
                top: Math.min(contiguousTarget.y, window.innerHeight - 190),
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="ctx-title">使时间段连续</div>
              <div className="ctx-desc">把 <b>#{target.seq}</b> 起点对齐到上一片段止点（止点不变、时长缩短）</div>
              {prev ? (
                <div className="ctx-preview">
                  <div>上一片段 <b>#{prev.seq}</b> 止点：<span className="mono">{fmtTimecode(prevEnd!)}</span></div>
                  <div>本片段起点：<span className="mono">{fmtTimecode(target.start_ms)}</span> → <b className="mono">{fmtTimecode(prevEnd!)}</b></div>
                </div>
              ) : (
                <div className="ctx-desc muted">已是第一个片段，没有可对齐的上一个片段。</div>
              )}
              {prev && (
                <button className="btn primary ctx-btn" onClick={makeContiguous}>对齐到上一片段止点</button>
              )}
            </div>
          </>
        );
      })()}

      {/* 描述联想只取本工位当前工作稿中的要素，避免跨工位历史干扰。 */}
      <datalist id="wb-desc-hints">
        {descHints.map((h) => <option key={h} value={h} />)}
      </datalist>

      {/* 作业指导与快捷键：从顶栏直达，包含循环分解和周期作业操作步骤 */}
      {showHelp && (
        <div className="modal-mask" onClick={() => setShowHelp(false)}>
          <div className="modal shortcut-modal" onClick={(e) => e.stopPropagation()}>
            <h3>动作分解作业指导</h3>
            <section className="sc-video-guide" aria-labelledby="sc-video-guide-title">
              <h4 id="sc-video-guide-title">视频导入最佳实践｜先准备兼容格式，减少等待和播放失败</h4>
              <p className="sc-video-spec">
                <b>推荐规格：</b>MP4 容器 + H.264/AVC 视频编码 · 1920×1080 · 25 或 30 fps · 无需音轨。
                拍摄时固定机位、完整拍入双手和作业区域、光线充足，避免移动镜头和变焦。
              </p>
              <ol>
                <li><b>已经是推荐规格：</b>直接导入，无需预先转换；系统会先尝试原片播放和快速封装。</li>
                <li><b>大/长视频，或 HEVC/H.265、AVI/MKV 等格式：</b>为减少服务器等待并提高兼容性，优先在本地转换成推荐规格后再导入；保留原片备份。</li>
                <li><b>不确定格式是否合适：</b>先导出约 10 秒的代表性片段，按推荐规格转换并在系统里试播，确认画面正常后再处理完整视频。</li>
              </ol>
              <p className="sc-video-fallback">
                <b>系统回退路径：</b>原片播放 → 兼容时快速重封装 → 后台边转边播；若流播放失败，可先估算完整转码时间再决定服务器转码。
                对大文件或已遇到播放失败的视频，提前本地转换通常更稳妥。注意：<code>.mp4</code> 只是容器名，不能单凭扩展名判断编码。
              </p>
            </section>
            <p className="muted">先选择作业段；每段可独立载入视频、标记循环并分解动作。下面以单段连续分析 3 个循环为例；批量分段加工时，各段分别分解，工位 CT 按勾选纳入的段汇总，段间样本不合并。</p>
            <ol className="sc-flow">
              <li><b>选择作业段并载入视频</b><span>顶部可增加作业段、切换段名和作业方式；未载入视频时点击播放器中央入口选择文件，已载入后可用右上「更换视频」替换当前段。左右侧焊接等分批次加工，应分别选择对应段和视频，不能把不同视频时间轴的循环样本混在一起。</span></li>
              <li><b>标记循环 1 起点</b><span>播放到一遍作业真正开始的固定事件（例如开始取料），暂停并展开「作业循环划分与产量」，点击「标记第 1 个循环起点」。循环表示一遍完整重复作业，不等于一件产品。</span></li>
              <li><b>分解循环 1</b><span>按动作变化逐条记录：播放到动作边界按 <kbd>S</kbd> 分割，或用「新增要素」；选择动作类型、手别并填写描述。用时间线拖边界或 <kbd>I</kbd>/<kbd>O</kbd> 修正起止点。「新要素默认时长」只是新动作片段的初始长度，不是循环时长。</span></li>
              <li><b>标记循环 2</b><span>播放到下一遍作业的同一个起始事件，再点循环标记按钮。按钮会显示「结束循环 1，标记第 2 个起点」；系统自动以此处结束循环 1，并开始循环 2。循环 1 的动作草稿保留并按时间范围关联。</span></li>
              <li><b>复用循环 1</b><span>在循环 2 的设置行找到「复用本视频循环」，选择来源「循环 1」，即可把整组动作及相对时间复制到循环 2；若目标已有动作，确认后会替换。复制后核对动作边界和描述，只调整不同之处。只复用单项时，选中目标要素后用右侧「顺序复用下一项」或「复用此项」。</span></li>
              <li><b>继续循环 3+</b><span>到下一遍的相同起点再次点击循环按钮，自动结束循环 2 并开始循环 3。然后在循环 3 行选择「复用本视频循环」的来源（如循环 1），检查并修正变体动作；后续循环照此重复。复用后若选错来源，可在该循环行 30 秒内点「撤销复用」恢复覆盖前的动作要素。不要为异常或实际不同的动作强行复用。</span></li>
              <li><b>填产量与状态</b><span>每行「合格件数（件）」填写该段实际产出的合格件数；一循环生产 2 件就填 2。检查正常/变体/异常/未完成状态和「纳入实测 CT/CV」。异常、未完成默认排除；逐段标记后，纳入实测数按循环统计，不按件数统计。最后一循环默认到视频结尾，可在播放头结束末循环并修正止点。</span></li>
              <li><b>维护周期作业</b><span>点击底部交付栏「周期作业」→「新增周期作业」，填写描述、类型、单次时长、频次和单位（件/循环），并核对手别、评比、宽放及单件分摊。例：单次 ST 10 秒、每 10 件一次，分摊 1 秒/件。周期作业属于工位，不放进某个循环，也不计入循环实测时长；没有周期作业可不新增。</span></li>
              <li><b>保存并提交</b><span>草稿会自动保存在当前浏览器；离开前可点「保存草稿」。确认循环边界、件数、动作及周期作业后点「提交分解」。未填写周期作业只会提醒，不阻止提交；样本不足时按页面提示由有权限的负责人填写原因。</span></li>
            </ol>
            <div className="sc-tip">
              重复的单个动作可用 <kbd>D</kbd> 同上新增；整组循环优先用循环行里的「复用本视频循环」。任意操作记不得位置时按 <kbd>Ctrl</kbd>+<kbd>K</kbd> 打开<b>快捷工具箱</b>，输入名称即可搜索。输入框/下拉框聚焦时快捷键让位于编辑；按 <kbd>Esc</kbd> 或点击视频区域后可继续操作。
            </div>

            {/* 打点粒度示范（会审 P1：新手首次打点必然犹豫，帮助内给正反示例） */}
            <div className="sc-gran">
              <div className="sc-gran-motto">粒度口诀：<b>手一停，就打点</b>——眼睛盯着手，不盯着表</div>
              <div className="sc-gran-ask">
                拿不准先问自己三句：<b>① 手停了没有？② 东西交了没有？③ 性质变了没有？</b>
                三个里有一个答"是"，这里就该打一个点。判断依据是手上的动作，不是心里默秒。
              </div>
              <div className="sc-gran-cards">
                <div className="sc-gran-card">
                  <h5>移物类（取/运/放必须分开）</h5>
                  <div className="sc-gran-line ok"><span className="g-tag">正确</span>「握取螺丝」1s + 「移物到工件」1s + 「放手放置」0.8s → <b>3 个点</b></div>
                  <div className="sc-gran-line bad"><span className="g-tag">过粗</span>「取螺丝并装上」3s → 1 个点（ST 看不出浪费在哪）</div>
                  <div className="sc-gran-line bad"><span className="g-tag">过细</span>「伸手」0.3s + 「抓」0.2s + 「转身」0.3s → 6 个点（录到哭，改善也用不上）</div>
                </div>
                <div className="sc-gran-card">
                  <h5>寻找/选择类（犹豫/挑选/换手全是独立要素）</h5>
                  <div className="sc-gran-line ok"><span className="g-tag">正确</span>「寻找工具」0.4s + 「拿起对准」0.5s → <b>2 个点</b>（寻找单列才看得见）</div>
                  <div className="sc-gran-line bad"><span className="g-tag">过粗</span>「准备工具」0.9s → 1 个点（NVA 被藏进"准备"两个字里）</div>
                  <div className="sc-gran-line bad"><span className="g-tag">过细</span>「视线移动」0.1s + 「头转向」0.1s → 每 0.1s 一个点（小于帧步进，边界也稳不了）</div>
                </div>
                <div className="sc-gran-card">
                  <h5>持住 + 检查类（连续动作中间不停手）</h5>
                  <div className="sc-gran-line ok"><span className="g-tag">正确</span>「左手持住零件」2s + 「右手检查尺寸」0.6s + 「放手放回」0.5s → <b>3 个点</b></div>
                  <div className="sc-gran-line bad"><span className="g-tag">过粗</span>「一边扶着一边检」2.6s → 1 个点（持住全被吞掉）</div>
                  <div className="sc-gran-line bad"><span className="g-tag">过细</span>「持住」0.5s + 「还持着」0.5s + 「继续持」1s → 手根本没停，不该打点</div>
                </div>
              </div>
              <div className="sc-gran-mix">
                <b>两个最易错的二选一：</b>
                ① <b>装配 vs 定位</b>——零件"最终装上/拧紧"是装配；"先对准/半搭/预留"是定位；试装不拧紧算定位。
                ② <b>检查 vs 延迟</b>——自己动手量/看是检查；机器或别人干活你闲着是延迟（可避免/不可避免）。
                打点时犹豫的那几秒，本身可能就是寻找或延迟——犹豫处往往就是改善点。
                <br />
                <b>描述标准化（行业最佳实践）：</b>按「动素＋操作对象＋介词＋位置要素（＋动作行程）」写，如<b>握取 前横梁 于 物料箱（手腕）</b>——
                动词就是结构化描述区首位选的动作要素，填对象/位置/行程可一键生成；同构描述才能被检索、汇总、建立数据模型。
              </div>
              <div className="sc-gran-bar" aria-label="典型工位节奏示意">
                <span className="g-bar" style={{ width: '17%', background: 'var(--blue)' }}>移物 1s</span>
                <span className="g-bar" style={{ width: '7%', background: 'var(--red)' }}>寻找 0.4s</span>
                <span className="g-bar" style={{ width: '13%', background: 'var(--amber)' }}>定位 0.8s</span>
                <span className="g-bar" style={{ width: '50%', background: 'var(--teal)' }}>装配 3s</span>
                <span className="g-bar" style={{ width: '13%', background: 'var(--ink3)' }}>持住 2s</span>
              </div>
              <div className="sc-gran-count">
                <b>数量参照：</b>一个 60 秒节拍的工位，粗切完一般是 <b>10~12 个要素</b>（≈1.2s/要素）。不到 5 个大概率打粗了；超过 25 个大概率打细了——两种情况都回上方示例对照。
              </div>
              <div className="sc-gran-check">
                <b>提交前三步自检：</b>① 每个要素都能不看视频复述出"手在干什么"；② 时长都 ≥0.15s（低于此值先查是不是该和上一个要素合并）；③ 展开时间线扫一眼，有没有两个块叠在一起或中间裂个大空档。
                <em>反例警告：打得太细不会让分析更准，只会把 CT 虚高、把改善淹没在噪音里。</em>
              </div>
            </div>

            {/* 动作标准类型表（v3.16 公司动作分解标准：选类型的依据，类型决定默认 VA 类别） */}
            <div className="sc-therblig">
              <div className="sc-therblig-t">动作标准（《动作分解标准》+《VA/N-VA 判定表》）——打点选类型的依据（类型自动决定默认 VA 类别）</div>
              <div className="sc-therblig-cols">
                {(['VA', 'RNVA', 'NVA'] as const).map((va) => (
                  <div key={va} className={`sc-th-col ${va.toLowerCase()}`}>
                    <h5>{VA_CLASS_LABEL[va].short}<em>→ {VA_CLASS_LABEL[va].full.split('（')[0]}</em></h5>
                    <p>{VA_CLASS_LABEL[va].hint}</p>
                    <ul>{motionStd.entries.filter((e) => e.va === va).map((e) => <li key={e.type} title={`${e.desc}\n分界：起 ${e.sp} → 止 ${e.ep}`}>{e.type}</li>)}</ul>
                  </div>
                ))}
              </div>
              <div className="sc-therblig-note">
                检查器中动素类型居结构化描述区首位（=描述句首动词，如「拿取 后横梁 于 料箱 150（手腕）」），选后按标准格式生成字段、自动写入描述；行程用部位档（手臂类：手指/手腕/前臂/大臂/肩/躯干；目视类：眼/头/躯干；脚操作：腿/脚）标识——视频场景不逐条量距离，距离字段选填；转身记角度、弯腰记程度、走动记步数。
                插/压/推/拉 默认按工夹具记 RNVA，对象为装入产品的物料时请改判 VA（自动预填理由模板）。另有经典动素（旧数据兼容）与「其他」兜底。改判 VA 类别必须写理由——自动默认值不允许静默覆盖。各类型完整定义、描述格式、分界标准与行程标识方法详见「动作标准库」配置页与《动作标准与填写说明》文档。
              </div>
            </div>

            <div className="sc-grid">
              <div className="sc-group">
                <h4>播放</h4>
                <div className="sc-row"><span>播放 / 暂停<br /><i className="sc-sub">选中要素时 = 片段播放（默认单次：起点前 0.4s → 止点播完即停；控制栏「↻ 循环」开关可改循环；时间块聚焦时 Space 用于选中设备块用 Shift+Space 播放）</i></span><kbd>Space</kbd></div>
                <div className="sc-row"><span>遍历并选中人员 / 设备时间块</span><span><kbd>Tab</kbd> <kbd>Enter</kbd> <kbd>Space</kbd></span></div>
                <div className="sc-row"><span>穿梭三键（剪辑软件 JKL 惯例）<br /><i className="sc-sub">按住 L = 连续正放（播到片尾，不受片段止点拦截）、松开即停；K 暂停（帧对齐）；按住 J = 按帧回退倒放（速率随倍率，轻点退数帧，Shift+J = 一步 10 帧）</i></span><span><kbd>J</kbd> <kbd>K</kbd> <kbd>L</kbd></span></div>
                <div className="sc-row"><span>片段循环开关（与倍率同行）<br /><i className="sc-sub">默认关 = 单次播完即停；开 = 到止点回起点反复播，核对动作边界用</i></span><span className="muted mono">↻ 循环</span></div>
                <div className="sc-row"><span>取消选中（恢复全片）<br /><i className="sc-sub">Esc / 再点一次选中的块 / 视频上的片段浮标</i></span><kbd>Esc</kbd></div>
                <div className="sc-row"><span>减速 / 加速（0.25×–1×）</span><span><kbd>−</kbd> <kbd>+</kbd></span></div>
              </div>
              <div className="sc-group">
                <h4>帧级导航</h4>
                <div className="sc-row"><span>后退 / 前进一帧<br /><i className="sc-sub">按视频实测帧率：30fps≈33ms，60fps≈17ms</i></span><span><kbd>←</kbd> <kbd>→</kbd></span></div>
                <div className="sc-row"><span>微调 1/4 帧<br /><i className="sc-sub">浏览器 seek 精度内最细档，边界差几毫秒时用</i></span><span><kbd>Alt</kbd> + <kbd>←</kbd> <kbd>→</kbd></span></div>
                <div className="sc-row"><span>后退 / 前进 1 秒</span><span><kbd>⇧←</kbd> <kbd>⇧→</kbd></span></div>
                <div className="sc-row"><span>跳上一 / 下一要素边界</span><span><kbd>↑</kbd> <kbd>↓</kbd></span></div>
                <div className="sc-row"><span>时间线起点 / 末端</span><span><kbd>Home</kbd> <kbd>End</kbd></span></div>
              </div>
              <div className="sc-group">
                <h4>起止点精修（剪辑软件惯例）</h4>
                <div className="sc-row"><span>设起点 = 当前要素起点移到播放头<br /><i className="sc-sub">设备块获焦后可直接操作，不依赖检查器选中状态；←→逐帧对准后按 I</i></span><kbd>I</kbd></div>
                <div className="sc-row"><span>设止点 = 当前要素止点移到播放头<br /><i className="sc-sub">设备块获焦后可直接操作；循环边界仍会限制设备片段止点</i></span><kbd>O</kbd></div>
                <div className="sc-row"><span>起点 −/+ 1 帧（Shift = 10 帧）<br /><i className="sc-sub">边看边拧，焦点不离开画面；与 I/O 互补</i></span><span><kbd>,</kbd> <kbd>.</kbd></span></div>
                <div className="sc-row"><span>止点 −/+ 1 帧（Shift = 10 帧）</span><span><kbd>[</kbd> <kbd>]</kbd></span></div>
                <div className="sc-row"><span>完成·下一个 = 记录本条并跳到下一条<br /><i className="sc-sub">结构化描述区下方「✓ 完成·下一个」按钮同效；描述框内回车亦可</i></span><span><kbd>Ctrl</kbd>+<kbd>↵</kbd></span></div>
              </div>
              <div className="sc-group">
                <h4>快速记录</h4>
                <div className="sc-row"><span>快捷工具箱（全部操作一处唤起，输入即过滤）</span><span><kbd>Ctrl</kbd>+<kbd>K</kbd></span></div>
                <div className="sc-row"><span>动作要素检索（聚焦类型框直接输入：转身/转/zs 直达；整句录入自动归类）</span><span className="muted mono">type</span></div>
                <div className="sc-row"><span>播放头分割（自动定位要素）</span><kbd>S</kbd></div>
                <div className="sc-row"><span>新增要素<br /><i className="sc-sub">选中要素时插入到该要素之后（后面有空隙则按间隙收短，避免重叠）；未选中追加到末尾；编号按时间轴重排；初始时长按交付条「新要素默认时长」设定</i></span><kbd>N</kbd></div>
                <div className="sc-row"><span>同上新增<br /><i className="sc-sub">复制末要素类型/描述/工时参数，片段仍与止点拼接连续</i></span><kbd>D</kbd></div>
                <div className="sc-row"><span>对象继承预填<br /><i className="sc-sub">组合动作（拿取→放置、插→按…）自动带入上一要素的对象，位置等参数重填；不确定的组合（检查后返工/设备段）带「请确认」标注，改写即确认；新循环自动从空白开始</i></span><span className="muted">自动</span></div>
                <div className="sc-row"><span>选中要素手别 左/右/双<br /><i className="sc-sub">选定后新要素沿用此手别（默认双手），免逐条点选</i></span><span><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd></span></div>
                <div className="sc-row"><span>删除选中要素</span><kbd>Del</kbd></div>
              </div>
              <div className="sc-group">
                <h4>鼠标</h4>
                <div className="sc-row"><span>单击时间线要素块 = 选中并跳到片段起点（v3.48 联动，已加载视频时重复查看作业内容）<br /><i className="sc-sub">双击时间线（空白或要素块）= 定位播放头到点击位置——需要帧级精确定位时用双击</i></span><span className="muted mono">click / dblclick</span></div>
                <div className="sc-row"><span>单击要素块 = 选中（再点一次取消选中）</span><span className="muted mono">click</span></div>
                <div className="sc-row"><span>拖拽块左右边缘 = 粗调边界（12px 内磁吸相邻要素边界/播放头，参考线蓝亮即贴合）<br /><i className="sc-sub">拖拽只适合粗调：40px/s 刻度下 1 帧≈1.3px，鼠标不可能准——精修用 <kbd>,</kbd><kbd>.</kbd><kbd>[</kbd><kbd>]</kbd></i></span><span className="muted mono">drag</span></div>
                <div className="sc-row"><span>播放头分割（自动定位覆盖要素）</span><kbd>S</kbd></div>
                <div className="sc-row"><span>全屏工作台（再按一次退出）</span><kbd>F</kbd></div>
                <div className="sc-row"><span>取消选中 / 关闭本窗</span><kbd>Esc</kbd></div>
              </div>
            </div>
            <p className="muted" style={{ fontSize: 12, margin: '10px 0 0' }}>
              输入框聚焦时单键快捷键不接管（Ctrl+Enter 与 Esc 例外）；纯设备时间块聚焦时 Space 选择、Shift+Space 播放该片段，K 播放/暂停，方向键定位；无视频时全部导航与记录动作同样可用（基于时间线）。
              分割不打断播放——边看边打点是视频分解最省时的做法。
            </p>
          </div>
        </div>
      )}

      {/* 快捷工具箱（v3.20）：Ctrl+K / 顶栏工具箱按钮唤起 */}
      <Toolbox open={toolboxOpen} onClose={() => setToolboxOpen(false)} actions={toolActions} />
    </div>
  );
}
