export interface TimelineEditElement {
  key: string;
  seq: number;
  start_ms: number;
  dur_s: number;
  hand: string;
  actor_kind?: 'person' | 'machine';
  cycle_id?: string;
  activity_kind?: string;
  machine_start_ms?: number;
  machine_end_ms?: number;
}

export interface MachineDescriptionElement {
  key: string;
  seq: number;
  start_ms: number;
  activity_kind?: string;
  actor_kind?: 'person' | 'machine';
  desc?: string;
  machine_enabled?: boolean;
  machine_desc?: string;
}

export function previousMachineDescription(
  elements: readonly MachineDescriptionElement[],
  selectedKey: string,
): string {
  const ordered = [...elements]
    .filter((element) => element.activity_kind !== 'periodic')
    .sort((a, b) => a.start_ms - b.start_ms || a.seq - b.seq);
  const selectedIndex = ordered.findIndex((element) => element.key === selectedKey);
  if (selectedIndex < 0) return '';

  for (let index = selectedIndex - 1; index >= 0; index -= 1) {
    const element = ordered[index];
    const description = element.actor_kind === 'machine'
      ? element.desc?.trim()
      : element.machine_enabled ? element.machine_desc?.trim() : '';
    if (description) return description;
  }
  return '';
}

export interface RippleShift<T> {
  before: T;
  afterStartMs: number;
}

const durationToGrid = (seconds: number, gridMs: number) =>
  Math.round(Math.round(seconds * 1000 / gridMs) * gridMs) / 1000;

const endMs = (element: TimelineEditElement) =>
  Math.round(element.start_ms + durationToGrid(element.dur_s, 10) * 1000);

const isCycleAction = (element: TimelineEditElement) =>
  element.activity_kind !== 'periodic' && element.actor_kind !== 'machine';

const machineIntervalMatchesAction = (element: TimelineEditElement) =>
  element.actor_kind !== 'machine'
  && Number.isFinite(element.machine_start_ms)
  && Number(element.machine_start_ms) === element.start_ms
  && Number.isFinite(element.machine_end_ms)
  && Number(element.machine_end_ms) === endMs(element);

export function syncMachineIntervalWithActionEdit<T extends TimelineEditElement>(
  before: T,
  after: T,
): T {
  if (!machineIntervalMatchesAction(before)) return after;
  return {
    ...after,
    machine_start_ms: after.start_ms,
    machine_end_ms: endMs(after),
  };
}

export function shiftMachineIntervalForStartChange<T extends TimelineEditElement>(
  element: T,
  deltaMs: number,
): T {
  if (!deltaMs || element.actor_kind === 'machine') return element;
  return {
    ...element,
    machine_start_ms: Number.isFinite(element.machine_start_ms)
      ? Number(element.machine_start_ms) + deltaMs
      : element.machine_start_ms,
    machine_end_ms: Number.isFinite(element.machine_end_ms)
      ? Number(element.machine_end_ms) + deltaMs
      : element.machine_end_ms,
  };
}

export function shiftMachineIntervalsForMovedElements<T extends TimelineEditElement>(
  before: T[],
  after: T[],
): T[] {
  const previousByKey = new Map(before.map((element) => [element.key, element]));
  return after.map((element) => {
    const previous = previousByKey.get(element.key);
    return previous
      ? shiftMachineIntervalForStartChange(element, element.start_ms - previous.start_ms)
      : element;
  });
}

