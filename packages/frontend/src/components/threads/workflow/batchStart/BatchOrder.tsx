import { useTranslation } from 'react-i18next';
import { VisibleText } from '../../../ui';
import { orderOf, type DraftItem } from './batchModel';

/** The order the chosen ones go in, as far as what they wait for says. */
export default function BatchOrder({ items, titleOf }: { items: readonly DraftItem[]; titleOf: (threadId: number) => string }) {
  const { t } = useTranslation('workspace');
  return (
    <ol className="batch-order" aria-label={t('workflow.batchStart.order')}>
      {orderOf(items).map((group, index) => (
        <li key={index}>
          <span className="batch-order-number" aria-hidden="true">{index + 1}</span>
          <ul aria-label={group.length > 1 ? t('workflow.level.beside') : undefined}>
            {group.map((id) => <li key={id}><VisibleText text={titleOf(id)} /></li>)}
          </ul>
        </li>
      ))}
    </ol>
  );
}
