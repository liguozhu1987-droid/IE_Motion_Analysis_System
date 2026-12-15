export interface WorkbenchKeyboardHandlers {
  keydown: (event: KeyboardEvent) => void;
  keyup: (event: KeyboardEvent) => void;
}

interface TimelineBlockTarget {
  closest: (selector: string) => { getAttribute: (name: string) => string | null } | null;
}

export function focusedMachineTimelineKey(target: TimelineBlockTarget | null): string | null {
  const key = target?.closest('[data-wb-machine-element-key]')?.getAttribute('data-wb-machine-element-key');
  return key?.trim() || null;
}

export function resolveTimelineEditKey(selectedKey: string | null, focusedMachineKey: string | null): string | null {
  return focusedMachineKey ?? selectedKey;
}

export function shouldYieldSpaceToTimelineBlock(
  key: string,
  target: Pick<HTMLElement, 'closest'> | null,
): boolean {
  return key === ' ' && Boolean(target?.closest('[data-wb-timeline-block]'));
}

export function attachWorkbenchKeyboardHandlers(
  target: EventTarget,
  handlersRef: { current: WorkbenchKeyboardHandlers },
): () => void {
  const onKeyDown = (event: Event) => handlersRef.current.keydown(event as KeyboardEvent);
  const onKeyUp = (event: Event) => handlersRef.current.keyup(event as KeyboardEvent);
  target.addEventListener('keydown', onKeyDown);
  target.addEventListener('keyup', onKeyUp);
  return () => {
    target.removeEventListener('keydown', onKeyDown);
    target.removeEventListener('keyup', onKeyUp);
  };
}
