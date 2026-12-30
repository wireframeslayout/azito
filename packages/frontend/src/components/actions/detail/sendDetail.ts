import type { ActionStore } from '../actionStore';
import { draftOfAnswer, sameContent } from '../draftAnswer';
import type { SendAnswers } from '../useSendAnswers';
import type { AnyDetailKind } from './kindTypes';
import { readDetail } from './readDetail';

/**
 * Sends the answer of the one item the detail shows. An item that is opened first is read once more before it goes: what is
 * sent is then on content that is still what was opened, however long the screen was left or whatever it missed.
 */
export async function sendDetail(store: ActionStore, send: SendAnswers['send'], key: string, kind: AnyDetailKind): Promise<void> {
  const { drafts, held, details } = store.getState();
  const read = details[key]?.read;
  if (!read) return;
  const returned = held[key]?.state === 'returned' ? held[key] : undefined;
  // An answer that came back, of which this browser kept nothing, is sent as it was given.
  const draft = drafts[key] ?? (returned && draftOfAnswer(read.item, returned.rev, returned.answer!));
  if (!draft) return;
  // And one that came back is given again under a new ID.
  if (!drafts[key] || draft.holdId === returned?.id) store.setDraft(key, { ...draft, holdId: null, accepted: false, returned: false });
  const pressed = store.getState().drafts[key];
  if (read.item.openFirst) {
    if (!await readDetail(store, key)) {
      store.setNote(key, { kind: 'unreachable' });
      return;
    }
    // Another view of the same item may have written meanwhile: that was not what was pressed.
    const now = store.getState().drafts[key];
    if (!now || !sameContent(now, pressed) || !store.isOpened(key, pressed.rev)) return;
  }
  await send([key], pressed.answer && kind.finalize ? kind.finalize(pressed.answer, read.detail) : undefined);
}
