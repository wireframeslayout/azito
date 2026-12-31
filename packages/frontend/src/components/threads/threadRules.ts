import { fixedTabNo } from '../frame/next/tabs/tabNumbers';
import type { TabRules } from '../frame/next/tabs/tabRules';

/** The tabs inside a thread: its conversations, and what is put beside and under them. */
export function threadRules(threadId: number): TabRules {
  return {
    level: 'thread',
    dirs: ['row', 'col'],
    maxPanes: 3,
    fixed: { key: `conversations:${threadId}`, no: fixedTabNo(threadId), kind: 'conversations', data: { threadId }, title: null },
  };
}
