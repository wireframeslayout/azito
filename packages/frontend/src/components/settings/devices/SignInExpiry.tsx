import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isTokenNeverExpiring, setDeviceTokenExpiry } from '../../../api/token';
import { Notice, ToggleField } from '../../ui';

/** A sub-client's own choice of how long it stays signed in. Kept in this browser only: the hub is not asked. */
export default function SignInExpiry() {
  const { t } = useTranslation('settings');
  const [neverExpires, setNeverExpires] = useState(isTokenNeverExpiring);
  const [failed, setFailed] = useState(false);

  const change = (next: boolean) => {
    const saved = setDeviceTokenExpiry(next);
    setFailed(!saved);
    if (saved) setNeverExpires(next);
  };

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
      {failed && <Notice tone="danger" role="alert" style={{ marginTop: 'var(--space-2)' }}>{t('devices.expiry.failed')}</Notice>}
    </>
  );
}
