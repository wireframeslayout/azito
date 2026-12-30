import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { sameAnswer, type Choice, type Held, type WaitingItem } from './actionTypes';
import { splitAnswer } from './draftAnswer';
import type { Row } from './listModel';

/**
 * What the returned answer chose, in words: what was chosen here, else the item's choice that sends it, else asked of the hub
 * (also for a closed item). Null while that is not known.
 */
export function useAnswerLabel(row: Row, held: Held | undefined, draftLabel: string | undefined): string | null {
  const { t } = useTranslation('workspace');
  const [asked, setAsked] = useState<{ id: string; label: string | null } | null>(null);
  const returned = held?.state === 'returned' ? held : undefined;
  const chosen = returned && splitAnswer(returned.answer!).choice;
  const find = (choices: Choice[]) => choices.find((choice) => sameAnswer(choice.answer, chosen))?.label;
  const noteOnly = chosen === null;
  const known = returned ? (noteOnly ? t('actions.commentOnly') : draftLabel ?? find(row.item?.choices ?? [])) : undefined;
  const ask = returned !== undefined && known === undefined;

  useEffect(() => {
    if (!returned || !ask) return;
    let live = true;
    const settle = (label: string | null) => { if (live) setAsked({ id: returned.id, label }); };
    callApiWithStatus('GET /api/waiting-items/:source/:itemId', { params: { source: returned.source, itemId: returned.itemId } }).then(
      ({ status, body }) => settle(status === 200 ? find((body as { item: WaitingItem }).item.choices) ?? null : null),
      () => settle(null),
    );
    return () => { live = false; };
    // Asked once for each returned answer.
  }, [returned?.id, ask]);

  if (!returned) return null;
  if (known !== undefined) return known;
  if (asked?.id !== returned.id) return null;
  return asked.label ?? t('actions.answerUnknown');
}
