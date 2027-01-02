import type { WaitingItem } from '../actions/actionTypes';
import type { ListKind } from '../actions/listModel';
import { countWaiting } from '../actions/waitingCount';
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

/** What of one kind waits in a thread and its sub-threads: a row of its own under the thread. */
export interface ActionCount {
  list: ListKind;
  count: number;
}

export type ThreadRowModel = RowPosition & (
  | { kind: 'thread'; key: string; gone: boolean; node: ThreadNode; parent: ThreadNode | null; expandable: boolean; expanded: boolean }
  | { kind: 'chat'; key: string; gone: boolean; node: ThreadNode; chat: ChatSession }
  | ({ kind: 'actions'; key: string; gone: boolean; node: ThreadNode } & ActionCount)
);

/** A row in the form `useKeptPlaces` keeps: a thread (`chat` and `actions` null), a conversation of it, or what waits in it. */
interface PlacedRow {
  key: string;
  /** It left the list while the rows were held, and stands where it was. */
  gone: boolean;
  node: ThreadNode;
  chat: ChatSession | null;
  actions: ActionCount | null;
}

/** The rows that stand side by side: the threads, one thread's subthreads, its conversations, or what waits in it. */
interface RowGroup {
  id: string;
  rows: PlacedRow[];
}

/** One conversation is what its thread's row stands for; rows are drawn from this many on. */
const CHAT_ROWS_FROM = 2;
export const FIRST_THREADS = 7;
export const MORE_THREADS = 50;

export const threadKey = (id: number): string => `t:${id}`;
export const chatKey = (id: number): string => `c:${id}`;
const actionsKey = (id: number, list: ListKind): string => `a:${id}:${list}`;

/** What waits in each of the threads, the kinds with nothing left out. */
export function actionCounts(nodes: readonly ThreadNode[], items: readonly WaitingItem[]): Map<number, ActionCount[]> {
  return new Map(nodes.map(({ thread }) => [thread.id, (['confirm', 'todo'] as const)
    .map((list) => ({ list, count: countWaiting(items, list, thread.id) }))
    .filter(({ count }) => count > 0)]));
}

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

/** The group of the automations' rows at the top level, apart from that of the other threads (`top`). */
export const AUTOMATIONS = 'automations';

/**
 * Every row there could be, open or not. `placed`: the rows already on screen while they are held; no other comes in, so
 * that none moves. A thread keeps the rows of its conversations once it has them.
 */
export function rowGroups(nodes: ThreadNode[], placed: ReadonlySet<string> | null, actions: ReadonlyMap<number, ActionCount[]>): RowGroup[] {
  const groups: RowGroup[] = [];
  const group = (id: string, rows: PlacedRow[]) => groups.push({ id, rows: placed ? rows.filter((row) => placed.has(row.key)) : rows });
  const threadRow = (node: ThreadNode): PlacedRow => ({ key: threadKey(node.thread.id), gone: false, node, chat: null, actions: null });
  const add = (node: ThreadNode) => {
    const { id } = node.thread;
    const listed = node.chats.length >= CHAT_ROWS_FROM || node.chats.some((chat) => placed?.has(chatKey(chat.id)));
    group(`chats:${id}`, (listed ? node.chats : []).map((chat) => ({ key: chatKey(chat.id), gone: false, node, chat, actions: null })));
    group(`subthreads:${id}`, node.children.map(threadRow));
    node.children.forEach(add);
  };
  // Only under the threads at the top: theirs count what their subthreads ask.
  for (const node of nodes) {
    const { id } = node.thread;
    group(`actions:${id}`, (actions.get(id) ?? []).map((waiting) => ({ key: actionsKey(id, waiting.list), gone: false, node, chat: null, actions: waiting })));
  }
  group('top', nodes.filter((node) => !node.thread.automation).map(threadRow));
  group(AUTOMATIONS, nodes.filter((node) => node.thread.automation).map(threadRow));
  nodes.forEach(add);
  return groups;
}

/**
 * The rows of the tree from top to bottom, as they are drawn: the threads, then the automations. `between`: the items the
 * list adds between the two at the top level. `apart`: the automations are a tree of their own, counted from one.
 */
export function threadRows(groups: RowGroup[], open: ReadonlySet<number>, between: number, apart = false): ThreadRowModel[] {
  const rowsOf = new Map(groups.map((group) => [group.id, group.rows]));
  const rows: ThreadRowModel[] = [];
  const add = ({ key, gone, node }: PlacedRow, parent: ThreadNode | null, { level, posinset, setsize }: RowPosition) => {
    const chats = rowsOf.get(`chats:${node.thread.id}`) ?? [];
    const subthreads = rowsOf.get(`subthreads:${node.thread.id}`) ?? [];
    const actions = parent ? [] : rowsOf.get(`actions:${node.thread.id}`) ?? [];
    const setsizeBelow = actions.length + chats.length + subthreads.length;
    const expandable = setsizeBelow > 0;
    const expanded = expandable && open.has(node.thread.id);
    rows.push({ kind: 'thread', key, level, posinset, setsize, gone, node, parent, expandable, expanded });
    if (!expanded) return;
    const below = (index: number): RowPosition => ({ level: level + 1, posinset: index + 1, setsize: setsizeBelow });
    actions.forEach((row, index) => rows.push({ kind: 'actions', key: row.key, ...below(index), gone: row.gone, node, ...row.actions! }));
    chats.forEach((row, index) => rows.push({ kind: 'chat', key: row.key, ...below(actions.length + index), gone: row.gone, node, chat: row.chat! }));
    subthreads.forEach((row, index) => add(row, node, below(actions.length + chats.length + index)));
  };
  const top = rowsOf.get('top') ?? [];
  const automations = rowsOf.get(AUTOMATIONS) ?? [];
  const before = apart ? 0 : top.length + between;
  const setsize = top.length + between + (apart ? 0 : automations.length);
  top.forEach((row, index) => add(row, null, { level: 1, posinset: index + 1, setsize }));
  automations.forEach((row, index) => add(row, null, { level: 1, posinset: before + index + 1, setsize: apart ? automations.length : setsize }));
  return rows;
}
