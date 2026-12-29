// What the list shows, worked out from what was read. No React.

import { itemKey, itemTitle, type Held, type WaitingItem } from './actionTypes';
import type { Draft } from './answerDrafts';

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
    add(groupOf(item), { key: itemKey(item), item, title: itemTitle(item), context: item.thread?.parent ? item.thread.title : null, gone: false });
  }
  for (const group of groups.values()) {
    if (group.kind !== 'wiki' || group.name !== null) continue;
    group.rows = group.rows.map((row) => ({ ...row, context: row.item?.project?.name ?? null }));
  }
  if (kind === 'confirm') {
    const listed = new Set(items.map(itemKey));
    for (const [key, answer] of Object.entries(held)) {
      if (listed.has(key)) continue;
      add({ id: 'orphan', kind: 'orphan', name: null, number: null }, { key, item: null, title: answer.title ?? '', context: null, gone: false });
    }
  }
  return [...groups.values()];
}

/**
 * `next` in the places of `previous`: what left stays as a row that is gone, what is new goes to the end of its group, and new
 * groups to the end of the list. Nothing that was on screen moves.
 */
export function keepPlaces(previous: Group[], next: Group[]): Group[] {
  const coming = new Map(next.flatMap((group) => group.rows.map((row) => [row.key, row] as const)));
  const placed = new Set(previous.flatMap((group) => group.rows.map((row) => row.key)));
  const added = (group: Group) => group.rows.filter((row) => !placed.has(row.key));
  const kept = previous.map((group) => {
    const now = next.find((candidate) => candidate.id === group.id);
    const rows = group.rows.map((row) => coming.get(row.key) ?? (row.gone ? row : { ...row, gone: true }));
    return { ...(now ?? group), rows: [...rows, ...(now ? added(now) : [])] };
  });
  const known = new Set(previous.map((group) => group.id));
  const fresh = next.filter((group) => !known.has(group.id)).map((group) => ({ ...group, rows: added(group) }));
  return [...kept, ...fresh.filter((group) => group.rows.length > 0)];
}

/** Whether the answer of a list can be chosen for the item. */
export function canChoose(item: WaitingItem): boolean {
  return item.kind === 'confirm' && !item.openFirst && item.choices.length > 0;
}

/** The chosen answer as the row shows it: not the one that was sent and came back. */
export function chosenDraft(draft: Draft | undefined, held: Held | undefined): Draft | undefined {
  return draft && !(held?.state === 'returned' && held.id === draft.holdId) ? draft : undefined;
}

/** Whether the item's chosen answer is one the send button sends. */
export function isSelected(item: WaitingItem, draft: Draft | undefined, held: Held | undefined): boolean {
  const chosen = chosenDraft(draft, held);
  return canChoose(item) && chosen !== undefined && chosen.rev === item.rev && (!held || held.state === 'returned');
}
