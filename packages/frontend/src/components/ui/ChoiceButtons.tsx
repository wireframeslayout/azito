export interface ChoiceOption {
  id: string;
  label: string;
  recommended?: boolean;
}

interface ChoiceButtonsProps {
  options: ChoiceOption[];
  /** Null: nothing is chosen. */
  value: string | null;
  onChange: (id: string | null) => void;
  ariaLabel: string;
  /** Shown in the recommended option. */
  recommendedLabel: string;
  disabled?: boolean;
  renderLabel?: (label: string) => React.ReactNode;
  /** `data-press` of an option: for a caller that checks a click against what was pressed. */
  pressValue?: (id: string) => string;
  /** Marks the first option that answers the current missing part. */
  answerMissing?: boolean;
}

/**
 * One of a few answers, or none yet: pressing the chosen one takes the choice away. Unlike `SegmentedToggle`, which switches views
 * and always has one selected.
 */
export function ChoiceButtons({ options, value, onChange, ariaLabel, recommendedLabel, disabled = false, renderLabel, pressValue, answerMissing = false }: ChoiceButtonsProps) {
  return (
    <div role="group" aria-label={ariaLabel} className="choice-buttons">
      {options.map((option, index) => {
        const pressed = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            className="choice-button"
            aria-pressed={pressed}
            data-press={pressValue?.(option.id)}
            data-answer-missing={answerMissing && index === 0 ? '' : undefined}
            disabled={disabled}
            title={option.label}
            onClick={() => onChange(pressed ? null : option.id)}
          >
            {option.recommended && <span className="choice-button-recommended">{recommendedLabel}</span>}
            <span className="choice-button-label">{renderLabel ? renderLabel(option.label) : option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
