export interface WorkbenchKeyboardHandlers {
  keydown: (event: KeyboardEvent) => void;
  keyup: (event: KeyboardEvent) => void;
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
