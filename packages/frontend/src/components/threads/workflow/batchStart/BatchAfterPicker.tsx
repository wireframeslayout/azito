import { useTranslation } from 'react-i18next';
import { VisibleText } from '../../../ui';
import { wouldCycle, type DraftItem } from './batchModel';

interface BatchAfterPickerProps {
  item: DraftItem;
  items: readonly DraftItem[];
  titleOf: (threadId: number) => string;
  onChange: (after: number[]) => void;
}

/** What has to be done before this one. One that already waits for this one cannot be chosen. */
export default function BatchAfterPicker({ item, items, titleOf, onChange }: BatchAfterPickerProps) {
  const { t } = useTranslation('workspace');
  const others = items.filter((other) => other.threadId !== item.threadId);
  if (others.length === 0) return null;
  return (
    <fieldset className="batch-after">
      <legend>{t('workflow.batchStart.after')}</legend>
      {others.map(({ threadId }) => {
        const chosen = item.after.includes(threadId);
        const circle = !chosen && wouldCycle(items, item.threadId, threadId);
        return (
          <label key={threadId} className="batch-after-choice" data-disabled={circle || undefined}>
            <input type="checkbox" checked={chosen} disabled={circle}
              onChange={(event) => onChange(event.target.checked ? [...item.after, threadId] : item.after.filter((id) => id !== threadId))} />
            <span>
              <VisibleText text={titleOf(threadId)} />
              {circle && <span className="workflow-meta">{t('workflow.batchStart.circle')}</span>}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
