import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { choiceLabel, itemTitle, sameAnswer, type Choice, type Held, type WaitingItem } from './actionTypes';
import { splitAnswer } from './draftAnswer';
import type { Row } from './listModel';

/**
 * What the returned answer chose, in words: what was chosen here, else the item's choice that sends it, else asked of the hub
 * (also for a closed item). Null while that is not known. For an item that is off the list the hub is asked for its title too,
 * which the held answer keeps unworded.
 */
export function useAnswerLabel(row: Row, held: Held | undefined, drafted: Pick<Choice, 'label' | 'labelKey'> | undefined): {
  answer: string | null;
  title: string | null;
} {
  const { t } = useTranslation('workspace');
  const [asked, setAsked] = useState<{ id: string; item: WaitingItem | null } | null>(null);
  const returned = held?.state === 'returned' ? held : undefined;
  const chosen = returned && splitAnswer(returned.answer!).choice;
  const find = (choices: Choice[]) => choices.find((choice) => sameAnswer(choice.answer, chosen));
  const noteOnly = chosen === null;
  const here = returned && !noteOnly ? drafted ?? find(row.item?.choices ?? []) : undefined;
  const ask = returned !== undefined && ((!noteOnly && here === undefined) || row.item === null);

  useEffect(() => {
    if (!returned || !ask) return;
    let live = true;
    const settle = (item: WaitingItem | null) => { if (live) setAsked({ id: returned.id, item }); };
    callApiWithStatus('GET /api/waiting-items/:source/:itemId', { params: { source: returned.source, itemId: returned.itemId } }).then(
      ({ status, body }) => settle(status === 200 ? (body as { item: WaitingItem }).item : null),
      () => settle(null),
    );
    return () => { live = false; };
    // Asked once for each returned answer.
  }, [returned?.id, ask]);

  const told = returned && asked?.id === returned.id ? asked : null;
  const title = row.item === null && told?.item ? itemTitle(told.item) : null;
  if (!returned) return { answer: null, title };
  if (noteOnly) return { answer: t('actions.commentOnly'), title };
  if (here) return { answer: choiceLabel(here), title };
  if (!told) return { answer: null, title };
  const choice = told.item && find(told.item.choices);
  return { answer: choice ? choiceLabel(choice) : t('actions.answerUnknown'), title };
}
