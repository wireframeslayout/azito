import { describe, expect, it } from 'vitest';
import { threadRows } from './threadRows';

const base = { narrow: true, screenTabs: 1, conversations: 1, archivedConversations: 0, innerTabs: 1, canAdd: true };
/** The rows above the conversation. */
const count = (input: typeof base) => {
  const rows = threadRows(input);
  return 1 + [input.screenTabs > 1 && rows.screenRow, rows.conversationRow, input.innerTabs > 1, rows.chatHeaderRow].filter(Boolean).length;
};

describe('the rows above a conversation on a narrow screen', () => {
  it.each([
    ['one of everything', {}, 1, 'header'],
    ['two tabs of the screen', { screenTabs: 2 }, 2, 'header'],
    ['two conversations', { screenTabs: 2, conversations: 2 }, 2, 'conversations'],
    ['an archived conversation', { screenTabs: 2, archivedConversations: 1 }, 2, 'conversations'],
    ['a tab inside', { screenTabs: 2, innerTabs: 2 }, 2, null],
    ['no conversation', { conversations: 0 }, 1, 'header'],
    // The one case over two.
    ['two conversations and a tab inside', { conversations: 2, innerTabs: 2 }, 3, null],
    ['nothing may be added', { canAdd: false }, 1, null],
  ] as const)('%s', (_, over, rows, plus) => {
    expect(count({ ...base, ...over })).toBe(rows);
    expect(threadRows({ ...base, ...over }).plus).toBe(plus);
  });

  it('keeps every row on a wide screen', () => {
    expect(threadRows({ ...base, narrow: false, screenTabs: 2 })).toEqual({ screenRow: true, conversationRow: true, plus: 'conversations', chatHeaderRow: true });
  });
});
