import { useTranslation } from 'react-i18next';
import { pressValue } from '../../../../hooks/usePressGuard';
import { Button, Chip, CopyableCommand, VisibleText, WindowActivityIndicator, type ChipTone } from '../../../ui';
import { Icon, type IconName } from '../../../ui/Icon';
import { LeftAtPush } from '../StepFiles';
import BatchReason from './BatchReason';
import { isSettled, statusOf, type BatchItem, type ItemStatus } from './batchModel';

const STATUS: Record<ItemStatus, { tone: ChipTone; icon: IconName | null }> = {
  waiting: { tone: 'default', icon: null },
  running: { tone: 'accent', icon: null },
  merging: { tone: 'accent', icon: null },
  confirm: { tone: 'orange', icon: 'warning' },
  done: { tone: 'green', icon: 'circle-check' },
  carried: { tone: 'green', icon: 'circle-check' },
  skipped: { tone: 'default', icon: 'circle-stop' },
  deleted: { tone: 'default', icon: null },
  unfinished: { tone: 'default', icon: null },
};

type WaitingItem = NonNullable<BatchItem['waitingItem']>;

export interface BatchItemRowProps {
  item: BatchItem;
  /** The run the batch is a step of may still move on. */
  active: boolean;
  /** The sub-threads it still waits for. */
  blockers: number[];
  onOpenThread: (threadId: number, title: string, runId: number | undefined) => void;
  onOpenItem: (item: WaitingItem) => void;
}

/** One sub-thread of a batch: where it is, what it waits for, and what is asked of the person. */
export default function BatchItemRow({ item, active, blockers, onOpenThread, onOpenItem }: BatchItemRowProps) {
  const { t } = useTranslation('workspace');
  const { threadId, title, attempt, current, waitingItem, reason, mergedCommit } = item;
  const status = statusOf(item, active);
  const { tone, icon } = STATUS[status];
  const waitsFor = status !== 'waiting' ? null
    : blockers.length > 0 ? t('workflow.batch.after', { threads: blockers.map((id) => `#${id}`).join(', ') })
      : reason === null ? t('workflow.batch.slot') : null;
  const name = (
    <>
      <span className="batch-run-item-number">#{threadId}</span>
      <span className="batch-run-item-title"><VisibleText text={title} oneLine /></span>
    </>
  );
  return (
    <li className="batch-run-item" data-status={status}>
      <div className="batch-run-item-head">
        {status === 'deleted' ? <span className="batch-run-item-name">{name}</span> : (
          <button type="button" className="batch-run-item-name batch-run-item-open" data-press={pressValue('batch-thread', String(threadId), item.run?.id)}
            onClick={() => onOpenThread(threadId, title, item.run?.id)}>
            {name}
            <Icon name="chevron-right" size={14} />
          </button>
        )}
        <Chip tone={tone} className="workflow-status">
          {status === 'running' && <WindowActivityIndicator status="working" />}
          {icon && <Icon name={icon} size={14} />}
          {t(`workflow.batch.status.${status}`)}
        </Chip>
        {attempt !== null && attempt.number > 1 && <Chip tone="orange">{t('workflow.run.attempt', { attempt: attempt.number })}</Chip>}
        {attempt?.kind === 'fix' && status !== 'done' && status !== 'skipped' && <Chip tone="purple">{t('workflow.batch.fixing')}</Chip>}
        {item.archived && <Chip>{t('workflow.batch.archived')}</Chip>}
      </div>
      {current !== null && <p className="workflow-meta"><VisibleText text={t('workflow.batch.now', { step: current.label })} oneLine /></p>}
      {waitsFor !== null && <p className="workflow-meta">{waitsFor}</p>}
      {item.unstopped && (
        <p className="batch-run-item-warning"><Icon name="warning" size={14} /> {t('workflow.batch.unstopped')}</p>
      )}
      {reason !== null && <BatchReason reason={reason} withNext={!isSettled(item) && active} retrying={status !== 'confirm'} />}
      {item.left !== null && (
        // A file in the way of the fix is not to be copied into the parent.
        <LeftAtPush list={item.left} how={reason?.includes('fix_blocked_by_untracked: ') ? undefined : t('workflow.files.leftHowParent')} />
      )}
      {mergedCommit !== null && (
        <div className="batch-run-item-commit">
          <span className="workflow-meta">{t('workflow.batch.commit')}</span>
          <CopyableCommand command={mergedCommit.slice(0, 12)} />
        </div>
      )}
      {waitingItem !== null && (
        <>
          <p className="workflow-meta">{t(waitingItem.source === 'run_item' ? 'workflow.batch.asksBatch' : 'workflow.batch.asksSub')}</p>
          <Button size="sm" variant="primary" data-press={pressValue('batch-answer', String(threadId), waitingItem.source, waitingItem.id)}
            onClick={() => onOpenItem(waitingItem)}>
            {t('workflow.batch.answer')}
          </Button>
        </>
      )}
    </li>
  );
}
