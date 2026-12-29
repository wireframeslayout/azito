import type { KeyboardEvent } from 'react';
import { isEditableTarget } from '../../lib/hotkeys/editable';
import { hasOpenOverlay } from '../ui/overlayLogic';
import type { ActionStore } from './actionStore';
import { canChoose, canResend, chosenDraft, type ListKind, type Row } from './listModel';
import { moveRow } from './rowFocus';
import { rowIntent } from './rowKeys';
import type { SendAnswers } from './useSendAnswers';

/** The row a key was pressed on, unless the key belongs to something in it that takes text, a menu or a dialog. */
export function rowOfKey(event: KeyboardEvent<Element>): HTMLElement | null {
  const target = event.target as HTMLElement;
  if (event.defaultPrevented || isEditableTarget(target) || target.closest('[role="menu"]') || hasOpenOverlay()) return null;
  return target.closest<HTMLElement>('li[data-row]');
}

interface ListKeys {
  /** The rows as they are drawn: a key acts on what was looked at. */
  rows: Row[];
  mode: ListKind;
  selected: string[];
  store: ActionStore;
  answers: SendAnswers;
}

function pick({ rows, mode, store }: ListKeys, key: string, index: number): void {
  const row = rows.find((candidate) => candidate.key === key);
  const { drafts, held, sending, acting } = store.getState();
  const answer = held[key];
  if (mode !== 'confirm' || !row?.item || row.gone || sending[key] || acting[key] || (answer && answer.state !== 'returned')) return;
  const { item } = row;
  if (!canChoose(item)) {
    store.setNote(key, { kind: 'openToAnswer' });
    store.announce('openToAnswer', 1);
    return;
  }
  const choice = item.choices[index];
  // An answer that can be sent again as it is shows no choices.
  if (!choice || canResend(item, drafts[key], answer)) return;
  const chosen = chosenDraft(drafts[key], answer);
  const takenAway = chosen?.rev === item.rev && chosen.choiceId === choice.id;
  store.choose(item, takenAway ? null : choice.id);
  store.announce(takenAway ? 'unpicked' : 'picked', 1, undefined, choice.label);
}

/** The keys of the list, taken by its container. Enter and N belong to the row, which has what they open. */
export function useListKeys(list: ListKeys) {
  return (event: KeyboardEvent<HTMLDivElement>) => {
    const row = rowOfKey(event);
    const intent = row && rowIntent(event.nativeEvent);
    if (!row || !intent || intent.type === 'open' || intent.type === 'comment') return;
    event.preventDefault();
    const key = row.dataset.row!;
    if (intent.type === 'move') {
      const items = [...event.currentTarget.querySelectorAll<HTMLElement>('ul:not([hidden]) > li[data-row]')];
      const order = items.map((item) => item.dataset.row!);
      const next = moveRow(order, key, intent.step);
      if (next === key) return;
      if (list.store.getState().notes[key]?.kind === 'openToAnswer') list.store.setNote(key, null);
      items[order.indexOf(next)].focus();
    } else if (intent.type === 'pick') {
      pick(list, key, intent.index);
    } else {
      const { sending, acting } = list.store.getState();
      if (list.mode === 'confirm' && Object.keys(sending).length === 0 && Object.keys(acting).length === 0) void list.answers.send(list.selected);
    }
  };
}
