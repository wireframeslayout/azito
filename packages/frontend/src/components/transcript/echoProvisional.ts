import { TEXT_SEPARATOR } from '../../lib/chatOutbox';
import type { ProvisionalMessage } from './SendingBubble';
import { changeDraft } from './transcriptDrafts';
import type { WindowEcho } from './windowEcho';

/** One echo as the log draws it; an unknown one can be taken back into the input or given up without sending it again. */
export function echoProvisional(echo: WindowEcho, draftKey: string, dismiss: (localId: string) => void): ProvisionalMessage {
  const message: ProvisionalMessage = { key: echo.localId, text: echo.text, state: echo.state, quiet: echo.quiet };
  if (echo.state !== 'unknown') return message;
  return {
    ...message,
    onRestore: () => {
      dismiss(echo.localId);
      changeDraft(draftKey, (current) => (current.trim() ? `${echo.text}${TEXT_SEPARATOR}${current}` : echo.text));
    },
    onDiscard: () => dismiss(echo.localId),
  };
}
