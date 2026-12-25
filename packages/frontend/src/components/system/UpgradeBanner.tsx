import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiWithStatus } from '../../api/client';
import { useApi } from '../../hooks/useApi';
import { Button, Notice } from '../ui';

interface DatabaseStatus {
  confirmed: boolean;
  blocked: 'upgrade_unconfirmed' | 'rollback_in_progress' | 'locks_lost' | null;
  /** 'unrecognized': the installed `azito` script is not one AZITO wrote, so it is not brought up to date. */
  cliWrapper: string;
}

const TITLES = {
  upgrade_unconfirmed: ['upgrade.title', 'upgrade.paused'],
  rollback_in_progress: ['upgrade.rollback', 'upgrade.rollbackSub'],
  locks_lost: ['upgrade.locks', 'upgrade.locksSub'],
} as const;

const POLL_MS = 5000;

/**
 * Shown after an update to a new database generation until it is confirmed (by the in-app update itself, or here): runs and
 * startup recovery wait until then.
 */
export function UpgradeBanner() {
  const { t } = useTranslation('common');
  const { data, refresh } = useApi<DatabaseStatus>('/system/db');
  // Kept across polls: `useApi` reports loading again on each one.
  const [state, setState] = useState<DatabaseStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (data) setState(data);
  }, [data]);

  const pending = !!state?.blocked;

  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [pending, refresh]);

  if (!state?.blocked) return null;
  const [title, detail] = TITLES[state.blocked];

  const confirm = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const { status, body } = await apiWithStatus<{ error?: string }>('/system/db/confirm', { method: 'POST' });
      if (status === 200) setState(null);
      else setError(body.error ?? t('upgrade.failed'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('upgrade.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Notice tone={error ? 'danger' : 'warning'} role={error ? 'alert' : 'status'} style={{ margin: 8, padding: '6px 10px', flexShrink: 0 }}>
      {/* One row (wrapping on a narrow screen): the band stays out of the way of the work. */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          {t(title)}
          <span style={{ color: 'var(--text-dim)', marginLeft: 8 }}>{error ?? t(detail)}</span>
          {state.cliWrapper === 'unrecognized' && <div style={{ color: 'var(--text-dim)' }}>{t('upgrade.cli')}</div>}
        </div>
        {state.blocked === 'upgrade_unconfirmed' && (
          <Button size="sm" variant="primary" loading={busy} onClick={() => { void confirm(); }}>{t('upgrade.confirm')}</Button>
        )}
      </div>
    </Notice>
  );
}
