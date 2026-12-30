import type { ActionStore } from '../actionStore';
import { sameAnswer } from '../actionTypes';
import type { AnyDetailKind } from './kindTypes';
import { readDetail } from './readDetail';

/**
 * Sends the answer of the one item the detail shows. An item that is opened first is read once more before it goes: what is
 * sent is then on content that is still what was opened, however long the screen was left or whatever it missed.
 */
export async function sendDetail(store: ActionStore, send: (keys: string[]) => Promise<void>, key: string, kind: AnyDetailKind): Promise<void> {
  const { drafts, held, details } = store.getState();
  const draft = drafts[key];
  const item = details[key]?.read?.item;
  if (!draft || !item) return;
  const answer = draft.answer && kind.finalize ? kind.finalize(draft.answer) : draft.answer;
  if (answer && !sameAnswer(answer, draft.answer)) store.writeAnswer(item, answer);
  // An answer that came back is given again under a new ID.
  else if (held[key]?.state === 'returned' && draft.holdId === held[key].id) {
    store.setDraft(key, { ...draft, holdId: null, accepted: false, returned: false });
  }
  if (item.openFirst) {
    const { rev } = store.getState().drafts[key];
    if (!await readDetail(store, key)) {
      store.setNote(key, { kind: 'unreachable' });
      return;
    }
    if (!store.isOpened(key, rev)) return;
  }
  await send([key]);
}
