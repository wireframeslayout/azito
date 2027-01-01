import { useTranslation } from 'react-i18next';
import { VisibleText } from '../../../ui';
import type { DraftItem } from './batchModel';

interface BatchOrderProps {
  items: readonly DraftItem[];
  maxParallel: number;
  titleOf: (threadId: number) => string;
}

/**
 * Which waits for which, and how many go at once. Not a sequence: the hub starts the next one whose turn has come whenever
 * there is room, so when each starts depends on how long the others take.
 */
export default function BatchOrder({ items, maxParallel, titleOf }: BatchOrderProps) {
  const { t } = useTranslation('workspace');
  const free = items.filter((item) => item.after.length === 0);
  const names = (ids: readonly number[]) => ids.map(titleOf).join(', ');
  return (
    <div className="batch-order">
      <p className="workflow-meta">{t('workflow.batchStart.atOnce', { count: maxParallel })}</p>
      <ul aria-label={t('workflow.batchStart.order')}>
        {free.length > 0 && (
          <li>
            <span className="workflow-meta">{t('workflow.batchStart.noWait')}</span>
            <span className="batch-order-title"><VisibleText text={names(free.map((item) => item.threadId))} /></span>
          </li>
        )}
        {items.filter((item) => item.after.length > 0).map((item) => (
          <li key={item.threadId}>
            <span className="batch-order-title"><VisibleText text={titleOf(item.threadId)} /></span>
            <span className="workflow-meta"><VisibleText text={t('workflow.batchStart.afterThese', { names: names(item.after) })} /></span>
          </li>
        ))}
      </ul>
    </div>
  );
}
