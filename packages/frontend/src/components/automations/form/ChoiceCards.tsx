import { useId } from 'react';

export interface ChoiceCard<T extends string> {
  value: T;
  label: string;
  /** Why it cannot be chosen, said under it. */
  reason: string | null;
}

/** One of a few, each a card with a radio; one that cannot be chosen says why before it is pressed. */
export default function ChoiceCards<T extends string>({ legend, options, value, onChange, error }: {
  legend: string;
  options: ChoiceCard<T>[];
  value: T;
  onChange: (value: T) => void;
  error?: string;
}) {
  const name = useId();
  return (
    <fieldset className="automation-choices">
      <legend>{legend}</legend>
      {options.map((option) => (
        <label key={option.value} className="automation-check">
          <input
            type="radio"
            name={name}
            checked={value === option.value}
            disabled={option.reason !== null && value !== option.value}
            aria-describedby={option.reason !== null ? `${name}${option.value}` : undefined}
            onChange={() => onChange(option.value)}
          />
          <span>
            <span>{option.label}</span>
            {option.reason !== null && <span id={`${name}${option.value}`} className="automation-meta">{option.reason}</span>}
          </span>
        </label>
      ))}
      {error && <p className="automation-error" role="alert">{error}</p>}
    </fieldset>
  );
}
