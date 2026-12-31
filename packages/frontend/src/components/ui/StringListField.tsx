import { useEffect, useId, useRef } from 'react';
import { Button } from './Button';
import { FormInput } from './FormInput';
import { Icon } from './Icon';
import { IconButton } from './IconButton';

interface StringListFieldProps<T extends { value: string }> {
  label: string;
  /** A row may carry more than its value; it is kept while the row is edited. */
  rows: readonly T[];
  onChange: (rows: T[]) => void;
  newRow: () => T;
  /** Cannot be changed just now, and keeps the focus. */
  readOnly?: boolean;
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
export function StringListField<T extends { value: string }>({ label, rows, onChange, newRow, readOnly, maxItems, maxLength, addLabel, itemLabel, removeLabel, hint, error }: StringListFieldProps<T>) {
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
  }, [rows.length]);

  const add = () => {
    if (readOnly || rows.length >= maxItems) return;
    focusNext.current = rows.length;
    onChange([...rows, newRow()]);
  };
  const remove = (index: number) => {
    if (readOnly) return;
    focusNext.current = Math.min(index, rows.length - 2);
    onChange(rows.filter((_, i) => i !== index));
  };
  const describedBy = [error && errorId, hint && hintId].filter(Boolean).join(' ') || undefined;

  return (
    <div role="group" aria-labelledby={labelId} aria-describedby={describedBy} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', marginBottom: 'var(--space-3)' }}>
      <span id={labelId} style={{ fontSize: 'var(--font-sm)', color: 'var(--text-dim)' }}>{label}</span>
      {rows.map((row, index) => (
        <div key={index} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <FormInput
            ref={(element) => { inputs.current[index] = element; }}
            value={row.value}
            readOnly={readOnly}
            maxLength={maxLength}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-label={itemLabel(index + 1)}
            aria-invalid={error ? true : undefined}
            onChange={(e) => { if (!readOnly) onChange(rows.map((old, i) => (i === index ? { ...old, value: e.target.value } : old))); }}
            style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)' }}
          />
          <IconButton type="button" title={removeLabel(index + 1)} aria-label={removeLabel(index + 1)} aria-disabled={readOnly || undefined} onClick={() => remove(index)}>
            <Icon name="trash" size={16} />
          </IconButton>
        </div>
      ))}
      <div>
        <Button ref={addButton} type="button" size="sm" onClick={add} disabled={rows.length >= maxItems} aria-disabled={readOnly || undefined}>{addLabel}</Button>
      </div>
      {error && <div id={errorId} role="alert" style={{ fontSize: 'var(--font-xs)', color: 'var(--danger)' }}>{error}</div>}
      {hint && <div id={hintId} style={{ fontSize: 'var(--font-xs)', color: 'var(--text-dim)' }}>{hint}</div>}
    </div>
  );
}
