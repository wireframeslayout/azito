import { useTranslation } from 'react-i18next';
import { Button, Notice } from '../ui';

interface ScopeUnknownScreenProps {
  onRetry: () => void;
  checking: boolean;
}

/** In place of the app while a device token's scope was never learnt: what is kept in this browser may be more than it may see. */
export default function ScopeUnknownScreen({ onRetry, checking }: ScopeUnknownScreenProps) {
  const { t } = useTranslation('common');
  return (
    <div className="scope-unknown">
      <Notice
        tone="warning"
        role="alert"
        sub={t('scopeUnknown.hint')}
        action={<Button variant="primary" onClick={onRetry} loading={checking}>{t('scopeUnknown.retry')}</Button>}
      >
        {t('scopeUnknown.lead')}
      </Notice>
    </div>
  );
}
