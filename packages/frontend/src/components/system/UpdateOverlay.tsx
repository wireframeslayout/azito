import { useTranslation } from 'react-i18next';
import { useSystemUpdate } from '../../hooks/useSystemUpdate';
import { InstallSteps, type InstallStep } from '../ui/InstallSteps';
import { Spinner } from '../ui/Spinner';
import { Icon } from '../ui/Icon';
import { STEP_LABEL_KEYS, formatUpdateVersion } from './updateOverlayLabels';

export function UpdateOverlay() {
  const { t } = useTranslation('settings');
  const { progress, view, reloading, dismissOverlay } = useSystemUpdate();

  if (!view) return null;

  const state = progress?.state ?? null;
  const isSuccess = view.kind === 'success';
  const isFailed = view.kind === 'failed';
  const isNewVersion = view.kind === 'new-version';
  const isUnconfirmed = view.kind === 'unconfirmed';
  // Without a record there is nothing left to wait for.
  const isRunning = view.kind === 'running' || (isUnconfirmed && state !== null);
  const isRestarting = isRunning && state?.step === 'restart';
  const canClose = view.kind !== 'running';
  const title = isUnconfirmed ? t('updateOverlay.verificationTimedOut')
    : isNewVersion ? t('updateOverlay.newVersionRunning', { version: formatUpdateVersion(view.run.toVersion) })
      : isSuccess ? t('updateOverlay.completed') : isFailed ? t('updateOverlay.failed') : t('updateOverlay.inProgress');

  const steps: InstallStep[] = state
    ? state.steps.map((s) => ({
      step: t(STEP_LABEL_KEYS[s.step] ?? s.step),
      status: s.status,
      message: s.message,
    }))
    : [];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('updateOverlay.ariaLabel')}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        background: 'var(--overlay)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div className="raised-surface" style={{
        width: 480,
        maxWidth: 'calc(100vw - 32px)',
        maxHeight: 'calc(100vh - 64px)',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--bg-elevated)',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-lg)',
        boxShadow: '0 24px 64px rgba(0,0,0,0.6)',
        overflow: 'hidden',
      }}>
        <div style={{ padding: '18px 20px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ fontSize: 'var(--font-lg)', fontWeight: 600, color: 'var(--text)', display: 'flex', alignItems: 'center', gap: 10 }}>
            {isRunning && <Spinner size={14} />}
            {isSuccess && <span style={{ color: 'var(--success)' }}>✓</span>}
            {isFailed && <span style={{ color: 'var(--danger)' }}>✗</span>}
            <span>{title}</span>
          </div>
          <div style={{ fontSize: 'var(--font-xs)', color: 'var(--text-dim)', fontFamily: 'var(--font-label)', marginTop: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
            {formatUpdateVersion(view.run.fromVersion)} <Icon name="arrow-right" size={14} /> {formatUpdateVersion(view.run.toVersion)}
          </div>
        </div>

        {steps.length > 0 && (
          <div style={{ padding: '4px 20px', borderBottom: '1px solid var(--border)' }}>
            <InstallSteps steps={steps} />
          </div>
        )}

        {progress && progress.log.length > 0 && (
          <div className="raised-surface" style={{
            flex: 1,
            minHeight: 80,
            maxHeight: 200,
            overflowY: 'auto',
            background: 'var(--bg-solid)',
            padding: '10px 20px',
            fontFamily: 'var(--font-mono)',
            fontSize: 'var(--font-xs)',
            color: 'var(--text-dim)',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-all',
          }}>
            {progress.log.join('\n')}
          </div>
        )}

        {isFailed && state?.error && (
          <div style={{ padding: '10px 20px', color: 'var(--danger)', fontSize: 'var(--font-sm)' }}>
            {state.error}
          </div>
        )}

        {isNewVersion && (
          <div style={{ padding: 'var(--space-3) 20px', color: 'var(--text-dim)', fontSize: 'var(--font-sm)' }}>
            {t('updateOverlay.newVersionRunningDetail')}
          </div>
        )}

        {isUnconfirmed && (
          <div style={{ padding: '10px 20px', color: 'var(--warning)', fontSize: 'var(--font-sm)' }}>
            {t('updateOverlay.verificationTimedOutDetail', { from: view.run.fromVersion, to: view.run.toVersion })}
            <div style={{ fontFamily: 'var(--font-mono)', marginTop: 'var(--space-1)', overflowWrap: 'anywhere' }}>{t('updateOverlay.logLocation', { path: progress?.logPath ?? 'update.log' })}</div>
          </div>
        )}

        <div style={{
          padding: '14px 20px',
          borderTop: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}>
          <span style={{ fontSize: 'var(--font-xs)', color: 'var(--text-dim)', display: 'flex', alignItems: 'center', gap: 6 }}>
            {isRunning && (
              <>
                <Spinner size={10} />
                {isRestarting ? t('updateOverlay.waitingForServer') : t('updateOverlay.doNotClose')}
              </>
            )}
            {reloading && t('updateOverlay.reloading')}
          </span>
          <button
            className="btn btn-ghost btn-sm"
            onClick={dismissOverlay}
            disabled={!canClose}
          >
            {t('updateOverlay.close')}
          </button>
        </div>
      </div>
    </div>
  );
}
