import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { Button } from '../../ui/Button';
import { LoadingState } from '../../ui/LoadingState';
import { ResponsiveDialog } from '../../ui/ResponsiveDialog';
import { confirmTextKeys } from './messagingConfirmText';
import './messages.css';

/** Starting a terminal window again, with what became of it. */
export interface RestartControl {
  respawn: (onDone: () => void) => void;
  respawning: boolean;
  error: string | null;
}

interface MessagingDialogProps {
  facts: { wakes: boolean; asksPermission: boolean | null } | null;
  /** Why the conversation could not be read. */
  loadError: string | null;
  onRetry: () => void;
  sending: boolean;
  error: string | null;
  /** Messaging is on, and notices arrive only after the CLI is started again. */
  restartNeeded: boolean;
  restart?: RestartControl;
  onConfirm: () => void;
  onClose: () => void;
  /** Where the focus goes on closing when what opened the dialog is gone. */
  fallbackFocusTo: () => HTMLElement | null;
}

export default function MessagingDialog({ facts, loadError, onRetry, sending, error, restartNeeded, restart, onConfirm, onClose, fallbackFocusTo }: MessagingDialogProps) {
  const { t } = useTranslation(['chat', 'common']);
  const mobile = useIsMobile();
  // An error left by an earlier start of the window is not this dialog's.
  const [tried, setTried] = useState(false);
  const failure = restartNeeded ? (tried ? restart?.error : null) : error;

  let body;
  let actions;
  if (restartNeeded) {
    body = restart
      ? <><p>{t('messaging.restart.needed')}</p><p>{t('messaging.restart.stops')}</p></>
      : <p>{t('messaging.restart.cli')}</p>;
    actions = restart ? (
      <>
        <Button onClick={onClose}>{t('messaging.restart.later')}</Button>
        <Button variant="primary" loading={restart.respawning} onClick={() => { setTried(true); restart.respawn(onClose); }}>
          {t('messaging.restart.run')}
        </Button>
      </>
    ) : <Button onClick={onClose}>{t('common:actions.close')}</Button>;
  } else {
    body = facts
      ? confirmTextKeys(facts).map((key) => <p key={key}>{t(key)}</p>)
      : loadError !== null
        ? <p role="alert">{t('messaging.loadFailed')} {loadError} <Button size="sm" onClick={onRetry}>{t('retry')}</Button></p>
        : <LoadingState />;
    actions = (
      <>
        <Button onClick={onClose}>{t('common:actions.cancel')}</Button>
        <Button variant="primary" disabled={!facts} loading={sending} onClick={onConfirm}>{t('messaging.confirm.turnOn')}</Button>
      </>
    );
  }

  return (
    <ResponsiveDialog mobile={mobile} title={t('messaging.toggle')} onClose={onClose} fallbackFocusTo={fallbackFocusTo}>
      <div className="messaging-dialog-text">{body}</div>
      {failure && <p className="messaging-error" role="alert">{failure}</p>}
      <div className="dialog-actions">{actions}</div>
    </ResponsiveDialog>
  );
}
