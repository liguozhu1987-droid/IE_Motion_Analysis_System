import type { Candidate } from './types';

const MIN_OVERLAP_RATIO = 0.5;

export function reuseMotionTypesForHandCandidates(
  handCandidates: readonly Candidate[],
  motionCandidates: readonly Candidate[],
): { candidates: Candidate[]; matchedCount: number } {
  let matchedCount = 0;
  const candidates = handCandidates.map((handCandidate) => {
    const duration = handCandidate.end_ms - handCandidate.start_ms;
    let bestOverlap = 0;
    let bestType: string | null = null;
    let ambiguous = false;

    for (const motionCandidate of motionCandidates) {
      const overlap = Math.max(
        0,
        Math.min(handCandidate.end_ms, motionCandidate.end_ms)
          - Math.max(handCandidate.start_ms, motionCandidate.start_ms),
      );
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestType = motionCandidate.type;
        ambiguous = false;
      } else if (overlap > 0 && overlap === bestOverlap && motionCandidate.type !== bestType) {
        ambiguous = true;
      }
    }

    if (duration > 0 && bestType && !ambiguous && bestOverlap / duration >= MIN_OVERLAP_RATIO) {
      matchedCount += 1;
      return { ...handCandidate, type: bestType };
    }

    const reason = '未匹配到覆盖至少一半区间的运动分类，作业类型保留“其他”';
    return {
      ...handCandidate,
      type: '其他',
      reason: handCandidate.reason ? `${handCandidate.reason}；${reason}` : reason,
    };
  });

  return { candidates, matchedCount };
}
