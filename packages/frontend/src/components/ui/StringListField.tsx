import { useEffect, useId, useRef } from 'react';
import { Button } from './Button';
import { FormInput } from './FormInput';
import { Icon } from './Icon';
import { IconButton } from './IconButton';

interface StringListFieldProps {
  label: string;
  values: readonly string[];
  onChange: (values: string[]) => void;
  maxItems: number;
  maxLength: number;
  addLabel: string;
  /** The accessible name of the field at `number` (from 1), and of its remove button. */
  itemLabel: (number: number) => string;
  removeLabel: (number: number) => string;
  hint?: string;
  error?: string;
}

/** A list of values, one field each, where order and repeats matter. */
export function StringListField({ label, values, onChange, maxItems, maxLength, addLabel, itemLabel, removeLabel, hint, error }: StringListFieldProps) {
  const labelId = useId();
  const hintId = useId();
  const errorId = useId();
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const addButton = useRef<HTMLButtonElement>(null);
  /** The field to focus once it is drawn; -1: the add button. */
  const focusNext = useRef<number | null>(null);

  useEffect(() => {
    const index = focusNext.current;
    if (index === null) return;
    focusNext.current = null;
    if (index < 0) addButton.current?.focus();
    else inputs.current[index]?.focus();
  }, [values.length]);

  const add = () => {
    focusNext.current = values.length;
    onChange([...values, '']);
  };
  const remove = (index: number) => {
    focusNext.current = Math.min(index, values.length - 2);
    onChange(values.filter((_, i) => i !== index));
  };
  const describedBy = [error && errorId, hint && hintId].filter(Boolean).join(' ') || undefined;

  return (
    <div role="group" aria-labelledby={labelId} aria-describedby={describedBy} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', marginBottom: 'var(--space-3)' }}>
      <span id={labelId} style={{ fontSize: 'var(--font-sm)', color: 'var(--text-dim)' }}>{label}</span>
      {values.map((value, index) => (
        <div key={index} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <FormInput
            ref={(element) => { inputs.current[index] = element; }}
            value={value}
            maxLength={maxLength}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-label={itemLabel(index + 1)}
            aria-invalid={error ? true : undefined}
            onChange={(e) => onChange(values.map((old, i) => (i === index ? e.target.value : old)))}
            style={{ flex: 1, minWidth: 0, fontFamily: 'var(--mono)' }}
          />
          <IconButton type="button" title={removeLabel(index + 1)} aria-label={removeLabel(index + 1)} onClick={() => remove(index)}>
            <Icon name="trash" size={16} />
          </IconButton>
        </div>
      ))}
      <div>
        <Button ref={addButton} type="button" size="sm" onClick={add} disabled={values.length >= maxItems}>{addLabel}</Button>
      </div>
      {error && <div id={errorId} role="alert" style={{ fontSize: 'var(--font-xs)', color: 'var(--danger)' }}>{error}</div>}
      {hint && <div id={hintId} style={{ fontSize: 'var(--font-xs)', color: 'var(--text-dim)' }}>{hint}</div>}
    </div>
  );
}
