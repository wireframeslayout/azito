// Which rows stand above a thread's conversation, decided in one place from how many things are open.

interface ThreadRowsInput {
  /** A narrow screen has two rows at most above the conversation; a wide one keeps them all. */
  narrow: boolean;
  /** The tabs of the screen, the thread's own among them. */
  screenTabs: number;
  conversations: number;
  archivedConversations: number;
  /** The tabs inside the thread, the conversations' own among them. */
  innerTabs: number;
  /** Whether tabs may be added. */
  canAdd: boolean;
}

export interface ThreadRows {
  /** The row of the screen's tabs. Without it, their list is opened from the thread's header. */
  screenRow: boolean;
  conversationRow: boolean;
  /** Where "+" is while the tabs inside have no row of their own; null when that row has it, or there is none. */
  plus: 'header' | 'conversations' | null;
  /** The conversation's own heading. Without it, what it holds is in the thread's header. */
  chatHeaderRow: boolean;
}

export function threadRows({ narrow, screenTabs, conversations, archivedConversations, innerTabs, canAdd }: ThreadRowsInput): ThreadRows {
  const innerRow = innerTabs > 1;
  const addsHere = canAdd && !innerRow;
  // One conversation is not a choice. The menu of the archived ones is in the row.
  const conversationRow = narrow ? conversations > 1 || archivedConversations > 0 : conversations > 0 || addsHere;
  return {
    screenRow: !narrow || (screenTabs > 1 && !innerRow && !conversationRow),
    conversationRow,
    plus: addsHere ? (conversationRow ? 'conversations' : 'header') : null,
    chatHeaderRow: !narrow,
  };
}
