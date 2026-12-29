import type { ChatSession } from '../chat/sessionTypes';
import type { ThreadSummary } from '../../hooks/useThreads';

export interface ThreadNode {
  thread: ThreadSummary;
  /** Its open conversations, the one that moved last first. */
  chats: ChatSession[];
  children: ThreadNode[];
  /** When it or a subthread of it last moved. */
  movedAt: string;
}

export type ThreadRowModel =
  | { kind: 'thread'; key: string; level: number; node: ThreadNode; parent: ThreadNode | null; expandable: boolean; expanded: boolean }
  | { kind: 'chat'; key: string; level: number; node: ThreadNode; chat: ChatSession };

/** One conversation is what its thread's row stands for; rows are drawn from this many on. */
export const CHAT_ROWS_FROM = 2;
export const FIRST_THREADS = 7;
export const MORE_THREADS = 50;

export const threadKey = (id: number): string => `t:${id}`;
export const chatKey = (id: number): string => `c:${id}`;

const byMoved = (a: ThreadNode, b: ThreadNode): number => b.movedAt.localeCompare(a.movedAt) || b.thread.id - a.thread.id;

/** Threads with their subthreads one level down. A subthread whose parent is not listed stands beside the others. */
export function buildThreadTree(threads: readonly ThreadSummary[], chats: readonly ChatSession[]): ThreadNode[] {
  const chatsOf = new Map<number, ChatSession[]>();
  for (const chat of chats) {
    if (chat.taskId === null || chat.archivedAt !== null) continue;
    const list = chatsOf.get(chat.taskId);
    if (list) list.push(chat);
    else chatsOf.set(chat.taskId, [chat]);
  }
  const nodes = new Map<number, ThreadNode>(threads.map((thread) => [thread.id, {
    thread,
    chats: (chatsOf.get(thread.id) ?? []).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id),
    children: [],
    movedAt: thread.lastActivityAt,
  }]));
  const top: ThreadNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.thread.parentId === null ? undefined : nodes.get(node.thread.parentId);
    if (!parent) {
      top.push(node);
      continue;
    }
    parent.children.push(node);
    if (node.movedAt > parent.movedAt) parent.movedAt = node.movedAt;
  }
  for (const node of top) node.children.sort(byMoved);
  return top.sort(byMoved);
}

/** The newest `limit`, and every later one that `keep` says must not be left out. */
export function visibleThreads(nodes: ThreadNode[], limit: number, keep: (node: ThreadNode) => boolean): ThreadNode[] {
  return nodes.filter((node, index) => index < limit || keep(node));
}

/**
 * The order shown before, for as long as it is held: what is new comes after it, what is gone is left out. So a row does
 * not move from under the pointer. `held` null: as given.
 */
export function holdOrder<T>(items: T[], held: ReadonlyMap<string, number> | null, keyOf: (item: T) => string): T[] {
  if (!held) return items;
  const at = (item: T) => held.get(keyOf(item)) ?? held.size;
  return [...items].sort((a, b) => at(a) - at(b));
}

/** The rows of the tree from top to bottom, as they are drawn. */
export function threadRows(nodes: ThreadNode[], open: ReadonlySet<number>, held: ReadonlyMap<string, number> | null): ThreadRowModel[] {
  const rows: ThreadRowModel[] = [];
  const add = (node: ThreadNode, parent: ThreadNode | null, level: number) => {
    const chats = node.chats.length >= CHAT_ROWS_FROM ? node.chats : [];
    const expandable = chats.length > 0 || node.children.length > 0;
    const expanded = expandable && open.has(node.thread.id);
    rows.push({ kind: 'thread', key: threadKey(node.thread.id), level, node, parent, expandable, expanded });
    if (!expanded) return;
    for (const chat of holdOrder(chats, held, (c) => chatKey(c.id))) {
      rows.push({ kind: 'chat', key: chatKey(chat.id), level: level + 1, node, chat });
    }
    for (const child of holdOrder(node.children, held, (c) => threadKey(c.thread.id))) add(child, node, level + 1);
  };
  for (const node of holdOrder(nodes, held, (n) => threadKey(n.thread.id))) add(node, null, 1);
  return rows;
}
