export interface TimelineEditElement {
  key: string;
  seq: number;
  start_ms: number;
  dur_s: number;
  hand: string;
  cycle_id?: string;
  activity_kind?: string;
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
  element.activity_kind !== 'periodic';

export function rollTimelineEnd<T extends TimelineEditElement>(
  elements: T[],
  key: string,
  requestedEndMs: number,
  minimumDurationMs: number,
  gridMs = 10,
): { elements: T[]; actualEndMs: number; rolledKey: string | null; clamped: boolean } | null {
  const index = elements.findIndex((element) => element.key === key);
  if (index < 0) return null;
  const current = elements[index];
  if (!isCycleAction(current)) return null;

  const peers = elements
    .filter((element) => isCycleAction(element)
      && element.cycle_id === current.cycle_id)
    .sort((a, b) => a.start_ms - b.start_ms || a.seq - b.seq);
  const oldEndMs = endMs(current);
  const next = peers.find((element) => element.key !== key && element.start_ms >= oldEndMs);
  const nextEndMs = next ? endMs(next) : null;
  const sharedBoundary = Boolean(next && next.start_ms === oldEndMs);
  const minDuration = Math.max(gridMs, Math.ceil(minimumDurationMs / gridMs) * gridMs);
  const minEndMs = current.start_ms + minDuration;
  const maxEndMs = sharedBoundary && nextEndMs != null
    ? nextEndMs - minDuration
    : Number.POSITIVE_INFINITY;
  const boundedEndMs = Math.max(minEndMs, Math.min(Math.round(requestedEndMs), maxEndMs));
  const durationMs = Math.max(gridMs, Math.round((boundedEndMs - current.start_ms) / gridMs) * gridMs);
  const actualEndMs = current.start_ms + durationMs;
  const nextElements = elements.map((element) => {
    if (element.key === key) {
      return { ...element, dur_s: durationToGrid(durationMs / 1000, gridMs) };
    }
    if (sharedBoundary && next && element.key === next.key && nextEndMs != null) {
      return {
        ...element,
        start_ms: actualEndMs,
        dur_s: durationToGrid((nextEndMs - actualEndMs) / 1000, gridMs),
      };
    }
    return element;
  });

  return {
    elements: nextElements,
    actualEndMs,
    rolledKey: sharedBoundary ? next?.key ?? null : null,
    clamped: actualEndMs !== Math.round(requestedEndMs),
  };
}

export function rippleInsert<T extends TimelineEditElement>(
  elements: T[],
  anchorKey: string,
  inserted: T,
  cycleEndMs?: number,
): { elements: T[]; shiftedCount: number } | null {
  const anchor = elements.find((element) => element.key === anchorKey);
  if (!anchor || !isCycleAction(anchor)) return null;
  const insertAtMs = endMs(anchor);
  const deltaMs = endMs(inserted) - inserted.start_ms;
  if (deltaMs <= 0) return null;

  const shifted = elements.map((element) => {
    if (element.key === anchorKey || !isCycleAction(element)
      || element.cycle_id !== anchor.cycle_id || element.start_ms < insertAtMs) {
      return element;
    }
    return { ...element, start_ms: element.start_ms + deltaMs };
  });
  const result = [...shifted, inserted];
  if (cycleEndMs != null && result.some((element) =>
    isCycleAction(element) && element.cycle_id === anchor.cycle_id && endMs(element) > cycleEndMs)) {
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
