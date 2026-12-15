export interface StoredWorkbenchDraft<TElement, TCycle> {
  v: 1;
  stationVersion: number;
  savedAt: string;
  elements: TElement[];
  cycles: number;
  cv: number;
  cycle_observations?: TCycle[];
  sample_override_reason?: string;
}

export interface WorkbenchDraftContext {
  taskId: string;
  stationId: string;
  segmentId?: string;
}

export interface WorkbenchDraftBackup<TElement, TCycle> {
  format: 'ie-motion-analysis-workbench-draft';
  v: 1;
  taskId: string;
  stationId: string;
  segmentId: string | null;
  segmentName: string;
  exportedAt: string;
  draft: StoredWorkbenchDraft<TElement, TCycle>;
  previousVersions: StoredWorkbenchDraft<TElement, TCycle>[];
}

export type DraftWriteResult = 'saved' | 'too-large' | 'unavailable';
export type DraftBackupParseResult<TElement, TCycle> =
  | { ok: true; backup: WorkbenchDraftBackup<TElement, TCycle> }
  | { ok: false; reason: 'too-large' | 'invalid-json' | 'invalid-format' | 'invalid-data' };
export type DraftBackupCompatibility =
  | { ok: true }
  | { ok: false; reason: 'context-mismatch' | 'version-mismatch' };

interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const LEGACY_PREFIX = 'ie-wb-draft:';
const VERSIONED_PREFIX = 'ie-wb-draft:v2:';
const MAX_DRAFT_LENGTH = 900_000;
const MAX_BACKUP_LENGTH = 10_000_000;

function contextParts(context: WorkbenchDraftContext): string {
  return [
    encodeURIComponent(context.taskId),
    encodeURIComponent(context.stationId),
    encodeURIComponent(context.segmentId ?? ''),
  ].join(':');
}

function versionedKey(context: WorkbenchDraftContext, stationVersion: number): string {
  return `${VERSIONED_PREFIX}${contextParts(context)}:v${stationVersion}`;
}

