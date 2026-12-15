/** MediaPipe assumes mirrored selfie input; workstation footage normally needs left/right swapped. */
export const FLIP_HANDEDNESS = true;

export type PhysicalHand = 'L' | 'R';

export function mapHandednessLabel(
  label: unknown,
  flip = FLIP_HANDEDNESS,
): PhysicalHand | null {
  const normalized = typeof label === 'string' ? label.trim().toLowerCase() : '';
  if (normalized !== 'left' && normalized !== 'right') return null;

  const isLeft = normalized === 'left';
  return (flip ? !isLeft : isLeft) ? 'L' : 'R';
}
