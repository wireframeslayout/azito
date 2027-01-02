import { describe, expect, it } from 'vitest';
import { threadRows } from './threadRows';

const base = { narrow: true, conversations: 1, archivedConversations: 0, innerTabs: 1, canAdd: true };
/** The rows above the conversation: the heading, and on a narrow screen the row of the tabs inside. */
const count = (input: typeof base) => {
  const rows = threadRows(input);
  return 2 + [rows.conversationRow, rows.chatHeaderRow].filter(Boolean).length;
};

describe('the rows above a conversation on a narrow screen', () => {
  it.each([
    ['one of everything', {}, 2],
    ['two conversations', { conversations: 2 }, 3],
    ['an archived conversation', { archivedConversations: 1 }, 3],
    ['a tab inside', { innerTabs: 2 }, 2],
    ['no conversation', { conversations: 0 }, 2],
    ['nothing may be added', { canAdd: false }, 2],
  ] as const)('%s', (_, over, rows) => {
    expect(count({ ...base, ...over })).toBe(rows);
    // "+" is at the end of the row of inner tabs, which is always there.
    expect(threadRows({ ...base, ...over }).plus).toBeNull();
  });

  it('draws a row of conversations on a wide screen only where there is a choice, "+" going to the header without it', () => {
    const wide = { ...base, narrow: false };
    expect(threadRows(wide)).toEqual({ conversationRow: false, plus: 'header', chatHeaderRow: true });
    expect(threadRows({ ...wide, conversations: 0 }).plus).toBe('header');
    expect(threadRows({ ...wide, conversations: 2 })).toEqual({ conversationRow: true, plus: 'conversations', chatHeaderRow: true });
    expect(threadRows({ ...wide, archivedConversations: 1 }).conversationRow).toBe(true);
    expect(threadRows({ ...wide, innerTabs: 2 }).plus).toBeNull();
  });
});
