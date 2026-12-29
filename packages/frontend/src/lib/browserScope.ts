import { getUiToken, isClientToken, isTaskToken } from '../api/token';

/** What a key may do, as the hub answered it. */
export type BrowserScope = 'read' | 'full';

export const BROWSER_SCOPE_KEY = 'azito.browserScope';

export interface ScopeMark {
  scope: BrowserScope;
  /** Which key it was said of: never the key itself or anything made from its secret. */
  key: string;
}

/** `client:<number>` for a device's token, its kind for another one; null when signed out. */
function currentKey(): string | null {
  const token = getUiToken();
  if (token === '') return null;
  if (isClientToken(token)) return `client:${token.split('.')[2]}`;
  return isTaskToken(token) ? 'task' : 'ui';
}

export function readScopeMark(): ScopeMark | null {
  try {
    const mark = JSON.parse(localStorage.getItem(BROWSER_SCOPE_KEY) ?? 'null') as Partial<ScopeMark> | null;
    return (mark?.scope === 'read' || mark?.scope === 'full') && typeof mark.key === 'string' ? (mark as ScopeMark) : null;
  } catch {
    return null;
  }
}

/** What the hub has said of the key in use; null while that is not known. */
export function confirmedScope(): BrowserScope | null {
  const mark = readScopeMark();
  return mark !== null && mark.key === currentKey() ? mark.scope : null;
}

export function recordScope(scope: BrowserScope): void {
  const key = currentKey();
  if (key === null) return;
  try {
    localStorage.setItem(BROWSER_SCOPE_KEY, JSON.stringify({ scope, key } satisfies ScopeMark));
  } catch {
    // Full or refused: the next load asks and sweeps again.
  }
}

/**
 * True once the key in use is known to be a `read` one: nothing made from a conversation is written down any more. Read from
 * the storage each time, so that a tab that has not been loaded again yet (its save on `pagehide`, a send that answers late)
 * is stopped too. While it is not known, writing goes on: what was written would be lost otherwise.
 */
export const conversationWritesClosed = (): boolean => confirmedScope() === 'read';

// A token put in place (or taken away) may be another one under the same number, one issued again: ask anew.
if (typeof window !== 'undefined') {
  window.addEventListener('azito:token-changed', () => localStorage.removeItem(BROWSER_SCOPE_KEY));
}
