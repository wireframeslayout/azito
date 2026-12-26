import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { setUiToken, validateTokenInput } from '../../../api/token';
import { UI_TOKEN_SECTION } from '../../../lib/docsUrl';
import FormField from '../../FormField';
import Modal from '../../Modal';
import { Button, DocsLink, FormInput } from '../../ui';
import { checkUiToken } from './checkUiToken';

/** Turns a sub-client back into a management client. The device's own token is given up only once the hub has taken the UI token. */
export default function BecomeManagementDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation(['settings', 'common']);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inputId = useId();

  const change = async () => {
    const input = validateTokenInput(value);
    if (!input.ok) {
      setError(t(input.reason === 'empty' ? 'common:tokenGate.tokenRequired' : 'common:tokenGate.invalidChars'));
      return;
    }
    setBusy(true);
    setError('');
    const answer = await checkUiToken(input.token);
    if (answer === 'uiToken') {
      if (setUiToken(input.token)) {
        // Reloaded, so that every connection is made again with the new token.
        window.location.reload();
        return;
      }
      setError(t('common:tokenGate.pairing.cannotStore'));
    } else {
      setError(t(`devices.toManagement.${answer}`));
    }
    setBusy(false);
  };

  return (
    <Modal
      title={t('devices.toManagement.title')}
      open
      onClose={onClose}
      busy={busy}
      maxWidth={440}
      actions={(
        <Button variant="primary" onClick={() => void change()} loading={busy}>
          {t('devices.toManagement.confirm')}
        </Button>
      )}
    >
      <p className="device-dialog-text">{t('devices.toManagement.body')}</p>
      <form onSubmit={(e) => { e.preventDefault(); if (!busy) void change(); }}>
        <FormField label={t('devices.toManagement.token')} htmlFor={inputId} error={error || undefined}>
          <FormInput
            id={inputId}
            type="password"
            autoComplete="off"
            placeholder="AZITO_UI_TOKEN"
            value={value}
            onChange={(e) => { setValue(e.target.value); setError(''); }}
            autoFocus
            aria-invalid={error !== ''}
            aria-describedby={error ? `${inputId}-error` : undefined}
          />
        </FormField>
      </form>
      <p className="device-dialog-text">
        {t('devices.toManagement.where')} <DocsLink page="devices" section={UI_TOKEN_SECTION} label={t('devices.toManagement.docs')} />
      </p>
      <p className="device-dialog-text">{t('devices.toManagement.left')}</p>
    </Modal>
  );
}
