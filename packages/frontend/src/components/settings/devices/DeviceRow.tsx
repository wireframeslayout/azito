import { useTranslation } from 'react-i18next';
import { Badge, Button } from '../../ui';
import { formatDateTime } from '../../storage/entryText';
import type { Client } from '../../../types/client';

/** The hub stores UTC as `YYYY-MM-DD HH:MM:SS`. */
export function hubTime(value: string): string {
  return `${value.replace(' ', 'T')}Z`;
}

interface DeviceRowProps {
  client: Client;
  onRename: (client: Client) => void;
  onReissue: (client: Client) => void;
  onRevoke: (client: Client) => void;
}

export default function DeviceRow({ client, onRename, onReissue, onRevoke }: DeviceRowProps) {
  const { t, i18n } = useTranslation('settings');
  const revoked = client.revokedAt !== null;
  const lastUsed = client.lastUsedAt ? formatDateTime(hubTime(client.lastUsedAt), i18n.language) : t('devices.neverUsed');

  return (
    <li className={revoked ? 'device-card is-revoked' : 'device-card'}>
      <div className="device-main">
        <div className="device-name">
          {client.name}
          <Badge>{t(`devices.kinds.${client.kind}`)}</Badge>
          <Badge tone={client.scope === 'operator' ? 'accent' : 'neutral'}>{t(`devices.scopes.${client.scope}.label`)}</Badge>
          {revoked && <Badge tone="red">{t('devices.revoked')}</Badge>}
        </div>
        <div className="device-meta">{t('devices.lastUsed', { time: lastUsed })}</div>
      </div>
      {!revoked && (
        <div className="device-actions">
          <Button size="sm" onClick={() => onRename(client)} aria-label={t('devices.renameLabel', { name: client.name })}>{t('devices.rename')}</Button>
          <Button size="sm" onClick={() => onReissue(client)} aria-label={t('devices.reissueLabel', { name: client.name })}>{t('devices.reissue')}</Button>
          <Button size="sm" variant="danger" onClick={() => onRevoke(client)} aria-label={t('devices.revokeLabel', { name: client.name })}>{t('devices.revoke')}</Button>
        </div>
      )}
    </li>
  );
}
