// Which rows stand above a thread's conversation, decided in one place from how many things are open.

interface ThreadRowsInput {
  /** A narrow screen has the row of the tabs inside the thread at all times, and one of conversations where there is a choice. */
  narrow: boolean;
  conversations: number;
  archivedConversations: number;
  /** The tabs inside the thread, the conversations' own among them. */
  innerTabs: number;
  /** Whether tabs may be added. */
  canAdd: boolean;
}

export interface ThreadRows {
  conversationRow: boolean;
  /** Where "+" is while the tabs inside have no row of their own; null when that row has it, or there is none. */
  plus: 'header' | 'conversations' | null;
  /** The conversation's own heading. Without it, what it holds is in the thread's header. */
  chatHeaderRow: boolean;
}

export function threadRows({ narrow, conversations, archivedConversations, innerTabs, canAdd }: ThreadRowsInput): ThreadRows {
  const innerRow = innerTabs > 1;
  // A narrow screen's row of inner tabs is always there, with "+" at its end.
  const addsHere = canAdd && !innerRow && !narrow;
  // One conversation is not a choice. The menu of the archived ones is in the row.
  const conversationRow = narrow ? conversations > 1 || archivedConversations > 0 : conversations > 0 || addsHere;
  return {
    conversationRow,
    plus: addsHere ? (conversationRow ? 'conversations' : 'header') : null,
    chatHeaderRow: !narrow,
  };
}
