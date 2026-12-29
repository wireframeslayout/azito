import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui';
import type { ActionStore } from './actionStore';
import type { SendAnswers } from './useSendAnswers';
import { useNow } from './useNow';
import { useActionState } from './useWaitingItems';

interface SendBarProps {
  store: ActionStore;
  answers: SendAnswers;
  /** The rows of this list that have an answer the button sends, and those with a held one. */
  selected: string[];
  held: string[];
}

export default function SendBar({ store, answers, selected, held }: SendBarProps) {
  const { t } = useTranslation('workspace');
  const sending = useActionState(store, (state) => Object.keys(state.busy).length > 0);
  const now = useNow(held.length > 0);
  // Only what can still be taken back.
  const revocable = held.filter((key) => {
    const answer = store.getState().held[key];
    return answer?.state === 'held' && answer.deadline > now;
  });
  const send = useRef<HTMLButtonElement>(null);
  const cancelFocused = useRef(false);
  const cancellable = revocable.length > 0;

  useEffect(() => {
    if (!cancellable && cancelFocused.current) {
      cancelFocused.current = false;
      send.current?.focus();
    }
  }, [cancellable]);

  const canSend = selected.length > 0 && !sending;
  return (
    <div className="action-bar">
      <span className="action-bar-count">{t('actions.bar.selected', { count: selected.length })}</span>
      {cancellable && (
        <Button size="sm" onFocus={() => { cancelFocused.current = true; }} onBlur={(event) => { if (event.relatedTarget) cancelFocused.current = false; }}
          onClick={() => void answers.cancel(revocable)}
        >
          {t('actions.bar.cancel', { count: revocable.length })}
        </Button>
      )}
      {/* Not `disabled`: the focus would be lost the moment it was pressed. */}
      <Button ref={send} size="sm" variant="primary" aria-disabled={!canSend || undefined} onClick={() => { if (canSend) void answers.send(selected); }}>
        {t('actions.bar.send', { count: selected.length })}
      </Button>
    </div>
  );
}
