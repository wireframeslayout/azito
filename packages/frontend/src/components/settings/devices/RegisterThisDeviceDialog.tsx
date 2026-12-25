import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../../api/client';
import { canStoreToken, setUiToken } from '../../../api/token';
import { guessDevice } from '../../../lib/deviceIdentity';
import { errorMessageOf } from '../../../lib/apiResult';
import type { IssuedPairingCode } from '../../../types/client';
import { claimPairingCode } from '../../tokenGate/claimPairingCode';
import FormField from '../../FormField';
import Modal from '../../Modal';
import { Button, FormInput, Notice } from '../../ui';

/** Turns the browser signed in with the UI token into a registered device: a code is issued and used here, without being shown. */
export default function RegisterThisDeviceDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation(['settings', 'common']);
  const [device] = useState(() => guessDevice(navigator.userAgent));
  const [name, setName] = useState(() => device.name || t('common:tokenGate.pairing.defaultName'));
  const [error, setError] = useState<{ field: 'name' | 'request'; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const nameId = useId();

  const register = async () => {
    if (!name.trim()) {
      setError({ field: 'name', message: t('devices.nameRequired') });
      return;
    }
    if (!canStoreToken()) {
      setError({ field: 'request', message: t('common:tokenGate.pairing.cannotStore') });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const issued = await api<IssuedPairingCode>('/pairing-codes', { method: 'POST', body: JSON.stringify({ scope: 'operator' }) });
      if (errorMessageOf(issued) === null) {
        const outcome = await claimPairingCode({ code: issued.code, name: name.trim(), kind: device.kind });
        if (outcome.ok && setUiToken(outcome.token)) {
          window.location.reload();
          return;
        }
      }
    } catch {
      // Said below, like a refusal.
    }
    setError({ field: 'request', message: t('devices.registerThis.failed') });
    setBusy(false);
  };

  return (
    <Modal
      title={t('devices.registerThis.title')}
      open
      onClose={onClose}
      busy={busy}
      maxWidth={440}
      actions={(
        <Button variant="primary" onClick={() => void register()} loading={busy}>
          {t('devices.registerThis.confirm')}
        </Button>
      )}
    >
      <Notice tone="info" style={{ marginBottom: 'var(--space-3)' }} sub={t('devices.registerThis.order')}>
        {t('devices.registerThis.body')}
      </Notice>
      <form onSubmit={(e) => { e.preventDefault(); void register(); }}>
        <FormField label={t('devices.name')} htmlFor={nameId} error={error?.field === 'name' ? error.message : undefined}>
          <FormInput
            id={nameId}
            value={name}
            onChange={(e) => { setName(e.target.value); setError(null); }}
            maxLength={64}
            aria-invalid={error?.field === 'name'}
            aria-describedby={error?.field === 'name' ? `${nameId}-error` : undefined}
          />
        </FormField>
      </form>
      {error?.field === 'request' && <Notice tone="danger" role="alert">{error.message}</Notice>}
    </Modal>
  );
}
