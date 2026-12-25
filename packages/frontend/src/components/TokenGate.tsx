import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { FormInput } from './ui/FormInput';
import { Button } from './ui/Button';
import { hasUiToken, setUiToken, validateTokenInput, type TokenClearedDetail } from '../api/token';
import { Notice } from './ui/Notice';

interface TokenGateProps {
  children: React.ReactNode;
}

export function TokenGate({ children }: TokenGateProps) {
  const { t } = useTranslation('common');
  const [authenticated, setAuthenticated] = useState(hasUiToken());
  const [inputValue, setInputValue] = useState('');
  const [error, setError] = useState('');
  // The toast about a refused operation unmounts with the app, so the prompt itself says why it is back.
  const [refusedOperation, setRefusedOperation] = useState<string | null>(null);

  useEffect(() => {
    const handler = (event: Event) => {
      const reason = (event as CustomEvent<TokenClearedDetail | null | undefined>).detail;
      const signedIn = hasUiToken();
      setAuthenticated(signedIn);
      if (reason) setRefusedOperation(reason.refusedOperation);
      else if (signedIn) setRefusedOperation(null);
    };
    window.addEventListener('azito:token-changed', handler);
    return () => window.removeEventListener('azito:token-changed', handler);
  }, []);

  const handleSubmit = useCallback(() => {
    const result = validateTokenInput(inputValue);
    if (!result.ok) {
      setError(t(result.reason === 'empty' ? 'tokenGate.tokenRequired' : 'tokenGate.invalidChars'));
      return;
    }
    setUiToken(result.token);
    setInputValue('');
    setError('');
  }, [inputValue, t]);

  if (authenticated) return <>{children}</>;

  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      background: 'var(--bg)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 200,
      padding: 16,
    }}>
      <div className="raised-surface" style={{
        background: 'var(--bg-elevated)',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-md)',
        padding: 24,
        width: '100%',
        maxWidth: 400,
      }}>
        <h2 style={{ fontSize: 'var(--font-xl)', marginBottom: 8 }}>{t('tokenGate.title')}</h2>
        <p id="token-gate-instruction" style={{ fontSize: 'var(--font-base)', color: 'var(--text-dim)', marginBottom: 4 }}>
          {t('tokenGate.instruction')}
        </p>
        <p style={{ fontSize: 'var(--font-sm)', color: 'var(--text-dim)', marginBottom: 16 }}>
          {t('tokenGate.storageDuration')}
        </p>
        {refusedOperation !== null && (
          <Notice tone="warning" style={{ marginBottom: 'var(--space-3)' }}>
            {t('errors.operatorRequired', { operation: refusedOperation })}
          </Notice>
        )}
        <form onSubmit={(e) => { e.preventDefault(); handleSubmit(); }}>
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
          {error && (
            <p id="token-gate-error" role="alert" style={{ color: 'var(--danger)', fontSize: 'var(--font-sm)', marginTop: 4 }}>
              {error}
            </p>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
            <Button variant="primary" type="submit">{t('actions.connect')}</Button>
          </div>
        </form>
      </div>
    </div>
  );
}
