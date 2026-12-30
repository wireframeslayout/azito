import { useTranslation } from 'react-i18next';
import { useOpenThread } from '../frame/next/useOpenThread';
import KeptWorktreeText from '../workspace/KeptWorktreeText';
import { Button, Notice } from '../ui';
import { threadErrorText } from './threadErrors';
import type { ThreadArchive } from './useThreadArchive';

const PROGRESS = { reading: 'thread.checking', archive: 'thread.archiving', unarchive: 'thread.restoring' } as const;

interface ThreadFailureNoticeProps {
  archive: ThreadArchive;
  /** Of the thread the failure is about: offered when it has to be restored first. */
  parent: { id: number; title: string | null } | null;
}

/** What became of the last archiving or restoring: under way, refused, or not known. */
export default function ThreadFailureNotice({ archive, parent }: ThreadFailureNoticeProps) {
  const { t } = useTranslation(['workspace', 'chat', 'common']);
  const openThread = useOpenThread();
  const { busy, failure, unknown, kept, dismiss } = archive;

  if (busy) return <p className="thread-progress" role="status">{t(PROGRESS[busy])}</p>;
  const close = <Button size="sm" onClick={dismiss}>{t('common:actions.close')}</Button>;
  if (unknown) {
    return (
      <div className="thread-notice">
        <Notice tone="warning" action={close}>{t(unknown.checked ? 'thread.notDoneYet' : 'thread.noAnswer')}</Notice>
      </div>
    );
  }
  if (!failure) {
    if (kept.length === 0) return null;
    return (
      <div className="thread-notice">
        <Notice tone="warning" action={close}>
          {t('workflow.kept.title')}
          <ul className="thread-kept">
            {kept.map((worktree) => <li key={`${worktree.threadId}:${worktree.path}`}><KeptWorktreeText worktree={worktree} /></li>)}
          </ul>
        </Notice>
      </div>
    );
  }
  const openParent = failure.code === 'parent_archived' && parent
    ? <Button size="sm" onClick={() => openThread({ threadId: parent.id, title: parent.title })}>{t('thread.openParent')}</Button>
    : null;
  return (
    <div className="thread-notice">
      <Notice
        tone="danger"
        role="alert"
        action={<div className="chat-actions">{openParent}{close}</div>}
      >
        {threadErrorText(t, failure)}
      </Notice>
    </div>
  );
}
