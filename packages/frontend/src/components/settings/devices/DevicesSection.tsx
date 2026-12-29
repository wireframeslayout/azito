import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthSelf } from '../../../hooks/useAuthSelf';
import { Badge, Button, LoadingState, Notice, CopyableCommand } from '../../ui';
import BecomeManagementDialog from './BecomeManagementDialog';
import BecomeSubClientDialog from './BecomeSubClientDialog';
import DeviceList from './DeviceList';
import SignInExpiry from './SignInExpiry';
import './devices.css';

/**
 * Devices, in two roles: a management client is signed in with the UI token and may see, add and revoke devices; a sub-client is a
 * registered device, and is told where that is done and how to become a management client.
 */
export default function DevicesSection() {
  const { t } = useTranslation('settings');
  const { self, loading, failed, refresh } = useAuthSelf();
  const [changing, setChanging] = useState(false);

  if (loading) return <LoadingState />;
  if (failed || !self) {
    return (
      <Notice tone="danger" role="alert" action={<Button size="sm" onClick={refresh}>{t('devices.retry')}</Button>}>
        {t('devices.loadFailed')}
      </Notice>
    );
  }

  const management = self.kind === 'operator';
  const current = (
    <div className="device-card">
      <div className="device-main">
        <div className="device-name">
          {management ? t('devices.uiTokenDevice') : self.client.name}
          <Badge>{t('devices.thisDevice')}</Badge>
          <Badge tone="accent">{t(management ? 'devices.roles.management' : 'devices.roles.sub')}</Badge>
        </div>
        <div className="device-meta">
          {management ? t('devices.uiTokenMeta') : t('devices.subMeta', { scope: t(`devices.scopes.${self.client.scope}.label`) })}
        </div>
      </div>
    </div>
  );

  if (management) {
    return (
      <>
        <DeviceList current={current} />
        {/* Last, and quiet: next to "This browser" it looked like the first thing to press. */}
        <div className="device-leave">
          <p className="device-meta">{t('devices.toSub.hint')}</p>
          <Button size="sm" variant="ghost" onClick={() => setChanging(true)}>{t('devices.toSub.title')}</Button>
        </div>
        {changing && <BecomeSubClientDialog onClose={() => setChanging(false)} />}
      </>
    );
  }
  return (
    <>
      {current}
      <SignInExpiry />
      <Notice
        tone="info"
        style={{ marginTop: 'var(--space-3)' }}
        sub={t('devices.restrictedWhere')}
        action={<Button size="sm" onClick={() => setChanging(true)}>{t('devices.toManagement.title')}</Button>}
      >
        {t('devices.restricted')}
      </Notice>
      <p className="device-meta device-commands-label">{t('devices.restrictedCommands')}</p>
      <div className="device-commands">
        <CopyableCommand command="azito client list" />
        <CopyableCommand command="azito pair" />
      </div>
      {changing && <BecomeManagementDialog onClose={() => setChanging(false)} />}
    </>
  );
}
