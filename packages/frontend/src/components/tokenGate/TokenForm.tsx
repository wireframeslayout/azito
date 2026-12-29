import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormInput } from '../ui/FormInput';
import { Button } from '../ui/Button';
import { setUiToken, validateTokenInput } from '../../api/token';
import UnsentWorkNotice, { useUnsentWork } from './UnsentWorkNotice';

/** Signing in by pasting the UI token. */
export default function TokenForm() {
  const { t } = useTranslation('common');
  const [inputValue, setInputValue] = useState('');
  const [error, setError] = useState('');
  const unsent = useUnsentWork();

  const handleSubmit = () => {
    const result = validateTokenInput(inputValue);
    if (!result.ok) {
      setError(t(result.reason === 'empty' ? 'tokenGate.tokenRequired' : 'tokenGate.invalidChars'));
      return;
    }
    if (unsent.hasGrown()) return;
    if (!setUiToken(result.token)) setError(t('tokenGate.pairing.cannotStore'));
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); handleSubmit(); }}>
      <p id="token-gate-instruction" className="token-gate-instruction">{t('tokenGate.instruction')}</p>
      <FormInput
        type="password"
        placeholder="AZITO_UI_TOKEN"
        value={inputValue}
        onChange={(e) => { setInputValue(e.target.value); setError(''); }}
        autoFocus
        aria-labelledby="token-gate-instruction"
        aria-invalid={error !== ''}
        aria-describedby={error ? 'token-gate-error' : undefined}
      />
      {error && <p id="token-gate-error" role="alert" className="token-gate-error">{error}</p>}
      <UnsentWorkNotice work={unsent.work} />
      <div className="token-gate-actions">
        <Button variant="primary" type="submit">{t('actions.connect')}</Button>
      </div>
    </form>
  );
}
