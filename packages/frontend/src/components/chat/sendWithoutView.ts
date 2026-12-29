import type { TFunction } from 'i18next';
import { connectOutbox, outgoingOf } from '../../lib/chatOutbox';
import { giveBack, setSendError } from '../transcript/composerDraftStore';
import { postTurn } from './postTurn';

/**
 * Sends what waits for a conversation no view has open, under the IDs a view would use. False: the hub is not known to
 * have it; the view, once opened, shows why and can send it.
 */
export async function sendWithoutView(sessionId: number, t: TFunction<'chat'>): Promise<boolean> {
  let refused = false;
  await connectOutbox(sessionId, {
    post: (message) => postTurn(sessionId, message, t),
    refused: (error, restore) => {
      refused = true;
      giveBack(`session-${sessionId}`, restore);
      setSendError(`session-${sessionId}`, error);
    },
  });
  return !refused && outgoingOf(sessionId).every((message) => message.accepted);
}
