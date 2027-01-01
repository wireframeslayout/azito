import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { pressValue } from '../../../../hooks/usePressGuard';
import { useOpenThread } from '../../../frame/next/useOpenThread';
import { Button } from '../../../ui';
import { Icon } from '../../../ui/Icon';
import BatchItemRow, { type BatchItemRowProps } from './BatchItemRow';
import { blockersOf, countItems, groupItems, type BatchCounts, type BatchItem } from './batchModel';
import './batch.css';

/** More finished sub-threads than this are folded away. */
const DONE_SHOWN = 5;

const COUNTS: ReadonlyArray<keyof BatchCounts> = ['confirm', 'running', 'waiting', 'done', 'skipped'];

export type BatchItemsProps = Pick<BatchItemRowProps, 'active' | 'onOpenItem'> & { items: BatchItem[] };

/** The sub-threads of a `threads` step: how many stand where, then each, those that ask for the person first. */
export default function BatchItems({ items, ...row }: BatchItemsProps) {
  const { t } = useTranslation('workspace');
  const [unfolded, setUnfolded] = useState(false);
  const openThread = useOpenThread();
  /** The sub-thread, with the run the row is about in front. */
  const onOpenThread = (threadId: number, title: string, runId: number | undefined) => openThread({ threadId, title, showRun: runId, focus: true });
  const { active } = row;
  const counts = countItems(items, active);
  return (
    <div className="batch">
      <ul className="batch-counts" aria-live="polite" aria-atomic="true">
        {COUNTS.map((name) => (
          <li key={name} data-count={name} data-empty={counts[name] === 0 || undefined}>
            <span className="batch-count-value">{counts[name]}</span>
            <span>{t(`workflow.batch.count.${name === 'waiting' && !active ? 'unfinished' : name}`)}</span>
          </li>
        ))}
      </ul>
      {/* One list, so that a row that changes its group keeps its element. */}
      <ul className="batch-run-items" aria-label={t('workflow.batch.label')}>
        {groupItems(items, active).flatMap(({ group, items: grouped }) => {
          const folds = group === 'done' && grouped.length > DONE_SHOWN;
          const rows = (folds && !unfolded ? [] : grouped).map((item) => (
            <BatchItemRow key={item.threadId} item={item} blockers={blockersOf(item, items)} onOpenThread={onOpenThread} {...row} />
          ));
          if (!folds) return rows;
          return [
            <li key="fold">
              <Button size="sm" variant="ghost" aria-expanded={unfolded} data-press={pressValue('batch-fold', 'done')}
                onClick={() => setUnfolded((now) => !now)}>
                <Icon name={unfolded ? 'chevron-down' : 'chevron-right'} size={14} />
                {t('workflow.batch.finished', { count: grouped.length })}
              </Button>
            </li>,
            ...rows,
          ];
        })}
      </ul>
    </div>
  );
}
