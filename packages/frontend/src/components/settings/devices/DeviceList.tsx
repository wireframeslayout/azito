import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { callApi } from '../../../api/contractClient';
import { useApi } from '../../../hooks/useApi';
import { useToast } from '../../../hooks/useToast';
import { failureOf } from '../../../lib/failureReason';
import type { Client } from '../../../types/client';
import ConfirmDialog from '../../ConfirmDialog';
import { Button, EmptyState, LoadingState, Notice, SectionHeader, ToggleField } from '../../ui';
import AddDeviceDialog from './AddDeviceDialog';
import DeviceRow from './DeviceRow';
import RenameDeviceDialog from './RenameDeviceDialog';
import RotateUiTokenGuide from './RotateUiTokenGuide';
import TokenDialog from './TokenDialog';

type Pending = { action: 'revoke' | 'reissue'; client: Client };

export default function DeviceList({ current }: { current: ReactNode }) {
  const { t } = useTranslation(['settings', 'common']);
  const { showToast } = useToast();
  const { data, loading, error, refresh } = useApi<Client[]>('/clients');
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Client | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);

  const clients = Array.isArray(data) ? data : null;
  const active = clients?.filter((c) => c.revokedAt === null) ?? [];
  const revokedCount = (clients?.length ?? 0) - active.length;

  const confirm = async () => {
    if (!pending) return;
    const { action, client } = pending;
    setBusy(true);
    const path = { params: { id: String(client.id) } };
    const request = (action === 'revoke'
      ? callApi('POST /api/clients/:id/revoke', path)
      : callApi('POST /api/clients/:id/token', path)) as Promise<unknown> as Promise<{ token?: string }>;
    const failure = await failureOf(request);
    setBusy(false);
    setPending(null);
    if (failure) {
      showToast(t(`devices.${action}Failed`, { error: failure }), { error: true });
    } else if (action === 'reissue') {
      const { token } = await request;
      if (token) setIssued({ name: client.name, token });
    } else {
      showToast(t('devices.revokedToast', { name: client.name }));
    }
    refresh();
  };

  const body = () => {
    // A reload keeps the list on screen.
    if (loading && !clients) return <LoadingState />;
    if (!loading && (error || !clients)) {
      return (
        <Notice tone="danger" role="alert" action={<Button size="sm" onClick={refresh}>{t('devices.retry')}</Button>}>
          {t('devices.loadFailed')}
        </Notice>
      );
    }
    const shown = showRevoked ? clients ?? [] : active;
    if (shown.length === 0) return <EmptyState title={t('devices.empty')} description={t('devices.emptyDescription')} />;
    return (
      <ul className="device-list">
        {shown.map((client) => (
          <DeviceRow
            key={client.id}
            client={client}
            onRename={setRenaming}
            onReissue={(c) => setPending({ action: 'reissue', client: c })}
            onRevoke={(c) => setPending({ action: 'revoke', client: c })}
          />
        ))}
      </ul>
    );
  };

  return (
    <>
      {current}
      <div className="device-toolbar">
        <SectionHeader>{t('devices.registered')}</SectionHeader>
        <Button variant="primary" onClick={() => setAdding(true)}>{t('devices.add')}</Button>
      </div>
      <ol className="device-steps">
        {(['issue', 'enter', 'register'] as const).map((step) => <li key={step}>{t(`devices.addSteps.${step}`)}</li>)}
      </ol>
      {body()}
      {revokedCount > 0 && (
        <div className="device-revoked-toggle">
          <ToggleField label={t('devices.showRevoked', { count: revokedCount })} checked={showRevoked} onChange={setShowRevoked} />
        </div>
      )}
      {active.length > 0 && <RotateUiTokenGuide />}

      {adding && <AddDeviceDialog onClose={() => { setAdding(false); refresh(); }} onRegistered={refresh} />}
      {renaming && <RenameDeviceDialog client={renaming} onClose={() => setRenaming(null)} onRenamed={() => { setRenaming(null); refresh(); }} />}
      {issued && <TokenDialog name={issued.name} token={issued.token} onClose={() => setIssued(null)} />}
      <ConfirmDialog
        open={pending !== null}
        title={t(`devices.${pending?.action ?? 'revoke'}Title`)}
        message={t(`devices.${pending?.action ?? 'revoke'}Message`, { name: pending?.client.name })}
        confirmLabel={t(`devices.${pending?.action ?? 'revoke'}`)}
        loading={busy}
        onConfirm={() => void confirm()}
        onCancel={() => setPending(null)}
      />
    </>
  );
}