function legacyKey(context: WorkbenchDraftContext): string {
  return `${LEGACY_PREFIX}${encodeURIComponent(context.taskId)}:${context.stationId}`
    + (context.segmentId ? `:segment:${context.segmentId}` : '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDraftElement(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const optionalStrings = ['cycle_id', 'cycle_action_key', 'template_element_id', 'machine_desc'];
  const optionalNumbers = ['frequency_qty', 'machine_start_ms', 'machine_end_ms'];
  return typeof value.key === 'string'
    && Number.isFinite(value.seq)
    && Number.isFinite(value.start_ms)
    && Number.isFinite(value.dur_s)
    && (value.hand === 'L' || value.hand === 'R' || value.hand === 'B')
    && typeof value.type === 'string'
    && typeof value.desc === 'string'
    && typeof value.va_class === 'string'
    && typeof value.va_reason === 'string'
    && Number.isFinite(value.outlier_flag)
    && typeof value.outlier_reason === 'string'
    && Number.isFinite(value.rating)
    && Number.isFinite(value.allowance)
    && (value.actor_kind === undefined || value.actor_kind === 'person' || value.actor_kind === 'machine')
    && (value.source === undefined || value.source === 'manual' || value.source === 'ai_assisted')
    && (value.activity_kind === undefined || value.activity_kind === 'cycle' || value.activity_kind === 'periodic')
    && (value.frequency_unit === undefined || value.frequency_unit === 'piece' || value.frequency_unit === 'cycle')
    && (value.wait_mode === undefined || value.wait_mode === 'must_attend' || value.wait_mode === 'free_to_leave')
    && (value.rated === undefined || value.rated === 'batch' || value.rated === 'hand')
    && (value.machine_enabled === undefined || typeof value.machine_enabled === 'boolean')
    && optionalStrings.every((key) => value[key] === undefined || typeof value[key] === 'string')
    && optionalNumbers.every((key) => value[key] === undefined || Number.isFinite(value[key]));
}

function isCycleObservation(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return typeof value.cycle_id === 'string'
    && Number.isFinite(value.cycle_no)
    && Number.isFinite(value.good_qty)
    && Number.isFinite(value.start_ms)
    && Number.isFinite(value.end_ms)
    && ['normal', 'abnormal', 'incomplete', 'variant'].includes(String(value.status))
    && typeof value.include_in_stats === 'boolean'
    && typeof value.reason === 'string'
    && (value.cycle_template_id === undefined || typeof value.cycle_template_id === 'string')
    && (value.template_name === undefined || typeof value.template_name === 'string')
    && (value.template_kind === undefined || value.template_kind === 'normal' || value.template_kind === 'variant')
    && (value.segment_id === undefined || typeof value.segment_id === 'string');
}

function asStoredDraft<TElement, TCycle>(value: unknown): StoredWorkbenchDraft<TElement, TCycle> | null {
  if (!isRecord(value)
    || value.v !== 1
    || !Number.isInteger(value.stationVersion)
    || Number(value.stationVersion) < 1
    || typeof value.savedAt !== 'string'
    || !Number.isFinite(Date.parse(value.savedAt))
    || !Array.isArray(value.elements)
    || !value.elements.every(isDraftElement)
    || !Number.isFinite(value.cycles)
    || Number(value.cycles) < 1
    || !Number.isFinite(value.cv)
    || Number(value.cv) < 0
    || (value.cycle_observations !== undefined
      && (!Array.isArray(value.cycle_observations) || !value.cycle_observations.every(isCycleObservation)))
    || (value.sample_override_reason !== undefined && typeof value.sample_override_reason !== 'string')) {
    return null;
  }
  return value as unknown as StoredWorkbenchDraft<TElement, TCycle>;
}

function readDraftAt<TElement, TCycle>(
  storage: StorageLike,
  key: string,
): StoredWorkbenchDraft<TElement, TCycle> | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    return asStoredDraft<TElement, TCycle>(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function readWorkbenchDraft<TElement, TCycle>(
  storage: StorageLike,
  context: WorkbenchDraftContext,
  stationVersion: number,
): StoredWorkbenchDraft<TElement, TCycle> | null {
  const current = readDraftAt<TElement, TCycle>(storage, versionedKey(context, stationVersion));
  if (current) return current;
  const legacy = readDraftAt<TElement, TCycle>(storage, legacyKey(context));
  return legacy?.stationVersion === stationVersion ? legacy : null;
}

export function listPreviousWorkbenchDrafts<TElement, TCycle>(
  storage: StorageLike,
  context: WorkbenchDraftContext,
  stationVersion: number,
): StoredWorkbenchDraft<TElement, TCycle>[] {
  const prefix = `${VERSIONED_PREFIX}${contextParts(context)}:v`;
  const drafts = new Map<number, StoredWorkbenchDraft<TElement, TCycle>>();
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key || !key.startsWith(prefix)) continue;
      const draft = readDraftAt<TElement, TCycle>(storage, key);
      if (draft && draft.stationVersion !== stationVersion) drafts.set(draft.stationVersion, draft);
    }
    const legacy = readDraftAt<TElement, TCycle>(storage, legacyKey(context));
    if (legacy && legacy.stationVersion !== stationVersion && !drafts.has(legacy.stationVersion)) {
      drafts.set(legacy.stationVersion, legacy);
    }
  } catch {
    return [...drafts.values()].sort((a, b) => b.stationVersion - a.stationVersion);
  }
  return [...drafts.values()].sort((a, b) => b.stationVersion - a.stationVersion);
}

