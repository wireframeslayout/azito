import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthSelf } from '../../../hooks/useAuthSelf';
import { Badge, Button, LoadingState, Notice, CopyableCommand } from '../../ui';
import DeviceList from './DeviceList';
import RegisterThisDeviceDialog from './RegisterThisDeviceDialog';
import RotateUiTokenGuide from './RotateUiTokenGuide';
import './devices.css';

/** Registered devices. Only a screen signed in with the UI token may see or change them; a device is told where that is done. */
export default function DevicesSection() {
  const { t } = useTranslation('settings');
  const { self, loading, failed, refresh } = useAuthSelf();
  const [registering, setRegistering] = useState(false);

  if (loading) return <LoadingState />;
  if (failed || !self) {
    return (
      <Notice tone="danger" role="alert" action={<Button size="sm" onClick={refresh}>{t('devices.retry')}</Button>}>
        {t('devices.loadFailed')}
      </Notice>
    );
  }

  const current = (
    <div className="device-card">
      <div className="device-main">
        <div className="device-name">
          {self.kind === 'client' ? self.client.name : t('devices.uiTokenDevice')}
          <Badge tone="accent">{t('devices.thisDevice')}</Badge>
        </div>
        <div className="device-meta">
          {self.kind === 'client' ? t(`devices.scopes.${self.client.scope}.label`) : t('devices.uiTokenMeta')}
        </div>
      </div>
      {self.kind === 'operator' && (
        <div className="device-actions">
          <Button size="sm" onClick={() => setRegistering(true)}>{t('devices.registerThis.title')}</Button>
        </div>
      )}
    </div>
  );

  if (self.kind === 'operator') {
    return (
      <>
        <DeviceList current={current} />
        {registering && <RegisterThisDeviceDialog onClose={() => setRegistering(false)} />}
      </>
    );
  }
  return (
    <>
      {current}
      <Notice tone="info" style={{ marginTop: 'var(--space-3)' }} sub={t('devices.restrictedWhere')}>
        {t('devices.restricted')}
      </Notice>
      <div className="device-commands">
        <CopyableCommand command="azito client list" />
        <CopyableCommand command="azito pair" />
      </div>
      {/* The last step after registering this browser: it has to stay readable from here. */}
      {self.client.scope === 'operator' && <RotateUiTokenGuide />}
    </>
  );
}
