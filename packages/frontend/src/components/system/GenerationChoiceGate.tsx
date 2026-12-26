import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiWithStatus } from '../../api/client';
import { callApi } from '../../api/contractClient';
import { Button, LoadingState, Notice } from '../ui';

interface Side {
  generation: number;
  counts: Record<string, number>;
  lastWrittenAt: string | null;
}

interface Choice {
  /** The generation this version uses; the others are older. */
  current: number;
  sides: Side[];
}

const RESTART_POLL_MS = 2000;

/**
 * Stands in front of the app while the hub only asks which of two databases to continue with (both this version and an
 * older one changed theirs). The hub serves nothing else until then.
 */
export function GenerationChoiceGate({ children }: { children: React.ReactNode }) {
  const { t, i18n } = useTranslation('common');
  const [choice, setChoice] = useState<Choice | null | undefined>(undefined);
  const [picked, setPicked] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // A hub that cannot be asked is the app's own business to report.
    (callApi('GET /api/system/db') as Promise<{ choice?: Choice }>).then((body) => setChoice(body?.choice ?? null), () => setChoice(null));
  }, []);

  // After the answer the hub carries on starting; the page is loaded again once it serves the app.
  useEffect(() => {
    if (picked === null) return;
    const timer = setInterval(() => {
      callApi('GET /api/system/db').then(
        (body) => { if (typeof body?.confirmed === 'boolean') window.location.reload(); },
        () => undefined,
      );
    }, RESTART_POLL_MS);
    return () => clearInterval(timer);
  }, [picked]);

  if (choice === undefined) return <LoadingState />;
  if (choice === null) return <>{children}</>;

  const pick = async (generation: number): Promise<void> => {
    setError(null);
    setPicked(generation);
    try {
      const { status, body } = await apiWithStatus<{ error?: string }>('/system/db/choice', { method: 'POST', body: JSON.stringify({ generation }) });
      if (status === 202) return;
      setError(body.error ?? t('upgrade.failed'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('upgrade.failed'));
    }
    setPicked(null);
  };

  const when = (at: string | null): string => (at ? new Date(`${at.replace(' ', 'T')}Z`).toLocaleString(i18n.language) : t('upgrade.choice.never'));

  return (
    <main style={{ height: '100%', overflow: 'auto', background: 'var(--bg)', display: 'flex', justifyContent: 'center', padding: 16 }}>
      <div style={{ width: '100%', maxWidth: 520, margin: 'auto' }}>
        <h1 style={{ fontSize: 'var(--font-xl)', marginBottom: 8 }}>{t('upgrade.choice.title')}</h1>
        <p style={{ fontSize: 'var(--font-base)', color: 'var(--text-dim)', marginBottom: 16 }}>{t('upgrade.choice.body')}</p>
        {error !== null && <Notice tone="danger" role="alert" style={{ marginBottom: 12 }}>{error}</Notice>}
        {choice.sides.map((side) => (
          <section key={side.generation} className="raised-surface" style={{ background: 'var(--bg-elevated)', borderRadius: 'var(--radius-md)', padding: 16, marginBottom: 12 }}>
            <h2 style={{ fontSize: 'var(--font-base)', marginBottom: 4 }}>
              {t(side.generation === choice.current ? 'upgrade.choice.current' : 'upgrade.choice.older')}
            </h2>
            <p style={{ fontSize: 'var(--font-sm)', color: 'var(--text-dim)', marginBottom: 12 }}>
              {t('upgrade.choice.summary', { at: when(side.lastWrittenAt), tasks: side.counts.tasks ?? 0, projects: side.counts.projects ?? 0 })}
            </p>
            <Button variant={side.generation === choice.current ? 'primary' : 'default'} disabled={picked !== null} loading={picked === side.generation} loadingLabel={t('upgrade.choice.starting')} onClick={() => { void pick(side.generation); }}>
              {t('upgrade.choice.use')}
            </Button>
          </section>
        ))}
      </div>
    </main>
  );
}
