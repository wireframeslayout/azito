import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isValidModelId } from '@azito/shared';
import { FormSelect, FormInput } from './FormInput';

const CUSTOM_SENTINEL = '__custom__';

interface ModelSelectProps {
  models: { id: string; label: string }[];
  value: string;
  onChange: (id: string) => void;
  onValidityChange?: (valid: boolean) => void;
  placeholder?: string;
  note?: string;
  disabled?: boolean;
  /** id of the list, for a `<label>` outside. */
  id?: string;
  /** Cannot be changed just now, and keeps the focus (`disabled` would lose it). */
  readOnly?: boolean;
  /** The id of the text that says what is wrong with the value. */
  errorId?: string;
}

export function ModelSelect({ models, value, onChange, onValidityChange, placeholder, note, disabled, id, readOnly, errorId }: ModelSelectProps) {
  const { t } = useTranslation('common');
  const [customMode, setCustomMode] = useState(false);
  const [localCustom, setLocalCustom] = useState('');
  // The value as this component last saw or sent it: any other one was set from outside, and ends the custom input.
  const [knownValue, setKnownValue] = useState(value);
  if (value !== knownValue) {
    setKnownValue(value);
    setCustomMode(false);
    setLocalCustom('');
  }

  const isInList = models.some((m) => m.id === value);
  const showCustomInput = customMode || (value !== '' && models.length > 0 && !isInList);
  const selectValue = showCustomInput ? CUSTOM_SENTINEL : value;

  const effectiveCustom = showCustomInput && !customMode && value !== '' ? value : localCustom;
  const validationError = effectiveCustom !== '' && !isValidModelId(effectiveCustom);

  const isValid = !showCustomInput || (effectiveCustom !== '' && isValidModelId(effectiveCustom));
  React.useEffect(() => {
    onValidityChange?.(isValid);
  }, [isValid, onValidityChange]);

  const handleSelectChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    if (readOnly) return;
    const v = e.target.value;
    if (v === CUSTOM_SENTINEL) {
      setCustomMode(true);
      setLocalCustom('');
    } else {
      setCustomMode(false);
      setLocalCustom('');
      setKnownValue(v);
      onChange(v);
    }
  };

  const handleCustomChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (readOnly) return;
    const v = e.target.value;
    // Also for a saved value that is not listed: from the first keystroke the input holds what is typed.
    setCustomMode(true);
    setLocalCustom(v);
    if (v && isValidModelId(v)) {
      setKnownValue(v);
      onChange(v);
    }
  };

  return (
    <div>
      <FormSelect id={id} value={selectValue} onChange={handleSelectChange} disabled={disabled} aria-disabled={readOnly || undefined}
        aria-invalid={errorId ? true : undefined} aria-describedby={errorId}>
        <option value="">{placeholder ?? t('labels.default')}</option>
        {models.map((m) => (
          <option key={m.id} value={m.id}>{m.label}</option>
        ))}
        <option value={CUSTOM_SENTINEL}>{t('modelSelect.custom')}</option>
      </FormSelect>
      {note && (
        <div style={{ fontSize: 'var(--font-xs)', color: 'var(--text-dim)', marginTop: 4 }}>
          {note}
        </div>
      )}
      {showCustomInput && (
        <div style={{ marginTop: 8 }}>
          <FormInput
            value={effectiveCustom}
            onChange={handleCustomChange}
            placeholder="e.g. claude-opus-5-5[1m]"
            disabled={disabled}
            readOnly={readOnly}
            aria-label="Custom model ID"
            aria-invalid={validationError ? 'true' : undefined}
            style={validationError ? { borderColor: 'var(--danger)' } : undefined}
          />
          {validationError && (
            <div role="alert" style={{
              fontSize: 'var(--font-xs)',
              color: 'var(--danger)',
              marginTop: 4,
            }}>
              {t('modelSelect.invalidId')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
