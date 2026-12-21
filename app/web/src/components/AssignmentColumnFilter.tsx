import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getOverlayPortalTarget } from './portalTarget';

export interface AssignmentFilterOption {
  value: string;
  label: string;
}

interface Props {
  id: string;
  label: string;
  options: readonly AssignmentFilterOption[];
  selectedValues: ReadonlySet<string>;
  onToggle: (value: string, checked: boolean) => void;
  onClear: () => void;
}

export default function AssignmentColumnFilter({
  id,
  label,
  options,
  selectedValues,
  onToggle,
  onClear,
}: Props) {
  const triggerId = `${id}-trigger`;
  const popoverId = `${id}-popover`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }

    const placePopover = () => {
      const trigger = triggerRef.current;
      const popover = popoverRef.current;
      if (!trigger || !popover) return;

      const anchor = trigger.getBoundingClientRect();
      const panel = popover.getBoundingClientRect();
      const gutter = 12;
      const gap = 4;
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = document.documentElement.clientHeight;
      const left = Math.max(gutter, Math.min(
        anchor.right - panel.width,
        viewportWidth - panel.width - gutter,
      ));
      const spaceBelow = viewportHeight - anchor.bottom - gap - gutter;
      const spaceAbove = anchor.top - gap - gutter;
      const top = panel.height <= spaceBelow
        ? anchor.bottom + gap
        : panel.height <= spaceAbove
          ? anchor.top - panel.height - gap
          : Math.max(gutter, Math.min(anchor.bottom + gap, viewportHeight - panel.height - gutter));
      const next = { top, left };

      setPosition((current) => current?.top === next.top && current.left === next.left ? current : next);
    };

    placePopover();
    window.addEventListener('resize', placePopover);
    window.addEventListener('scroll', placePopover, true);
    document.addEventListener('fullscreenchange', placePopover);
    return () => {
      window.removeEventListener('resize', placePopover);
      window.removeEventListener('scroll', placePopover, true);
      document.removeEventListener('fullscreenchange', placePopover);
    };
  }, [open, options.length, selectedValues.size]);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const overlayTarget = getOverlayPortalTarget(triggerRef.current);

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className={`lbp-column-filter-trigger${selectedValues.size > 0 ? ' is-active' : ''}`}
        aria-controls={popoverId}
        aria-expanded={open}
        aria-label={`按${label}筛选${selectedValues.size > 0 ? `，已选 ${selectedValues.size} 项` : ''}`}
        title={`按${label}筛选`}
        onClick={() => setOpen((current) => !current)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2.5 3.5h11L9.3 8.2v4.1l-2.6 1.2V8.2L2.5 3.5Z" />
        </svg>
        {selectedValues.size > 0 && (
          <span className="lbp-column-filter-badge" aria-hidden="true">{selectedValues.size}</span>
        )}
      </button>
      {open && createPortal(
        <div
          ref={popoverRef}
          id={popoverId}
          className="lbp-column-filter-popover"
          style={{
            top: position?.top ?? 0,
            left: position?.left ?? 0,
            visibility: position ? 'visible' : 'hidden',
          }}
        >
          <fieldset>
            <legend>按 {label} 筛选</legend>
            {options.length > 0 ? (
              <div className="lbp-column-filter-options">
                {options.map((option, index) => {
                  const optionId = `${popoverId}-option-${index}`;
                  return (
                    <label className="lbp-column-filter-option" htmlFor={optionId} key={option.value}>
                      <input
                        id={optionId}
                        name={popoverId}
                        type="checkbox"
                        value={option.value}
                        checked={selectedValues.has(option.value)}
                        onChange={(event) => onToggle(option.value, event.currentTarget.checked)}
                      />
                      <span>{option.label}</span>
                    </label>
                  );
                })}
              </div>
            ) : (
              <p className="lbp-column-filter-empty">当前没有可筛选的作业</p>
            )}
          </fieldset>
          <div className="lbp-column-filter-footer">
            <span role="status" aria-live="polite">
              {selectedValues.size > 0 ? `已选 ${selectedValues.size} 项` : '全部显示'} · 仅影响显示
            </span>
            <button type="button" className="btn ghost sm" disabled={selectedValues.size === 0} onClick={onClear}>
              清除
            </button>
          </div>
        </div>,
        overlayTarget,
      )}
    </>
  );
}
