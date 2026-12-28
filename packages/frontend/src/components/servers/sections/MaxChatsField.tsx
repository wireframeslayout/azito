import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../api/contractClient';
import FormField from '../../FormField';
import { Button, FormInput, Notice, ToggleField } from '../../ui';

const MIN_MAX_CHATS = 1;
const MAX_MAX_CHATS = 64;

interface MaxChatsFieldProps {
  serverName: string;
  value: number | null;
  /** Called after the hub stored the new value, so the caller can read the server again. */
  onSaved: () => void;
}

/** How many chats may run at once on a server, shown in the overview and changed there. `null` is unlimited. */
export default function MaxChatsField({ serverName, value, onSaved }: MaxChatsFieldProps) {
  const { t } = useTranslation('servers');
  const inputId = useId();
  const [savedValue, setSavedValue] = useState<number | null>(value);
  const [editing, setEditing] = useState(false);
  const [input, setInput] = useState(value === null ? '' : String(value));
  const [unlimited, setUnlimited] = useState(value === null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState<string | null>(null);
  const lastPropRef = useRef<number | null>(value);

  // The overview is read again from time to time. A new value from the hub is adopted only while
  // the person is not editing, so what they are typing is not put back to the old value.
  useEffect(() => {
    if (lastPropRef.current === value) return;
    lastPropRef.current = value;
    if (editing || status === 'saving') return;
    setSavedValue(value);
  }, [value, editing, status]);

  const parsed = Number(input);
  const isValidNumber = input.trim() !== '' && Number.isInteger(parsed) && parsed >= MIN_MAX_CHATS && parsed <= MAX_MAX_CHATS;
  const isValid = unlimited || isValidNumber;
  const showRangeError = !unlimited && !isValidNumber;

  function startEdit() {
    const current = lastPropRef.current;
    setSavedValue(current);
    setInput(current === null ? '' : String(current));
    setUnlimited(current === null);
    setStatus('idle');
    setError(null);
    setEditing(true);
  }

  function cancelEdit() {
    const current = lastPropRef.current;
    setSavedValue(current);
    setEditing(false);
    setStatus('idle');
    setError(null);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!isValid) return;
    const next = unlimited ? null : parsed;
    setStatus('saving');
    setError(null);
    try {
      const { status: code } = await callApiWithStatus('PUT /api/servers/:name/max-chats', {
        params: { name: serverName },
        body: { maxChats: next },
      });
      if (code >= 400) throw new Error(`HTTP ${code}`);
      setSavedValue(next);
      setEditing(false);
      setStatus('saved');
      onSaved();
    } catch {
      setError(t('overview.maxChatsSaveFailed'));
      setStatus('idle');
    }
  }

  if (!editing) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          <span style={{ fontFamily: 'var(--mono)', fontSize: 'var(--font-xs)' }}>
            {savedValue === null ? t('overview.maxChatsUnlimited') : savedValue}
          </span>
          <Button type="button" size="sm" variant="ghost" onClick={startEdit}>
            {t('overview.maxChatsEdit')}
          </Button>
          <span role="status" style={{ fontSize: 'var(--font-xs)', color: 'var(--success)' }}>
            {status === 'saved' ? t('overview.maxChatsSaved') : ''}
          </span>
        </div>
        <span style={{ fontSize: 'var(--font-xs)', color: 'var(--text-dim)', lineHeight: 'var(--leading-body)' }}>
          {t('overview.maxChatsRunningNote')}
        </span>
      </div>
    );
  }

  return (
    <form onSubmit={(event) => void save(event)} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <ToggleField
        checked={unlimited}
        onChange={(checked) => {
          setUnlimited(checked);
          setStatus('idle');
          setError(null);
        }}
        label={t('overview.maxChatsUnlimited')}
        disabled={status === 'saving'}
      />
      <FormField
        htmlFor={inputId}
        label={t('overview.maxChatsLabel')}
        hint={t('overview.maxChatsHint', { min: MIN_MAX_CHATS, max: MAX_MAX_CHATS })}
        error={showRangeError ? t('overview.maxChatsOutOfRange', { min: MIN_MAX_CHATS, max: MAX_MAX_CHATS }) : undefined}
      >
        <FormInput
          id={inputId}
          type="number"
          min={MIN_MAX_CHATS}
          max={MAX_MAX_CHATS}
          step={1}
          value={input}
          disabled={unlimited || status === 'saving'}
          aria-invalid={showRangeError || undefined}
          onChange={(event) => {
            setInput(event.target.value);
            setStatus('idle');
            setError(null);
          }}
        />
      </FormField>
      {unlimited && <Notice tone="warning">{t('overview.maxChatsUnlimitedWarning')}</Notice>}
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!isValid}
          loading={status === 'saving'}
          loadingLabel={t('overview.maxChatsSaving')}
        >
          {t('common:actions.save')}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={status === 'saving'} onClick={cancelEdit}>
          {t('common:actions.cancel')}
        </Button>
      </div>
      <span style={{ fontSize: 'var(--font-xs)', color: 'var(--text-dim)', lineHeight: 'var(--leading-body)' }}>
        {t('overview.maxChatsRunningNote')}
      </span>
    </form>
  );
}
