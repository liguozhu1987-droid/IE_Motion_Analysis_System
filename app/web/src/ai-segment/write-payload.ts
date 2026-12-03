import type { Hand } from './types';

export interface SegmentWriteCandidate {
  id: string;
  start_ms: number;
  end_ms: number;
  hand: Hand;
  type: string;
  desc: string;
}

export interface SegmentWriteOverlap {
  hand: Hand;
  previousId: string;
  nextId: string;
  overlapMs: number;
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export function candidateDurationSeconds(candidate: Pick<SegmentWriteCandidate, 'start_ms' | 'end_ms'>): number {
  return Math.max(0.1, round2((candidate.end_ms - candidate.start_ms) / 1000));
}

export function findSameHandOverlaps(candidates: readonly SegmentWriteCandidate[]): SegmentWriteOverlap[] {
  const byHand = new Map<Hand, SegmentWriteCandidate[]>();
  for (const candidate of candidates) {
    const group = byHand.get(candidate.hand) ?? [];
    group.push(candidate);
    byHand.set(candidate.hand, group);
  }

  const overlaps: SegmentWriteOverlap[] = [];
  for (const [hand, group] of byHand) {
    const ordered = [...group].sort((a, b) => a.start_ms - b.start_ms);
    for (let i = 0; i < ordered.length - 1; i += 1) {
      const current = ordered[i];
      const next = ordered[i + 1];
      const end = Math.round(current.start_ms) + Math.round(candidateDurationSeconds(current) * 1000);
      const nextStart = Math.round(next.start_ms);
      if (end > nextStart) {
        overlaps.push({
          hand,
          previousId: current.id,
          nextId: next.id,
          overlapMs: end - nextStart,
        });
      }
    }
  }
  return overlaps;
}

export function buildAiSegmentElementPayload(
  candidates: readonly SegmentWriteCandidate[],
  typeDefaults: Record<string, string>,
) {
  return candidates.map((candidate, index) => ({
    seq: index + 1,
    start_ms: Math.round(candidate.start_ms),
    dur_s: candidateDurationSeconds(candidate),
    hand: candidate.hand,
    type: candidate.type,
    desc: candidate.desc.trim() || `AI 候选${candidate.id.slice(1)}`,
    va_class: typeDefaults[candidate.type] ?? 'RNVA',
    outlier_flag: 0,
    outlier_reason: '',
    rating: 1,
    allowance: 0.15,
    source: 'ai_assisted' as const,
  }));
}

export function resolveAiSegmentVideoId(
  videoFrom: 'local' | 'server' | null,
  serverFileName: string | null,
): string | null {
  return videoFrom === 'server' ? serverFileName : null;
}
