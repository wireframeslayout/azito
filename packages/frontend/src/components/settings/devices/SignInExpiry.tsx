import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { isTokenNeverExpiring, setDeviceTokenExpiry, subscribeTokenExpiry } from '../../../api/token';
import { Notice, ToggleField } from '../../ui';

/** A sub-client's own choice of how long it stays signed in. Kept in this browser only: the hub is not asked. */
export default function SignInExpiry() {
  const { t } = useTranslation('settings');
  const neverExpires = useSyncExternalStore(subscribeTokenExpiry, isTokenNeverExpiring);
  // What was asked for and could not be saved.
  const [refused, setRefused] = useState<boolean | null>(null);
  // Another tab has made the change since: dropped for good, so that it does not come back when the value changes again.
  if (refused === neverExpires) setRefused(null);

  const change = (next: boolean) => setRefused(setDeviceTokenExpiry(next) ? null : next);

  return (
    <>
      <div className="device-card device-expiry">
        <div className="device-main">
          <ToggleField
            checked={neverExpires}
            onChange={change}
            label={t('devices.expiry.label')}
            description={t(neverExpires ? 'devices.expiry.never' : 'devices.expiry.standard')}
          />
        </div>
      </div>
      {refused !== null && <Notice tone="danger" role="alert" style={{ marginTop: 'var(--space-2)' }}>{t('devices.expiry.failed')}</Notice>}
    </>
  );
}
