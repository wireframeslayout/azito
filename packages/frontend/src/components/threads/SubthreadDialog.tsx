import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { refusalOf } from '../chat/sessionErrors';
import FormField from '../FormField';
import Modal from '../Modal';
import { Button, FormInput } from '../ui';
import ProjectChoice from './ProjectChoice';
import { threadErrorText } from './threadErrors';
import type { ThreadDetail } from './threadTypes';

interface SubthreadDialogProps {
  parent: Pick<ThreadDetail, 'id' | 'projectId'>;
  onClose: () => void;
  onCreated: (thread: ThreadDetail) => void;
  /** The subthread is of the parent's project, with no other to choose. */
  lockProject?: boolean;
}

export default function SubthreadDialog({ parent, onClose, onCreated, lockProject = false }: SubthreadDialogProps) {
  const { t } = useTranslation(['workspace', 'chat', 'common']);
  const [title, setTitle] = useState('');
  const [projectId, setProjectId] = useState(parent.projectId);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  const titleId = useId();
  const projectFieldId = useId();

  const create = async () => {
    if (running.current || projectId === null) return;
    if (!title.trim()) {
      setError(t('thread.titleRequired'));
      return;
    }
    running.current = true;
    setSaving(true);
    setError('');
    try {
      const { status, body } = await callApiWithStatus('POST /api/threads/:id/subthreads', {
        params: { id: String(parent.id) }, body: { title: title.trim(), projectId },
      });
      if (status === 201) {
        onCreated(body as ThreadDetail);
        return;
      }
      setError(threadErrorText(t, refusalOf(body) ?? { error: `HTTP ${status}` }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    running.current = false;
    setSaving(false);
  };

  return (
    <Modal
      title={t('thread.newSubthread')}
      open
      onClose={onClose}
      busy={saving}
      maxWidth={440}
      actions={(
        <Button variant="primary" onClick={() => void create()} loading={saving} disabled={projectId === null}>
          {t('common:actions.create')}
        </Button>
      )}
    >
      <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <FormField label={t('thread.title')} htmlFor={titleId} error={error || undefined}>
          <FormInput
            id={titleId}
            value={title}
            onChange={(e) => { setTitle(e.target.value); setError(''); }}
            maxLength={200}
            aria-invalid={error !== ''}
            aria-describedby={error ? `${titleId}-error` : undefined}
          />
        </FormField>
        {!lockProject && (
          <FormField label={t('thread.project')} htmlFor={projectFieldId}>
            <ProjectChoice variant="field" id={projectFieldId} value={projectId} onChange={setProjectId} />
          </FormField>
        )}
      </form>
    </Modal>
  );
}
