import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiAt } from '../../../api/contractClient';
import { failureOf } from '../../../lib/failureReason';
import type { Client } from '../../../types/client';
import FormField from '../../FormField';
import Modal from '../../Modal';
import { Button, FormInput } from '../../ui';

interface RenameDeviceDialogProps {
  client: Client;
  onClose: () => void;
  onRenamed: () => void;
}

export default function RenameDeviceDialog({ client, onClose, onRenamed }: RenameDeviceDialogProps) {
  const { t } = useTranslation(['settings', 'common']);
  const [name, setName] = useState(client.name);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const nameId = useId();

  const save = async () => {
    if (!name.trim()) {
      setError(t('devices.nameRequired'));
      return;
    }
    setSaving(true);
    const failure = await failureOf(callApiAt('PATCH /api/clients/:id', `/clients/${client.id}`, { body: { name: name.trim() } }));
    setSaving(false);
    if (failure) setError(t('common:errors.saveFailed', { error: failure }));
    else onRenamed();
  };

  return (
    <Modal
      title={t('devices.renameTitle')}
      open
      onClose={onClose}
      maxWidth={400}
      actions={(
        <Button variant="primary" onClick={() => void save()} loading={saving} loadingLabel={t('common:actions.saving')}>
          {t('common:actions.save')}
        </Button>
      )}
    >
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <FormField label={t('devices.name')} htmlFor={nameId} error={error || undefined}>
          <FormInput
            id={nameId}
            value={name}
            onChange={(e) => { setName(e.target.value); setError(''); }}
            maxLength={64}
            aria-invalid={error !== ''}
            aria-describedby={error ? `${nameId}-error` : undefined}
          />
        </FormField>
      </form>
    </Modal>
  );
}
