import { useTranslation } from 'react-i18next';
import { useAuthSelf } from '../hooks/useAuthSelf';
import { Notice } from './ui';

/** Says up front that this device can only look, so that a refused button is not a surprise. */
export default function ReadOnlyBanner() {
  const { t } = useTranslation('common');
  const { self } = useAuthSelf();
  if (self?.kind !== 'client' || self.client.scope !== 'read') return null;
  return (
    <Notice tone="info" style={{ borderRadius: 0, flexShrink: 0 }}>
      {t('readOnly.banner')}
    </Notice>
  );
}
