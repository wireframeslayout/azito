import { getUiToken, isClientToken } from '../api/token';

/** What the key this browser was last used with may do, as the hub answered it. */
export type BrowserScope = 'read' | 'full';

export const BROWSER_SCOPE_KEY = 'azito.browserScope';

/**
 * True once this browser is a `read` device: nothing made from a conversation is written down any more. Read from the storage
 * each time, so that a tab that has not been loaded again yet (its save on `pagehide`, a send that answers late) is stopped too.
 * Never for the UI token, which is not read-only: the mark of an earlier key stays until the hub has answered.
 */
export function conversationWritesClosed(): boolean {
  try {
    if (localStorage.getItem(BROWSER_SCOPE_KEY) !== 'read') return false;
    const token = getUiToken();
    return token === '' || isClientToken(token);
  } catch {
    return false;
  }
}
