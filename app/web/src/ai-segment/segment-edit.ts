export type SegmentBoundary = 'start' | 'end';

export interface SegmentRange {
  start_ms: number;
  end_ms: number;
}

export function nextCandidateId(ids: readonly string[]): string {
  const existing = new Set(ids.map((id) => id.toLowerCase()));
  const highest = ids.reduce((max, id) => {
    const match = /^c(\d+)$/i.exec(id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);

  let sequence = highest + 1;
  while (existing.has(`c${sequence}`)) sequence += 1;
  return `c${sequence}`;
}

export function normalizeSegmentBoundary(
  range: SegmentRange,
  edge: SegmentBoundary,
  requestedMs: number,
  durationMs: number,
  minimumDurationMs: number,
): SegmentRange {
  if (!Number.isFinite(requestedMs) || requestedMs < 0
    || !Number.isFinite(range.start_ms) || !Number.isFinite(range.end_ms)
    || range.end_ms - range.start_ms < minimumDurationMs) {
    throw new RangeError('Invalid segment boundary');
  }

  const videoEnd = durationMs > 0 ? durationMs : Number.MAX_SAFE_INTEGER;
  if (videoEnd < minimumDurationMs) throw new RangeError('Video is shorter than the minimum segment duration');

  if (edge === 'start') {
    return {
      start_ms: Math.max(0, Math.min(requestedMs, range.end_ms - minimumDurationMs, videoEnd - minimumDurationMs)),
      end_ms: range.end_ms,
    };
  }

  return {
    start_ms: range.start_ms,
    end_ms: Math.min(videoEnd, Math.max(requestedMs, range.start_ms + minimumDurationMs)),
  };
}

export function isValidManualSegmentRange(startMs: number, endMs: number, minimumDurationMs: number): boolean {
  return Number.isFinite(startMs) && Number.isFinite(endMs)
    && startMs >= 0 && endMs - startMs >= minimumDurationMs;
}

export function splitSegmentRangeAt(
  range: SegmentRange,
  splitMs: number,
  minimumDurationMs: number,
): { left: SegmentRange; right: SegmentRange } {
  const cut = Math.round(splitMs);
  if (!Number.isFinite(range.start_ms) || !Number.isFinite(range.end_ms)
    || !Number.isFinite(cut) || !Number.isFinite(minimumDurationMs)
    || range.start_ms < 0 || range.end_ms <= range.start_ms
    || minimumDurationMs <= 0
    || cut - range.start_ms < minimumDurationMs
    || range.end_ms - cut < minimumDurationMs) {
    throw new RangeError('Split point must leave both segments above the minimum duration');
  }

  return {
    left: { start_ms: range.start_ms, end_ms: cut },
    right: { start_ms: cut, end_ms: range.end_ms },
  };
}
