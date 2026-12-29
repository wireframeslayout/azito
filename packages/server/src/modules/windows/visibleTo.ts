import { isReadClient, type Principal } from '../../shared/auth/Principal';
import type { IWindowRepository } from './Window';

export type ChatWindows = Pick<IWindowRepository, 'findById' | 'findChatNumber'>;

/**
 * The CLI window of a chat is named after it, an excerpt of what was said: a `read` client gets the chat's number.
 * `windowId` is the window `item` is about, also one whose row is gone by now; undefined when it is about none.
 * Once its row and its chat are both gone (their project was deleted) nothing says whose name it was: none is given.
 */
export function visibleWindow<T extends { label?: string | null }>(principal: Principal | undefined, windows: ChatWindows, windowId: number | undefined, item: T): T {
  if (!isReadClient(principal) || windowId === undefined || !item.label) return item;
  const number = windows.findChatNumber(windowId);
  if (number !== null) return { ...item, label: `W-${number}` };
  return windows.findById(windowId) ? item : { ...item, label: undefined };
}
