import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import { fileIconFor } from './fileIconFor';
import { isImeKey } from '../../lib/ime';

export function validateEntryName(name: string, siblingNames: string[]): string | null {
  if (!name.trim()) return 'explorer.nameEmpty';
  if (/[/\\]/.test(name)) return 'explorer.nameInvalidChars';
  if (/[\x00-\x1f]/.test(name)) return 'explorer.nameInvalidChars';
  if (name.startsWith('..')) return 'explorer.nameStartsDotDot';
  if (siblingNames.some((s) => s === name)) return 'explorer.nameDuplicate';
  return null;
}

interface InlineNameInputProps {
  initialValue: string;
  kind: 'file' | 'directory';
  siblingNames: string[];
  /** `false` when the name could not be taken now: the field stays with what was typed. */
  onCommit: (name: string) => boolean | void;
  /** `blur`: the user went to another control, which keeps the focus. */
  onCancel: (reason: 'escape' | 'blur') => void;
  depth: number;
  /** `tree` leaves room for the tree's chevron; `list` lines up with the rows of a flat list (`.storage-row`). */
  layout?: 'tree' | 'list';
  /** Accessible name of the field; by default it says a new file or folder is being named. */
  label?: string;
}

/** The length of a name without its extension: what a rename usually changes. */
function stemLength(name: string, kind: 'file' | 'directory'): number {
  const dot = name.lastIndexOf('.');
  return kind === 'file' && dot > 0 ? dot : name.length;
}

export default function InlineNameInput({ initialValue, kind, siblingNames, onCommit, onCancel, depth, layout = 'tree', label }: InlineNameInputProps) {
  const { t } = useTranslation('files');
  const [value, setValue] = useState(initialValue);
  const [validationError, setValidationError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const committedRef = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    if (layout === 'list') inputRef.current?.setSelectionRange(0, stemLength(initialValue, kind));
    else inputRef.current?.select();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the field appears
  }, []);

  const handleCommit = useCallback(() => {
    if (committedRef.current) return;
    const trimmed = value.trim();
    const err = validateEntryName(trimmed, siblingNames);
    if (err) {
      setValidationError(err);
      return;
    }
    committedRef.current = true;
    if (onCommit(trimmed) === false) committedRef.current = false;
  }, [value, siblingNames, onCommit]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // Enter and Escape belong to the input method while it is converting (Japanese names).
    if (isImeKey(e.nativeEvent)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      handleCommit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onCancel('escape');
    }
  }, [handleCommit, onCancel]);

  const handleBlur = useCallback(() => {
    if (!committedRef.current) onCancel('blur');
  }, [onCancel]);

  const isList = layout === 'list';
  const fileIcon = isList ? fileIconFor(value) : fileIconFor('');

  return (
    <div className={isList ? 'inline-name-list' : undefined} style={isList ? undefined : { paddingLeft: 8 + depth * 16, paddingRight: 8 }}>
      <div style={isList ? undefined : { display: 'flex', alignItems: 'center', gap: 4, minHeight: 26 }}>
        {!isList && <span style={{ width: 16, flexShrink: 0 }} />}
        <span style={isList ? { display: 'inline-flex', flexShrink: 0 } : { width: 18, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <Icon name={kind === 'directory' ? 'files' : fileIcon.icon} size={isList ? 16 : 14} style={isList ? { color: kind === 'directory' ? 'var(--accent)' : fileIcon.color } : undefined} />
        </span>
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => { setValue(e.target.value); setValidationError(null); }}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          style={{
            flex: 1,
            background: 'var(--bg-input)',
            border: validationError ? '1px solid var(--danger)' : '1px solid var(--accent)',
            borderRadius: 'var(--radius-sm)',
            color: 'var(--text)',
            fontSize: 'var(--font-md)',
            padding: '1px 6px',
            outline: 'none',
            minWidth: 0,
          }}
          aria-invalid={validationError !== null}
          aria-label={label ?? (kind === 'directory' ? t('explorer.newFolder') : t('explorer.newFile'))}
        />
      </div>
      {validationError && (
        <div role="alert" style={{
          paddingLeft: isList ? 'var(--space-6)' : 38,
          fontSize: isList ? 'var(--font-sm)' : 'var(--font-2xs)',
          color: 'var(--danger)',
          marginTop: 1,
        }}>
          {t(validationError)}
        </div>
      )}
    </div>
  );
}
