export function getOverlayPortalTarget(trigger: Element | null): Element {
  if (!trigger) return document.body;

  const dialog = trigger.closest('dialog[open]');
  if (dialog) return dialog;

  const popover = 'popover' in trigger
    ? trigger.closest<HTMLElement>('[popover]:popover-open')
    : null;
  if (popover) return popover;

  const fullscreenElement = document.fullscreenElement;
  return fullscreenElement?.contains(trigger) ? fullscreenElement : document.body;
}
