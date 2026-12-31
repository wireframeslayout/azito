import { OptionList, type OptionListItem } from '../../transcript/OptionList';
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
  /** `data-press` of a choice: see `DetailProps.press`. */
  press: (what: string) => string;
  answerMissing?: boolean;
}

/** One of several, listed downwards with what each means. */
export default function RadioChoices({ ariaLabel, choices, value, onSelect, disabled, press, answerMissing = false }: RadioChoicesProps) {
  const options: OptionListItem[] = choices.map((choice, index) => ({
    value: choice.value,
    label: revealUnusual(choice.label, true),
    description: choice.description && revealUnusual(choice.description),
    hint: choice.hint,
    press: press(`${ariaLabel}:${choice.value}`),
    answerMissing: answerMissing && index === 0,
  }));
  return (
    <OptionList kind="radio" ariaLabel={ariaLabel} options={options} selectedValues={new Set(value === null ? [] : [value])}
      onSelect={onSelect} disabled={disabled} focusable
    />
  );
}
