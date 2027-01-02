import { useTranslation } from 'react-i18next';
import { Button, Chip, Notice, Spinner } from '../../ui';
import type { ChipTone } from '../../ui';
import { useConfirm } from '../../../hooks/useConfirm';
import { useMisaoService } from '../../../hooks/useMisaoService';
import { misaoActionsBlocked, misaoInstallConsents, misaoNotices, misaoOtherTaskRunning, misaoServiceChipState, misaoServiceMode, misaoVersions, unmanagedReasonKey, type MisaoNotice, type MisaoServiceChipState } from '../../../lib/misaoService';

const STATE_CHIP: Record<MisaoServiceChipState, { key: string; tone: ChipTone }> = {
  active: { key: 'stateActive', tone: 'green' },
  activeUnreachable: { key: 'stateActiveUnreachable', tone: 'orange' },
  inactive: { key: 'stateInactive', tone: 'orange' },
  failed: { key: 'stateFailed', tone: 'red' },
  unknown: { key: 'stateUnknown', tone: 'default' },
};

const NOTICE_TONE: Record<MisaoNotice, 'danger' | 'warning' | 'info'> = {
  duplicateLoad: 'danger',
  blocked: 'danger',
  incompatible: 'warning',
  updateAvailable: 'warning',
  needsHubRestart: 'info',
  customSocket: 'warning',
};

const mutedStyle = { fontSize: 'var(--font-xs)', color: 'var(--text-dim)' } as const;

interface MisaoServicePanelProps {
  /** Runs after an install / start / update succeeded, so the rows that depend on the daemon are checked again. */
  onChanged: () => void;
}

/**
 * The misao service of the hub host: its state and versions, and the explicit actions (install, start, update). The
 * update stops the daemon and so closes every pane; it is only sent after the user confirmed it in the dialog.
 * Nothing here runs on its own — the hub never restarts the service by itself, not even on a hub update.
 */
export function MisaoServicePanel({ onChanged }: MisaoServicePanelProps) {
  const { t } = useTranslation('servers');
  const confirm = useConfirm();
  const misao = useMisaoService(onChanged);
  const { status, loading, loadFailed, busy, actionError } = misao;

  if (loading) {
    return (
      <div role="status" style={{ ...mutedStyle, display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
        <Spinner size={10} />
        {t('misaoService.loading')}
      </div>
    );
  }
  if (!status) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
        <span role="alert" style={{ ...mutedStyle, color: 'var(--danger)' }}>{loadFailed ? t('misaoService.loadFailed') : ''}</span>
        <Button size="sm" onClick={() => { void misao.refresh(); }}>{t('setup.retry')}</Button>
      </div>
    );
  }

  const mode = misaoServiceMode(status);
  const versions = misaoVersions(status);
  const notices = misaoNotices(status);
  const chipState = misaoServiceChipState(status);
  const blocked = misaoActionsBlocked(status);
  const otherTaskRunning = misaoOtherTaskRunning(status);

  const handleInstall = async (): Promise<void> => {
    const consents = misaoInstallConsents(status);
    for (const consent of consents) {
      const ok = await confirm(consent === 'takeoverTask'
        ? { title: t('misaoService.takeoverTitle'), message: t('misaoService.takeoverMessage'), confirmLabel: t('misaoService.takeoverConfirm'), danger: true }
        : { title: t('misaoService.replaceSocketTitle'), message: t('misaoService.replaceSocketMessage'), confirmLabel: t('misaoService.replaceSocketConfirm') });
      if (!ok) return;
    }
    await misao.install(consents.length > 0 ? { replaceSocketSetting: true } : undefined);
  };

  const handleUpdate = async (): Promise<void> => {
    const ok = await confirm({
      title: t('misaoService.updateConfirmTitle'),
      message: t('misaoService.updateConfirmMessage'),
      confirmLabel: t('misaoService.updateConfirmLabel'),
      danger: true,
    });
    if (ok) await misao.update();
  };

  if (mode === 'unmanaged') {
    return (
      <div style={mutedStyle}>
        {t(`misaoService.unmanaged.${unmanagedReasonKey(status.unmanagedReason)}`)}
        {status.unmanagedDetail && <span style={{ display: 'block', overflowWrap: 'anywhere' }}>{status.unmanagedDetail}</span>}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        <span style={mutedStyle}>{t('misaoService.service')}</span>
        {mode === 'other_task' || mode === 'unknown_task' || mode === 'other_install'
          ? <Chip tone="orange">{t(`misaoService.${mode === 'unknown_task' ? 'unknownTask' : 'otherTask'}`)}</Chip>
          : chipState
          ? <Chip tone={STATE_CHIP[chipState].tone}>{t(`misaoService.${STATE_CHIP[chipState].key}`)}</Chip>
          : <Chip tone="orange">{t('misaoService.stateNotInstalled')}</Chip>}
        {versions.bundled && <span style={{ ...mutedStyle, fontFamily: 'var(--font-mono)' }}>{t('misaoService.bundledVersion', { version: versions.bundled })}</span>}
        {versions.running && <span style={{ ...mutedStyle, fontFamily: 'var(--font-mono)' }}>{t('misaoService.runningVersion', { version: versions.running })}</span>}
      </div>

      {(mode === 'other_task' || mode === 'unknown_task') && <Notice tone="warning">{t(`misaoService.${mode === 'other_task' ? (otherTaskRunning ? 'otherTaskRunning' : 'otherTaskDetail') : 'unknownTaskDetail'}`)}</Notice>}

      {mode === 'other_install' && status.otherInstall && (
        <Notice tone="warning">
          {status.otherInstall.registered
            ? t('misaoService.otherInstallDetail', { registered: status.otherInstall.registered, own: status.otherInstall.own })
            : t('misaoService.unconfirmedInstallDetail', { own: status.otherInstall.own })}
        </Notice>
      )}

      {notices.map((notice) => (
        <Notice key={notice} tone={NOTICE_TONE[notice]} sub={t(`misaoService.notice.${notice}Sub`)}>
          {t(`misaoService.notice.${notice}`, { bundled: versions.bundled ?? '?', running: versions.running ?? '?' })}
        </Notice>
      ))}

      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        {(mode === 'not_installed' || mode === 'other_task') && (
          <Button size="sm" variant="primary" loading={busy === 'install'} loadingLabel={t('misaoService.installing')} disabled={busy !== null || blocked || otherTaskRunning} onClick={() => { void handleInstall(); }}>
            {t(mode === 'other_task' ? 'misaoService.takeoverConfirm' : 'misaoService.install')}
          </Button>
        )}
        {mode === 'stopped' && (
          <Button size="sm" variant="primary" loading={busy === 'start'} loadingLabel={t('misaoService.starting')} disabled={busy !== null || blocked} onClick={() => { void misao.start(); }}>
            {t('misaoService.start')}
          </Button>
        )}
        {(mode === 'running' || mode === 'stopped') && status.updateAvailable && (
          <Button size="sm" variant="danger" loading={busy === 'update'} loadingLabel={t('misaoService.updating')} disabled={busy !== null || blocked} onClick={() => { void handleUpdate(); }}>
            {t('misaoService.update')}
          </Button>
        )}
        {otherTaskRunning && <Button size="sm" disabled={busy !== null} onClick={() => { void misao.refresh(); }}>{t('setup.retry')}</Button>}
        {blocked && <span style={mutedStyle}>{t('misaoService.actionsBlocked')}</span>}
      </div>

      {actionError && (
        <div role="alert" style={{ ...mutedStyle, color: 'var(--danger)', overflowWrap: 'anywhere' }}>{actionError}</div>
      )}
    </div>
  );
}
