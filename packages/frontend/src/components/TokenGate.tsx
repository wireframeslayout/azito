import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { hasUiToken, type TokenClearedDetail } from '../api/token';
import { Notice } from './ui/Notice';
import { SegmentedToggle } from './ui/SegmentedToggle';
import TokenForm from './tokenGate/TokenForm';
import PairingForm from './tokenGate/PairingForm';
import { openedPairingCode } from '../lib/pairingLink';

interface TokenGateProps {
  children: React.ReactNode;
}

export function TokenGate({ children }: TokenGateProps) {
  const { t } = useTranslation('common');
  const [authenticated, setAuthenticated] = useState(hasUiToken());
  // Read even when signed in, so that a code in the address never stays there.
  const [pairingCode] = useState(openedPairingCode);
  const [method, setMethod] = useState<'pair' | 'token'>(pairingCode ? 'pair' : 'token');
  // The toast about a refused operation unmounts with the app, so the prompt itself says why it is back.
  const [cleared, setCleared] = useState<TokenClearedDetail | null>(null);

  useEffect(() => {
    const handler = (event: Event) => {
      const reason = (event as CustomEvent<TokenClearedDetail | null | undefined>).detail;
      const signedIn = hasUiToken();
      setAuthenticated(signedIn);
      if (reason) setCleared(reason);
      else if (signedIn) setCleared(null);
      // A device that was revoked comes back with a new code, not with the UI token.
      if (reason && 'deviceRevoked' in reason) setMethod('pair');
    };
    window.addEventListener('azito:token-changed', handler);
    return () => window.removeEventListener('azito:token-changed', handler);
  }, []);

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
      padding: 'var(--space-4)',
      overflow: 'auto',
    }}>
      <div className="raised-surface" style={{
        background: 'var(--bg-elevated)',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-md)',
        padding: 24,
        width: '100%',
        maxWidth: 400,
      }}>
        <h2 style={{ fontSize: 'var(--font-xl)', marginBottom: 'var(--space-3)' }}>{t('tokenGate.title')}</h2>
        {cleared !== null && (
          <Notice tone="warning" style={{ marginBottom: 'var(--space-3)' }}>
            {'deviceRevoked' in cleared
              ? t('errors.deviceRevoked')
              : t('errors.operatorRequired', { operation: cleared.refusedOperation })}
          </Notice>
        )}
        <SegmentedToggle
          ariaLabel={t('tokenGate.methodLabel')}
          value={method}
          onChange={setMethod}
          options={[
            { value: 'token', label: t('tokenGate.methodToken') },
            { value: 'pair', label: t('tokenGate.methodPairing') },
          ]}
        />
        <div role="tabpanel" style={{ marginTop: 'var(--space-3)' }}>
          {method === 'token' ? <TokenForm /> : <PairingForm initialCode={pairingCode} />}
        </div>
        {/* The pairing form says its own: there the expiry can be chosen. */}
        {method === 'token' && (
          <p style={{ fontSize: 'var(--font-sm)', color: 'var(--text-dim)', marginTop: 'var(--space-3)' }}>
            {t('tokenGate.storageDuration')}
          </p>
        )}
      </div>
    </div>
  );
}
