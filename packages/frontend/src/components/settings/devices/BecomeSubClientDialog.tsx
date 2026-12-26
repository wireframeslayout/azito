import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApi } from '../../../api/contractClient';
import { canStoreToken, setUiToken } from '../../../api/token';
import { guessDevice } from '../../../lib/deviceIdentity';
import { errorMessageOf } from '../../../lib/apiResult';
import type { IssuedPairingCode } from '../../../types/client';
import { claimPairingCode } from '../../tokenGate/claimPairingCode';
import { UI_TOKEN_SECTION } from '../../../lib/docsUrl';
import FormField from '../../FormField';
import Modal from '../../Modal';
import { Button, DocsLink, FormInput, Notice } from '../../ui';

/**
 * Turns the management client (the browser signed in with the UI token) into a sub-client: a code is issued and used here, without
 * being shown. What it loses and the way back are said first: the UI token leaves this browser.
 */
export default function BecomeSubClientDialog({ onClose }: { onClose: () => void }) {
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
      const issued = await callApi('POST /api/pairing-codes', { body: { scope: 'operator' } });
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
    setError({ field: 'request', message: t('devices.toSub.failed') });
    setBusy(false);
  };

  return (
    <Modal
      title={t('devices.toSub.title')}
      open
      onClose={onClose}
      busy={busy}
      maxWidth={440}
      actions={(
        <Button variant="primary" onClick={() => void register()} loading={busy}>
          {t('devices.toSub.confirm')}
        </Button>
      )}
    >
      <Notice tone="warning" style={{ marginBottom: 'var(--space-3)' }}>
        {t('devices.toSub.lead')}
        <ul className="device-consequences">
          {(['lost', 'last', 'back'] as const).map((line) => <li key={line}>{t(`devices.toSub.${line}`)}</li>)}
        </ul>
        <DocsLink page="devices" section={UI_TOKEN_SECTION} label={t('devices.toSub.docs')} />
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
