import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { discardPairingCode, keepPairingCode, openedPairingCode, takePairingCode } from '../lib/pairingLink';
import { useAuthSelf } from '../hooks/useAuthSelf';
import Modal from './Modal';
import PairingForm from './tokenGate/PairingForm';
import { Notice } from './ui/Notice';

/**
 * A pairing address opened in a browser that is already signed in (with the UI token, or as a device): asks before this browser
 * becomes the new device. The code may arrive with the page or, in an open tab, as a change of the fragment alone.
 */
export default function PairingOffer() {
  const { t } = useTranslation('common');
  const { self } = useAuthSelf();
  const [code, setCode] = useState(openedPairingCode);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  sendingRef.current = sending;

  useEffect(() => {
    const onHashChange = () => {
      const taken = takePairingCode(window.location, window.history);
      // Not in the middle of a registration: that would replace the form that is waiting for its answer.
      if (!taken || sendingRef.current) return;
      keepPairingCode(taken);
      setCode(taken);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  if (!code) return null;
  const close = () => { discardPairingCode(); setCode(''); };
  return (
    <Modal title={t('pairingOffer.title')} open onClose={close} maxWidth={400} hideCancel busy={sending}>
      <p className="token-gate-instruction">{t('pairingOffer.body')}</p>
      {self?.kind === 'operator' && (
        <Notice tone="warning" style={{ marginBottom: 'var(--space-3)' }}>{t('pairingOffer.fromManagement')}</Notice>
      )}
      {/* Reloaded, so that every connection is made again with the new token. */}
      <PairingForm key={code} initialCode={code} onCancel={close} onSendingChange={setSending} onRegistered={() => window.location.reload()} hideInstruction />
    </Modal>
  );
}
