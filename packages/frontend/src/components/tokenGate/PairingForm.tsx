import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormInput } from '../ui/FormInput';
import { Button } from '../ui/Button';
import { ToggleField } from '../ui/ToggleField';
import { canStoreToken, setUiToken } from '../../api/token';
import { discardPairingCode } from '../../lib/pairingLink';
import { guessDevice } from '../../lib/deviceIdentity';
import { claimPairingCode } from './claimPairingCode';
import UnsentWorkNotice, { useUnsentWork } from './UnsentWorkNotice';

/** Registering this device with a pairing code; the hub answers with the device's own token. */
interface PairingFormProps {
  initialCode: string;
  onRegistered?: () => void;
  /** Where the form is a dialog: its way out, beside the submit button. */
  onCancel?: () => void;
  /** While the registration is on its way, the surroundings must not be closed: the answer changes the token. */
  onSendingChange?: (sending: boolean) => void;
  /** Where the form's surroundings already say what it is for. */
  hideInstruction?: boolean;
}

export default function PairingForm({ initialCode, onRegistered, onCancel, onSendingChange, hideInstruction = false }: PairingFormProps) {
  const { t } = useTranslation('common');
  const [device] = useState(() => guessDevice(navigator.userAgent));
  const [code, setCode] = useState(initialCode);
  const [name, setName] = useState(() => device.name || t('tokenGate.pairing.defaultName'));
  // Which control the message is about: it is linked to that one only. A refusal by the hub is about the code.
  const [error, setError] = useState<{ field: 'code' | 'name' | 'neverExpires'; message: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [neverExpires, setNeverExpires] = useState(false);
  const unsent = useUnsentWork();

  const submit = async () => {
    if (!code.trim() || !name.trim()) {
      setError(code.trim()
        ? { field: 'name', message: t('tokenGate.pairing.nameRequired') }
        : { field: 'code', message: t('tokenGate.pairing.codeRequired') });
      return;
    }
    // Asked first: a device registered without its token being kept is of no use to anyone.
    if (!canStoreToken()) {
      setError({ field: 'code', message: t('tokenGate.pairing.cannotStore') });
      return;
    }
    // Before the code is used up: without localStorage the sign-in ends with the tab.
    if (neverExpires && !canStoreToken({ lasting: true })) {
      setError({ field: 'neverExpires', message: t('tokenGate.pairing.cannotKeep') });
      return;
    }
    if (unsent.hasGrown()) return;
    setSending(true);
    onSendingChange?.(true);
    setError(null);
    const outcome = await claimPairingCode({ code: code.trim(), name: name.trim(), kind: device.kind });
    setSending(false);
    onSendingChange?.(false);
    if (outcome.ok) {
      discardPairingCode();
      // The code is used up and the device registered by now, which the message has to say.
      if (!setUiToken(outcome.token, { neverExpires })) setError({ field: 'code', message: t('tokenGate.pairing.registeredNotStored') });
      else onRegistered?.();
    } else setError({ field: 'code', message: t(`tokenGate.pairing.${outcome.reason}`, outcome.reason === 'tooManyAttempts' ? { minutes: outcome.minutes } : undefined) });
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      {!hideInstruction && <p className="token-gate-instruction">{t('tokenGate.pairing.instruction')}</p>}
      <label className="token-gate-label" htmlFor="pairing-code">{t('tokenGate.pairing.code')}</label>
      <FormInput
        id="pairing-code"
        className="token-gate-code"
        value={code}
        onChange={(e) => { setCode(e.target.value.toUpperCase()); setError(null); }}
        placeholder="XXXX-XXXX"
        autoComplete="one-time-code"
        autoCapitalize="characters"
        spellCheck={false}
        maxLength={16}
        autoFocus={!initialCode}
        aria-invalid={error?.field === 'code'}
        aria-describedby={error?.field === 'code' ? 'pairing-error' : undefined}
      />
      <label className="token-gate-label" htmlFor="pairing-name">{t('tokenGate.pairing.name')}</label>
      <FormInput
        id="pairing-name"
        value={name}
        onChange={(e) => { setName(e.target.value); setError(null); }}
        maxLength={64}
        aria-invalid={error?.field === 'name'}
        aria-describedby={error?.field === 'name' ? 'pairing-error' : undefined}
      />
      <div className="token-gate-option">
        <ToggleField
          checked={neverExpires}
          onChange={(next) => { setNeverExpires(next); setError(null); }}
          error={error?.field === 'neverExpires' ? error.message : undefined}
          disabled={sending}
          label={t('tokenGate.pairing.neverExpires')}
          description={t('tokenGate.pairing.neverExpiresHint')}
        />
      </div>
      {error && error.field !== 'neverExpires' && <p id="pairing-error" role="alert" className="token-gate-error">{error.message}</p>}
      <UnsentWorkNotice work={unsent.work} />
      <div className="token-gate-actions">
        {onCancel && <Button type="button" onClick={onCancel} disabled={sending}>{t('actions.cancel')}</Button>}
        <Button variant="primary" type="submit" loading={sending} loadingLabel={t('tokenGate.pairing.registering')}>
          {t('tokenGate.pairing.register')}
        </Button>
      </div>
    </form>
  );
}
