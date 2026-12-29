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

/** Where a row stands among its siblings: the flat list of rows does not say it by itself. */
interface RowPosition {
  level: number;
  posinset: number;
  setsize: number;
}

export type ThreadRowModel = RowPosition & (
  | { kind: 'thread'; key: string; gone: boolean; node: ThreadNode; parent: ThreadNode | null; expandable: boolean; expanded: boolean }
  | { kind: 'chat'; key: string; gone: boolean; node: ThreadNode; chat: ChatSession }
);

/** A row in the form `useKeptPlaces` keeps: a thread (`chat` null) or a conversation of it. */
export interface PlacedRow {
  key: string;
  /** It left the list while the rows were held, and stands where it was. */
  gone: boolean;
  node: ThreadNode;
  chat: ChatSession | null;
}

/** The rows that stand side by side: the threads, one thread's subthreads, or its conversations. */
export interface RowGroup {
  id: string;
  rows: PlacedRow[];
}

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
 * Every row there could be, open or not. `placed`: the rows already on screen while they are held; no other comes in, so
 * that none moves. A thread keeps the rows of its conversations once it has them.
 */
export function rowGroups(nodes: ThreadNode[], placed: ReadonlySet<string> | null): RowGroup[] {
  const groups: RowGroup[] = [];
  const group = (id: string, rows: PlacedRow[]) => groups.push({ id, rows: placed ? rows.filter((row) => placed.has(row.key)) : rows });
  const threadRow = (node: ThreadNode): PlacedRow => ({ key: threadKey(node.thread.id), gone: false, node, chat: null });
  const add = (node: ThreadNode) => {
    const { id } = node.thread;
    const listed = node.chats.length >= CHAT_ROWS_FROM || node.chats.some((chat) => placed?.has(chatKey(chat.id)));
    group(`chats:${id}`, (listed ? node.chats : []).map((chat) => ({ key: chatKey(chat.id), gone: false, node, chat })));
    group(`subthreads:${id}`, node.children.map(threadRow));
    node.children.forEach(add);
  };
  group('top', nodes.map(threadRow));
  nodes.forEach(add);
  return groups;
}

/** The rows of the tree from top to bottom, as they are drawn. `after`: the items the list adds below them at the top level. */
export function threadRows(groups: RowGroup[], open: ReadonlySet<number>, after: number): ThreadRowModel[] {
  const rowsOf = new Map(groups.map((group) => [group.id, group.rows]));
  const rows: ThreadRowModel[] = [];
  const add = ({ key, gone, node }: PlacedRow, parent: ThreadNode | null, { level, posinset, setsize }: RowPosition) => {
    const chats = rowsOf.get(`chats:${node.thread.id}`) ?? [];
    const subthreads = rowsOf.get(`subthreads:${node.thread.id}`) ?? [];
    const expandable = chats.length + subthreads.length > 0;
    const expanded = expandable && open.has(node.thread.id);
    rows.push({ kind: 'thread', key, level, posinset, setsize, gone, node, parent, expandable, expanded });
    if (!expanded) return;
    const below = (index: number): RowPosition => ({ level: level + 1, posinset: index + 1, setsize: chats.length + subthreads.length });
    chats.forEach((row, index) => rows.push({ kind: 'chat', key: row.key, ...below(index), gone: row.gone, node, chat: row.chat! }));
    subthreads.forEach((row, index) => add(row, node, below(chats.length + index)));
  };
  const top = rowsOf.get('top') ?? [];
  top.forEach((row, index) => add(row, null, { level: 1, posinset: index + 1, setsize: top.length + after }));
  return rows;
}
