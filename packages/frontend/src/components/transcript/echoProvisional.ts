import type { ProvisionalMessage } from './SendingBubble';
import type { WindowEcho } from './windowEcho';
import { dismissEcho, restoreUnknownEcho } from './windowOutbox';

/** One echo as the log draws it; an unknown one can be taken back into the input or given up without sending it again. */
export function echoProvisional(windowId: number, echo: WindowEcho): ProvisionalMessage {
  const message: ProvisionalMessage = { key: echo.localId, text: echo.text, state: echo.state, quiet: echo.quiet };
  if (echo.state !== 'unknown') return message;
  return {
    ...message,
    onRestore: () => restoreUnknownEcho(windowId, echo.localId),
    onDiscard: () => dismissEcho(windowId, echo.localId),
  };
}
