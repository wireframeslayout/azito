// What "choose the rest as recommended" chooses. The recommendation is the word of the agent that asked: nothing that has to
// be opened or cannot be undone is chosen by it. No React.

import type { ActionState } from './actionStore';
import type { Choice, WaitingItem } from './actionTypes';
import { isBlankNote } from './draftAnswer';
import { canChoose, type Row } from './listModel';

export interface Recommended {
  key: string;
  item: WaitingItem;
  choice: Choice;
}

export function recommendTargets(rows: Row[], { drafts, held, sending, acting }: Pick<ActionState, 'drafts' | 'held' | 'sending' | 'acting'>): {
  targets: Recommended[];
  /** How many of the rest can only be answered once opened. */
  toOpen: number;
} {
  const targets: Recommended[] = [];
  let toOpen = 0;
  for (const { key, item, gone } of rows) {
    if (!item || gone || item.kind !== 'confirm' || held[key] || sending[key] || acting[key]) continue;
    if (!canChoose(item)) {
      toOpen += 1;
      continue;
    }
    const choice = item.choices.find((candidate) => candidate.recommended);
    // What was written already, also on other content, is the user's to look at again.
    if (choice && !item.irreversible && (!drafts[key] || isBlankNote(drafts[key]))) targets.push({ key, item, choice });
  }
  return { targets, toOpen };
}
