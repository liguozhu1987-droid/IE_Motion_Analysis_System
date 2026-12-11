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

  return (
    <>
      <button
        id={triggerId}
        type="button"
        className={`lbp-column-filter-trigger${selectedValues.size > 0 ? ' is-active' : ''}`}
        popoverTarget={popoverId}
        aria-label={`按${label}筛选${selectedValues.size > 0 ? `，已选 ${selectedValues.size} 项` : ''}`}
        title={`按${label}筛选`}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2.5 3.5h11L9.3 8.2v4.1l-2.6 1.2V8.2L2.5 3.5Z" />
        </svg>
        {selectedValues.size > 0 && (
          <span className="lbp-column-filter-badge" aria-hidden="true">{selectedValues.size}</span>
        )}
      </button>
      <search
        id={popoverId}
        popover="auto"
        className="lbp-column-filter-popover"
        aria-labelledby={triggerId}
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
      </search>
    </>
  );
}
