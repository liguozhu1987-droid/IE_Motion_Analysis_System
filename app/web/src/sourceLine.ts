export type SourceLine = 'manual' | 'ai_assisted';

export interface SourceLineElement {
  source?: string | null;
}

/** Choose the populated source line, preferring the current BOL version when both exist. */
export function defaultSourceLine(
  elements: SourceLineElement[],
  versionLine?: string | null,
): SourceLine {
  const hasAi = elements.some((element) => element.source === 'ai_assisted');
  const hasManual = elements.some((element) => element.source !== 'ai_assisted');
  if (hasAi && hasManual) return versionLine === 'ai' ? 'ai_assisted' : 'manual';
  if (hasAi) return 'ai_assisted';
  if (hasManual) return 'manual';
  return 'ai_assisted';
}
