import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui';
import type { ActionStore } from './actionStore';
import { sameAnswer } from './actionTypes';
import type { PressGuard } from './usePressGuard';
import type { SendAnswers } from './useSendAnswers';
import { useNow } from './useNow';
import { useActionState } from './useWaitingItems';

interface SendBarProps {
  store: ActionStore;
  answers: SendAnswers;
  /** The rows of this list that have an answer the button sends, and those with a held one. */
  selected: string[];
  held: string[];
  guard: PressGuard;
}

export default function SendBar({ store, answers, selected, held, guard }: SendBarProps) {
  const { t } = useTranslation('workspace');
  const working = useActionState(store, (state) => Object.keys(state.sending).length > 0 || Object.keys(state.acting).length > 0);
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

  const canSend = selected.length > 0 && !working;
  // What each button acts on, as it is now; the press remembers it.
  const toSend = JSON.stringify(selected.map((key) => [key, store.getState().drafts[key].rev, store.getState().drafts[key].answer]));
  const toCancel = JSON.stringify(revocable.map((key) => [key, store.getState().held[key].id]));

  const sendPressed = (button: HTMLElement) => {
    const pressed = JSON.parse(guard.valueAtPress(button)) as [string, string, Record<string, unknown>][];
    const { drafts } = store.getState();
    const unchanged = pressed.filter(([key, rev, answer]) => drafts[key]?.rev === rev && sameAnswer(drafts[key].answer, answer));
    void answers.send(unchanged.map(([key]) => key));
  };
  const cancelPressed = (button: HTMLElement) => {
    const pressed = JSON.parse(guard.valueAtPress(button)) as [string, string][];
    void answers.cancel(pressed.filter(([key, id]) => store.getState().held[key]?.id === id).map(([key]) => key));
  };
  return (
    <div className="action-bar">
      <span className="action-bar-count">{t('actions.bar.selected', { count: selected.length })}</span>
      {cancellable && (
        <Button size="sm" onFocus={() => { cancelFocused.current = true; }} onBlur={(event) => { if (event.relatedTarget) cancelFocused.current = false; }}
          data-press={toCancel}
          data-press-snapshot=""
          onClick={(event) => cancelPressed(event.currentTarget)}
        >
          {t('actions.bar.cancel', { count: revocable.length })}
        </Button>
      )}
      {/* Not `disabled`: the focus would be lost the moment it was pressed. */}
      <Button ref={send} size="sm" variant="primary" aria-disabled={!canSend || undefined} data-press={toSend} data-press-snapshot=""
        onClick={(event) => { if (!working) sendPressed(event.currentTarget); }}
      >
        {t('actions.bar.send', { count: selected.length })}
      </Button>
    </div>
  );
}
