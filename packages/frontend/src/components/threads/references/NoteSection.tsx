import { useContext, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../api/contractClient';
import { useIsReadOnly } from '../../../hooks/useAuthSelf';
import { focusWhenUsable } from '../../frame/next/tabs/focusWhenUsable';
import { Button, LoadingState, Notice } from '../../ui';
import type { ActivityHost } from '../activity/threadActivityContext';
import { useActivityNotices, useSectionRead } from '../activity/useThreadActivity';
import NoteEditor, { type NoteRestore } from './NoteEditor';
import NoteHistory from './NoteHistory';
import NoteView from './NoteView';
import type { ThreadNote } from './ThreadNoteBackend';

interface NoteSectionProps {
  host: ActivityHost;
  isVisible: boolean;
  /** Whether something written here is not saved. */
  onDirtyChange: (dirty: boolean) => void;
}

/** The note of a thread: read, written and looked back through. */
export default function NoteSection({ host, isVisible, onDirtyChange }: NoteSectionProps) {
  const { t } = useTranslation('workspace');
  const readOnly = useIsReadOnly();
  const id = String(host.threadId);
  const note = useSectionRead<ThreadNote>(id, isVisible, () => callApiWithStatus('GET /api/threads/:id/note', { params: { id } }), { poll: false });
  useActivityNotices(host, ['note'], note.request);
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const [restore, setRestore] = useState<NoteRestore | null>(null);
  const restores = useRef(0);
  const editButton = useRef<HTMLButtonElement>(null);
  const { data, error } = note;
  const archived = !!host.detail.data && host.detail.data.archivedAt !== null;
  const gone = host.detail.error?.code === 'thread_not_found';
  const locked = archived || gone || readOnly;

  const close = () => {
    setEditing(false);
    setRestore(null);
    note.refresh();
    focusWhenUsable(() => editButton.current);
  };
  const restoreVersion = (body: string, base: ThreadNote) => {
    setHistory(false);
    setEditing(true);
    setRestore({ body, base, seq: ++restores.current });
  };

  return (
    <section className="references-memo" aria-labelledby={`references-memo-${id}`}>
      <div className="note-head">
        <h3 id={`references-memo-${id}`} className="references-subtitle">{t('threadActivity.kind.note')}</h3>
        <div className="note-actions">
          {data && data.version > 0 && <Button size="sm" variant="ghost" onClick={() => setHistory(true)}>{t('threadReferences.note.history.title')}</Button>}
          {data && !editing && !locked && <Button ref={editButton} size="sm" onClick={() => setEditing(true)}>{t('threadReferences.note.edit')}</Button>}
        </div>
      </div>
      {error && (
        <Notice tone="danger" role="alert" action={<Button size="sm" onClick={() => note.refresh()}>{t('threadReferences.retry')}</Button>}>
          {t('threadReferences.note.loadFailed')}
        </Notice>
      )}
      {editing
        ? (
          <NoteEditor threadId={host.threadId} latest={data} archived={archived} gone={gone} restore={restore}
            onRestoreDone={() => setRestore(null)} onDirtyChange={onDirtyChange} onRefused={() => host.detail.refresh()}
            onSaved={() => note.refresh()} onClose={close}
          />
        )
        : data ? <NoteView note={data} /> : !error && <LoadingState />}
      {history && data && (
        <NoteHistory threadId={host.threadId} current={data} canRestore={!locked} onRestore={restoreVersion} onClose={() => setHistory(false)} />
      )}
    </section>
  );
}
