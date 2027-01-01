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
  return (
    <div className="batch-order">
      <p className="workflow-meta">{t('workflow.batchStart.atOnce', { count: maxParallel })}</p>
      <ul aria-label={t('workflow.batchStart.order')}>
        {items.map((item) => (
          <li key={item.threadId}>
            <span className="batch-order-title"><VisibleText text={titleOf(item.threadId)} /></span>
            <span className="workflow-meta">
              <VisibleText text={item.after.length === 0 ? t('workflow.batchStart.noWait')
                : t('workflow.batchStart.afterThese', { names: item.after.map(titleOf).join(', ') })} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
