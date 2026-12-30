import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { choiceLabel, sameAnswer, type Choice, type Held, type WaitingItem } from './actionTypes';
import { splitAnswer } from './draftAnswer';
import type { Row } from './listModel';

/**
 * What the returned answer chose, in words: what was chosen here, else the item's choice that sends it, else asked of the hub
 * (also for a closed item). Null while that is not known.
 */
export function useAnswerLabel(row: Row, held: Held | undefined, drafted: Pick<Choice, 'label' | 'labelKey'> | undefined): string | null {
  const { t } = useTranslation('workspace');
  const [asked, setAsked] = useState<{ id: string; choice: Choice | null } | null>(null);
  const returned = held?.state === 'returned' ? held : undefined;
  const chosen = returned && splitAnswer(returned.answer!).choice;
  const find = (choices: Choice[]) => choices.find((choice) => sameAnswer(choice.answer, chosen));
  const noteOnly = chosen === null;
  const here = returned && !noteOnly ? drafted ?? find(row.item?.choices ?? []) : undefined;
  const ask = returned !== undefined && !noteOnly && here === undefined;

  useEffect(() => {
    if (!returned || !ask) return;
    let live = true;
    const settle = (choice: Choice | null) => { if (live) setAsked({ id: returned.id, choice }); };
    callApiWithStatus('GET /api/waiting-items/:source/:itemId', { params: { source: returned.source, itemId: returned.itemId } }).then(
      ({ status, body }) => settle(status === 200 ? find((body as { item: WaitingItem }).item.choices) ?? null : null),
      () => settle(null),
    );
    return () => { live = false; };
    // Asked once for each returned answer.
  }, [returned?.id, ask]);

  if (!returned) return null;
  if (noteOnly) return t('actions.commentOnly');
  if (here) return choiceLabel(here);
  if (asked?.id !== returned.id) return null;
  return asked.choice ? choiceLabel(asked.choice) : t('actions.answerUnknown');
}
