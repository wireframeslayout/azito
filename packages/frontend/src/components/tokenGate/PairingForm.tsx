import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormInput } from '../ui/FormInput';
import { Button } from '../ui/Button';
import { setUiToken } from '../../api/token';
import { guessDevice } from '../../lib/deviceIdentity';
import { claimPairingCode } from './claimPairingCode';

/** Registering this device with a pairing code; the hub answers with the device's own token. */
export default function PairingForm({ initialCode }: { initialCode: string }) {
  const { t } = useTranslation('common');
  const [device] = useState(() => guessDevice(navigator.userAgent));
  const [code, setCode] = useState(initialCode);
  const [name, setName] = useState(() => device.name || t('tokenGate.pairing.defaultName'));
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  const submit = async () => {
    if (!code.trim() || !name.trim()) {
      setError(t(code.trim() ? 'tokenGate.pairing.nameRequired' : 'tokenGate.pairing.codeRequired'));
      return;
    }
    setSending(true);
    setError('');
    const outcome = await claimPairingCode({ code: code.trim(), name: name.trim(), kind: device.kind });
    setSending(false);
    if (outcome.ok) setUiToken(outcome.token);
    else setError(t(`tokenGate.pairing.${outcome.reason}`, outcome.reason === 'tooManyAttempts' ? { minutes: outcome.minutes } : undefined));
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <p className="token-gate-instruction">{t('tokenGate.pairing.instruction')}</p>
      <label className="token-gate-label" htmlFor="pairing-code">{t('tokenGate.pairing.code')}</label>
      <FormInput
        id="pairing-code"
        className="token-gate-code"
        value={code}
        onChange={(e) => { setCode(e.target.value.toUpperCase()); setError(''); }}
        placeholder="XXXX-XXXX"
        autoComplete="one-time-code"
        autoCapitalize="characters"
        spellCheck={false}
        maxLength={16}
        autoFocus={!initialCode}
        aria-invalid={error !== ''}
        aria-describedby={error ? 'pairing-error' : undefined}
      />
      <label className="token-gate-label" htmlFor="pairing-name">{t('tokenGate.pairing.name')}</label>
      <FormInput id="pairing-name" value={name} onChange={(e) => { setName(e.target.value); setError(''); }} maxLength={64} />
      {error && <p id="pairing-error" role="alert" className="token-gate-error">{error}</p>}
      <div className="token-gate-actions">
        <Button variant="primary" type="submit" loading={sending} loadingLabel={t('tokenGate.pairing.registering')}>
          {t('tokenGate.pairing.register')}
        </Button>
      </div>
    </form>
  );
}
