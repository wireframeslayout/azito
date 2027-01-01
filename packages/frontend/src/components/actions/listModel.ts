// What the list shows, worked out from what was read. No React.

import { itemKey, itemTitle, sameAnswer, type Held, type WaitingItem } from './actionTypes';
import type { Draft } from './answerDrafts';
import { hasComment, splitAnswer, WRITTEN } from './draftAnswer';

export type ListKind = WaitingItem['kind'];

type GroupKind = 'thread' | 'wiki' | 'project' | 'other' | 'orphan';

export interface Row {
  key: string;
  /** Null: an answer is held or came back for something that is no longer listed. */
  item: WaitingItem | null;
  title: string;
  /** Told beside the title: the sub-thread, or the project where its group holds several. */
  context: string | null;
  /** Kept in its place after it left the list. */
  gone: boolean;
}

export interface Group {
  id: string;
  kind: GroupKind;
  /** The thread's or the project's; null where the group has no name of its own. */
  name: string | null;
  number: number | null;
  rows: Row[];
}

/** Whether the item belongs to the thread or one of its sub-threads. */
export function inThread(item: WaitingItem, threadId: number | undefined): boolean {
  return threadId === undefined || item.threadId === threadId || item.thread?.parent?.id === threadId;
}

// Where an item is put is the one thing that depends on where it is kept: the proposals to the wiki stand together.
function groupOf(item: WaitingItem): Omit<Group, 'rows'> {
  if (item.source === 'wiki_proposal') return { id: 'wiki', kind: 'wiki', name: item.project?.name ?? null, number: null };
  if (item.thread) {
    const top = item.thread.parent ?? item.thread;
    return { id: `thread:${top.id}`, kind: 'thread', name: top.title, number: top.id };
  }
  if (item.project) return { id: `project:${item.project.id}`, kind: 'project', name: item.project.name, number: null };
  return { id: 'other', kind: 'other', name: null, number: null };
}

export function buildGroups(items: WaitingItem[], held: Record<string, Held>, threadId: number | undefined, kind: ListKind): Group[] {
  const groups = new Map<string, Group>();
  const add = (group: Omit<Group, 'rows'>, row: Row) => {
    const known = groups.get(group.id);
    if (!known) groups.set(group.id, { ...group, rows: [row] });
    else {
      known.rows.push(row);
      // A group of several projects takes none of their names; its rows tell them.
      if (known.name !== group.name) known.name = null;
    }
  };
  for (const item of items) {
    if (item.kind !== kind || !inThread(item, threadId)) continue;
    const title = itemTitle(item);
    // A sub-thread that is asked about is named by its own title: it is not said twice.
    const context = item.thread?.parent && item.thread.title !== title ? item.thread.title : null;
    add(groupOf(item), { key: itemKey(item), item, title, context, gone: false });
  }
  for (const group of groups.values()) {
    if (group.kind !== 'wiki' || group.name !== null) continue;
    group.rows = group.rows.map((row) => ({ ...row, context: row.item?.project?.name ?? null }));
  }
  const listed = new Set(items.map(itemKey));
  for (const [key, answer] of Object.entries(held)) {
    // An answer says nothing of its item's kind but by what it answers: `done` is only a to-do's.
    if (listed.has(key) || (answer.answer?.action === 'done' ? 'todo' : 'confirm') !== kind) continue;
    add({ id: 'orphan', kind: 'orphan', name: null, number: null }, { key, item: null, title: answer.title ?? '', context: null, gone: false });
  }
  return [...groups.values()];
}

/** Whether the answer of a list can be chosen for the item. */
export function canChoose(item: WaitingItem): boolean {
  return item.kind === 'confirm' && !item.openFirst && item.choices.length > 0;
}

/** The chosen answer as the row shows it: not the one that was sent and came back. */
export function chosenDraft(draft: Draft | undefined, held: Held | undefined): Draft | undefined {
  return draft && !(held?.state === 'returned' && held.id === draft.holdId) ? draft : undefined;
}

/** Whether a note can be written for the item in its row. */
export function canComment(item: WaitingItem): boolean {
  return item.commentable !== null && canChoose(item);
}

/** Whether the item's chosen answer is one the send button sends. */
export function isSelected(item: WaitingItem, draft: Draft | undefined, held: Held | undefined): boolean {
  const chosen = chosenDraft(draft, held);
  if (!canChoose(item) || !chosen || chosen.rev !== item.rev || (held && held.state !== 'returned')) return false;
  // What was written in the detail is sent from there, one at a time.
  if (chosen.choiceId === null) return item.commentable === 'alone' && hasComment(chosen.comment);
  return item.choices.some((choice) => choice.id === chosen.choiceId);
}

/**
 * Whether the item's answer may be given to the hub: what the send button of the list sends, and what the detail sends, which for
 * an item that is opened first is only an answer on the content that was opened.
 */
export function isSendable(item: WaitingItem, draft: Draft | undefined, held: Held | undefined, opened: boolean): boolean {
  if (isSelected(item, draft, held)) return true;
  const chosen = chosenDraft(draft, held);
  if (!chosen || chosen.rev !== item.rev || (held && held.state !== 'returned')) return false;
  if (item.openFirst ? !opened : canChoose(item) && chosen.choiceId !== WRITTEN) return false;
  return chosen.choiceId !== null || (item.commentable === 'alone' && hasComment(chosen.comment));
}

/** Whether the returned answer can be sent again as it is: the list can show it, and no other has been written since. */
export function canResend(item: WaitingItem | null, draft: Draft | undefined, held: Held | undefined): boolean {
  if (!item || held?.state !== 'returned' || chosenDraft(draft, held) || !canChoose(item) || item.rev !== held.rev) return false;
  const { choice, comment } = splitAnswer(held.answer!);
  if (!choice) return item.commentable === 'alone' && hasComment(comment);
  return item.choices.some((candidate) => sameAnswer(candidate.answer, choice));
}

/** The row to go on to from `current`: the next one in the order they were drawn that still waits, from the top again. */
export function nextKey(order: readonly string[], current: string, waiting: ReadonlySet<string>): string | null {
  const at = order.indexOf(current);
  return [...order.slice(at + 1), ...order.slice(0, Math.max(at, 0))].find((key) => waiting.has(key)) ?? null;
}