export function rippleResizeEnd<T extends TimelineEditElement>(
  elements: T[],
  key: string,
  requestedEndMs: number,
  minimumDurationMs: number,
  cycleEndMs?: number,
  gridMs = 10,
): {
  elements: T[];
  actualEndMs: number;
  shiftedCount: number;
  machineIntervalSynced: boolean;
  cycleEndClamped: boolean;
  clamped: boolean;
} | null {
  const index = elements.findIndex((element) => element.key === key);
  if (index < 0 || !Number.isFinite(requestedEndMs)) return null;
  const current = elements[index];
  if (!isCycleAction(current)) return null;

  const oldEndMs = endMs(current);
  const machineIntervalAligned = machineIntervalMatchesAction(current);
  const minDuration = Math.max(gridMs, Math.ceil(minimumDurationMs / gridMs) * gridMs);
  const requestedDurationMs = Math.max(
    minDuration,
    Math.round((requestedEndMs - current.start_ms) / gridMs) * gridMs,
  );
  const requestedActualEndMs = current.start_ms + requestedDurationMs;
  let deltaMs = requestedActualEndMs - oldEndMs;
  let cycleEndClamped = false;
  const following = elements.filter((element) => element.key !== key
    && isCycleAction(element)
    && element.cycle_id === current.cycle_id
    && element.start_ms >= oldEndMs);

  if (deltaMs > 0 && typeof cycleEndMs === 'number' && Number.isFinite(cycleEndMs)) {
    const latestFollowingEndMs = following.reduce(
      (latest, element) => Math.max(latest, endMs(element)),
      oldEndMs,
    );
    const availableMs = Math.max(0, cycleEndMs - latestFollowingEndMs);
    const maximumDeltaMs = Math.floor(availableMs / gridMs) * gridMs;
    if (deltaMs > maximumDeltaMs) {
      deltaMs = maximumDeltaMs;
      cycleEndClamped = true;
    }
  }

  const actualEndMs = oldEndMs + deltaMs;
  const durationMs = actualEndMs - current.start_ms;
  const followingKeys = new Set(following.map((element) => element.key));
  const nextElements = elements.map((element) => {
    if (element.key === key) {
      return {
        ...element,
        dur_s: durationToGrid(durationMs / 1000, gridMs),
        ...(machineIntervalAligned ? { machine_end_ms: actualEndMs } : {}),
      };
    }
    if (deltaMs !== 0 && followingKeys.has(element.key)) {
      return { ...element, start_ms: element.start_ms + deltaMs };
    }
    return element;
  });

  return {
    elements: nextElements,
    actualEndMs,
    shiftedCount: deltaMs === 0 ? 0 : following.length,
    machineIntervalSynced: machineIntervalAligned && deltaMs !== 0,
    cycleEndClamped,
    clamped: actualEndMs !== Math.round(requestedEndMs),
  };
}

export function rippleInsert<T extends TimelineEditElement>(
  elements: T[],
  anchorKey: string,
  inserted: T,
  cycleEndMs?: number,
  includeMachineActions = false,
): { elements: T[]; shiftedCount: number } | null {
  const anchor = elements.find((element) => element.key === anchorKey);
  const isInsertAction = (element: T) => isCycleAction(element)
    || (includeMachineActions && element.activity_kind !== 'periodic' && element.actor_kind === 'machine');
  if (!anchor || !isInsertAction(anchor)) return null;
  const insertAtMs = endMs(anchor);
  const deltaMs = endMs(inserted) - inserted.start_ms;
  if (deltaMs <= 0) return null;

  const shifted = elements.map((element) => {
    if (element.key === anchorKey || !isInsertAction(element)
      || element.cycle_id !== anchor.cycle_id || element.start_ms < insertAtMs) {
      return element;
    }
    return { ...element, start_ms: element.start_ms + deltaMs };
  });
  const result = [...shifted, inserted];
  if (cycleEndMs != null && result.some((element) =>
    isInsertAction(element) && element.cycle_id === anchor.cycle_id && endMs(element) > cycleEndMs)) {
    return null;
  }
  return {
    elements: result,
    shiftedCount: shifted.filter((element, index) => element !== elements[index]).length,
  };
}

export function rippleDelete<T extends TimelineEditElement>(
  elements: T[],
  key: string,
): { elements: T[]; shifted: RippleShift<T>[] } | null {
  const deleted = elements.find((element) => element.key === key);
  if (!deleted) return null;
  if (!isCycleAction(deleted)) {
    return { elements: elements.filter((element) => element.key !== key), shifted: [] };
  }
  const deleteEndMs = endMs(deleted);
  const deltaMs = deleteEndMs - deleted.start_ms;
  const shifted: RippleShift<T>[] = [];
  const result = elements
    .filter((element) => element.key !== key)
    .map((element) => {
      if (!isCycleAction(element) || element.cycle_id !== deleted.cycle_id
        || element.start_ms < deleteEndMs) return element;
      const afterStartMs = element.start_ms - deltaMs;
      shifted.push({ before: element, afterStartMs });
      return { ...element, start_ms: afterStartMs };
    });
  return { elements: result, shifted };
}
