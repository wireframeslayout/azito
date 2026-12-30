/** What keeps the ids of a thread's inner tabs apart from those of other sets of tabs. */
export const threadTabScope = (threadId: number): string => `thread-${threadId}-`;
/** `prefix` tells one thread view's elements from another's. */
export const conversationTabId = (prefix: string, sessionId: number): string => `${prefix}tab-${sessionId}`;
export const conversationPanelId = (prefix: string, sessionId: number): string => `${prefix}panel-${sessionId}`;
