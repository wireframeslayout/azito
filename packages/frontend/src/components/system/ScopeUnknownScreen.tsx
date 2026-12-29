import { useTranslation } from 'react-i18next';
import { clearUiToken } from '../../api/token';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import type { BlockedScreenProps } from '../../hooks/useAuthSelf';
import PairingOffer from '../PairingOffer';
import { Button, Notice } from '../ui';

/** In place of the app while a device token's scope was never learnt: what is kept in this browser may be more than it may see. */
export default function ScopeUnknownScreen({ onRetry, checking }: BlockedScreenProps) {
  const { t } = useTranslation('common');
  return (
    <div className="scope-unknown">
      <Notice
        tone="warning"
        role="alert"
        sub={t('scopeUnknown.hint')}
        action={(
          <div className="scope-unknown-actions">
            <Button variant="primary" onClick={onRetry} loading={checking}>{t('scopeUnknown.retry')}</Button>
            {/* Back to the token prompt; what is kept stays. */}
            <Button onClick={() => clearUiToken()}>{t('scopeUnknown.otherKey')}</Button>
          </div>
        )}
      >
        {t('scopeUnknown.lead')}
      </Notice>
      {/* The offer is a dialog, which needs the hotkeys that the app's layout provides elsewhere. */}
      <HotkeyProvider>
        <PairingOffer />
      </HotkeyProvider>
    </div>
  );
}
