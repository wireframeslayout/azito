import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { refusalOf } from '../chat/sessionErrors';
import FormField from '../FormField';
import Modal from '../Modal';
import { Button, FormInput } from '../ui';
import { threadErrorText } from './threadErrors';

interface RenameThreadDialogProps {
  threadId: number;
  /** As it was when the dialog was opened: what is being written is not replaced by a later name. */
  title: string;
  onClose: () => void;
  onRenamed: () => void;
}

export default function RenameThreadDialog({ threadId, title, onClose, onRenamed }: RenameThreadDialogProps) {
  const { t } = useTranslation(['workspace', 'chat', 'common']);
  const [name, setName] = useState(title);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  const nameId = useId();

  const save = async () => {
    if (running.current) return;
    if (!name.trim()) {
      setError(t('thread.titleRequired'));
      return;
    }
    running.current = true;
    setSaving(true);
    let failure: string | null = null;
    try {
      const { status, body } = await callApiWithStatus('PATCH /api/threads/:id', { params: { id: String(threadId) }, body: { title: name.trim() } });
      if (status !== 200) failure = threadErrorText(t, refusalOf(body) ?? { error: `HTTP ${status}` });
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    }
    running.current = false;
    setSaving(false);
    if (failure === null) onRenamed();
    else setError(t('common:errors.saveFailed', { error: failure }));
  };

  return (
    <Modal
      title={t('thread.rename')}
      open
      onClose={onClose}
      busy={saving}
      maxWidth={400}
      actions={(
        <Button variant="primary" onClick={() => void save()} loading={saving} loadingLabel={t('common:actions.saving')}>
          {t('common:actions.save')}
        </Button>
      )}
    >
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <FormField label={t('thread.title')} htmlFor={nameId} error={error || undefined}>
          <FormInput
            id={nameId}
            value={name}
            onChange={(e) => { setName(e.target.value); setError(''); }}
            maxLength={200}
            aria-invalid={error !== ''}
            aria-describedby={error ? `${nameId}-error` : undefined}
          />
        </FormField>
      </form>
    </Modal>
  );
}
