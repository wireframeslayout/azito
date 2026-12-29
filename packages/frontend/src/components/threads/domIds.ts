/** `prefix` tells one thread view's elements from another's. */
export const conversationTabId = (prefix: string, sessionId: number): string => `${prefix}tab-${sessionId}`;
export const conversationPanelId = (prefix: string, sessionId: number): string => `${prefix}panel-${sessionId}`;
