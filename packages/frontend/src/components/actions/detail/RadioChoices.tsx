import { OptionList, type OptionListItem } from '../../transcript/OptionList';
import { pressValue } from '../../../hooks/usePressGuard';
import { revealUnusual } from '../../../lib/unusualCharacters';

export interface RadioChoice {
  value: string;
  label: string;
  description?: string;
  hint?: string;
}

interface RadioChoicesProps {
  ariaLabel: string;
  choices: RadioChoice[];
  value: string | null;
  onSelect: (value: string) => void;
  disabled: boolean;
}

/** One of several, listed downwards with what each means. */
export default function RadioChoices({ ariaLabel, choices, value, onSelect, disabled }: RadioChoicesProps) {
  const options: OptionListItem[] = choices.map((choice) => ({
    value: choice.value,
    label: revealUnusual(choice.label, true),
    description: choice.description && revealUnusual(choice.description),
    hint: choice.hint,
    // A choice that moves while it is pressed must not take the click meant for another.
    press: pressValue('pick', ariaLabel, choice.value),
  }));
  return (
    <OptionList kind="radio" ariaLabel={ariaLabel} options={options} selectedValues={new Set(value === null ? [] : [value])}
      onSelect={onSelect} disabled={disabled} focusable
    />
  );
}