export function writeWorkbenchDraft<TElement, TCycle>(
  storage: StorageLike,
  context: WorkbenchDraftContext,
  payload: StoredWorkbenchDraft<TElement, TCycle>,
): DraftWriteResult {
  try {
    const serialized = JSON.stringify(payload);
    if (serialized.length > MAX_DRAFT_LENGTH) return 'too-large';
    storage.setItem(versionedKey(context, payload.stationVersion), serialized);
    const legacy = readDraftAt<TElement, TCycle>(storage, legacyKey(context));
    if (legacy?.stationVersion === payload.stationVersion) {
      try {
        storage.removeItem(legacyKey(context));
      } catch {
        // The versioned copy is saved; retaining the duplicate does not risk data loss.
      }
    }
    return 'saved';
  } catch {
    return 'unavailable';
  }
}

export function clearWorkbenchDraft(
  storage: StorageLike,
  context: WorkbenchDraftContext,
  stationVersion: number,
): boolean {
  try {
    storage.removeItem(versionedKey(context, stationVersion));
    const legacy = readDraftAt<unknown, unknown>(storage, legacyKey(context));
    if (legacy?.stationVersion === stationVersion) storage.removeItem(legacyKey(context));
    return true;
  } catch {
    return false;
  }
}

export function createWorkbenchDraftBackup<TElement, TCycle>(
  context: WorkbenchDraftContext,
  segmentName: string,
  draft: StoredWorkbenchDraft<TElement, TCycle>,
  previousVersions: StoredWorkbenchDraft<TElement, TCycle>[],
): WorkbenchDraftBackup<TElement, TCycle> {
  return {
    format: 'ie-motion-analysis-workbench-draft',
    v: 1,
    taskId: context.taskId,
    stationId: context.stationId,
    segmentId: context.segmentId ?? null,
    segmentName,
    exportedAt: new Date().toISOString(),
    draft,
    previousVersions,
  };
}

export function checkWorkbenchDraftBackupCompatibility(
  backup: WorkbenchDraftBackup<unknown, unknown>,
  context: WorkbenchDraftContext,
  stationVersion: number,
): DraftBackupCompatibility {
  if (backup.taskId !== context.taskId
    || backup.stationId !== context.stationId
    || backup.segmentId !== (context.segmentId ?? null)) {
    return { ok: false, reason: 'context-mismatch' };
  }
  if (backup.draft.stationVersion !== stationVersion) return { ok: false, reason: 'version-mismatch' };
  return { ok: true };
}

export function parseWorkbenchDraftBackup<TElement, TCycle>(
  raw: string,
): DraftBackupParseResult<TElement, TCycle> {
  if (raw.length > MAX_BACKUP_LENGTH) return { ok: false, reason: 'too-large' };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'invalid-json' };
  }
  if (!isRecord(value)
    || value.format !== 'ie-motion-analysis-workbench-draft'
    || value.v !== 1) {
    return { ok: false, reason: 'invalid-format' };
  }
  const draft = asStoredDraft<TElement, TCycle>(value.draft);
  if (typeof value.taskId !== 'string'
    || typeof value.stationId !== 'string'
    || (value.segmentId !== null && typeof value.segmentId !== 'string')
    || typeof value.segmentName !== 'string'
    || typeof value.exportedAt !== 'string'
    || !Number.isFinite(Date.parse(value.exportedAt))
    || !draft
    || !Array.isArray(value.previousVersions)) {
    return { ok: false, reason: 'invalid-data' };
  }
  const previousVersions = value.previousVersions
    .map((item) => asStoredDraft<TElement, TCycle>(item));
  if (previousVersions.some((item) => item === null)) return { ok: false, reason: 'invalid-data' };
  return {
    ok: true,
    backup: {
      format: 'ie-motion-analysis-workbench-draft',
      v: 1,
      taskId: value.taskId,
      stationId: value.stationId,
      segmentId: value.segmentId,
      segmentName: value.segmentName,
      exportedAt: value.exportedAt,
      draft,
      previousVersions: previousVersions as StoredWorkbenchDraft<TElement, TCycle>[],
    },
  };
}
