import { useTranslation } from 'react-i18next';
import { useOpenThread } from '../frame/next/useOpenThread';
import { Button, Notice } from '../ui';

/** Heads a sub-thread a batch of its parent holds. */
export default function BatchOwnerNotice({ parent }: { parent: { id: number; title: string } }) {
  const { t } = useTranslation('workspace');
  const openThread = useOpenThread();
  return (
    <div className="thread-notice">
      <Notice tone="info" action={(
        <Button size="sm" onClick={() => openThread({ threadId: parent.id, title: parent.title, focus: true })}>{t('thread.batch.open')}</Button>
      )}
      >
        {t('thread.batch.notice', { title: parent.title })}
      </Notice>
    </div>
  );
}
