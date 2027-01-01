import { useTranslation } from 'react-i18next';
import type { WorkflowRunProgress } from '@azito/contract';
import { callApiWithStatus } from '../../api/contractClient';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import { useActionStore } from '../actions/useWaitingItems';
import { useOpenActions } from '../frame/next/useOpenActions';
import { useOpenThread } from '../frame/next/useOpenThread';
import { Button, Notice, VisibleText } from '../ui';
import { useSectionRead } from './activity/useThreadActivity';
import type { ThreadDetail } from './threadTypes';

interface BatchOwnerNoticeProps {
  threadId: number;
  parent: { id: number; title: string };
  batch: NonNullable<ThreadDetail['batch']>;
  isVisible: boolean;
}

/** Heads a sub-thread a batch of its parent holds: where the batch is with it, and the answer it waits for. */
export default function BatchOwnerNotice({ threadId, parent, batch, isVisible }: BatchOwnerNoticeProps) {
  const { t } = useTranslation('workspace');
  const openThread = useOpenThread();
  const openActions = useOpenActions();
  const store = useActionStore();
  const run = useSectionRead<WorkflowRunProgress>(
    `batch-of:${parent.id}:${batch.runId}`,
    isVisible,
    () => callApiWithStatus('GET /api/threads/:id/workflow-runs/:runId', { params: { id: String(parent.id), runId: String(batch.runId) } }),
    { poll: false },
  );
  // The batch writes about the parent's run, and the sub-thread's own run about itself.
  useNotificationChannel({
    onThreadUpdated: (id) => { if (id === parent.id || id === threadId) run.request(); },
    onActionUpdated: ({ threadId: id }) => { if (id === parent.id || id === threadId) run.request(); },
  });
  const item = run.data?.steps.flatMap((step) => step.items ?? []).find((each) => each.threadId === threadId);
  const said = batch.state === 'done' ? 'thread.batch.afterDone' : batch.state === 'skipped' ? 'thread.batch.afterSkipped' : 'thread.batch.notice';
  const waiting = item?.waitingItem ?? null;
  return (
    <div className="thread-notice">
      <Notice tone="info" action={(
        <div className="thread-batch-actions">
          {waiting && (
            <Button size="sm" variant="primary" onClick={() => {
              // The parent's list has those of its sub-threads too.
              store.requestOpen(waiting, parent.id);
              openActions({ threadId: parent.id });
            }}
            >
              {t('thread.batch.answer')}
            </Button>
          )}
          <Button size="sm" onClick={() => openThread({ threadId: parent.id, title: parent.title, showRun: batch.runId, focus: true })}>
            {t('thread.batch.open')}
          </Button>
        </div>
      )}
      sub={item?.current ? <VisibleText text={t('thread.batch.now', { step: item.current.label })} oneLine /> : undefined}
      >
        {t(said, { title: parent.title })}
      </Notice>
    </div>
  );
}
