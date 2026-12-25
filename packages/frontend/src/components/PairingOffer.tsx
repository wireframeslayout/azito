import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { discardPairingCode, openedPairingCode, takePairingCode } from '../lib/pairingLink';
import Modal from './Modal';
import PairingForm from './tokenGate/PairingForm';

/**
 * A pairing address opened in a browser that is already signed in (with the UI token, or as a device): asks before this browser
 * becomes the new device. The code may arrive with the page or, in an open tab, as a change of the fragment alone.
 */
export default function PairingOffer() {
  const { t } = useTranslation('common');
  const [code, setCode] = useState(openedPairingCode);

  useEffect(() => {
    const onHashChange = () => {
      const taken = takePairingCode(window.location, window.history);
      if (taken) setCode(taken);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  if (!code) return null;
  const close = () => { discardPairingCode(); setCode(''); };
  return (
    <Modal title={t('pairingOffer.title')} open onClose={close} maxWidth={400} hideCancel>
      <p className="token-gate-instruction">{t('pairingOffer.body')}</p>
      {/* Reloaded, so that every connection is made again with the new token. */}
      <PairingForm key={code} initialCode={code} onCancel={close} onRegistered={() => window.location.reload()} hideInstruction />
    </Modal>
  );
}
