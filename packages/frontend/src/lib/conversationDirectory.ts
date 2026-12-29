import type { ConversationReference } from '@azito/shared';
import type { ChatSession } from '../components/chat/sessionTypes';
import type { ProjectListItem, Session, Task, Window } from '../pages/workspace/types';
import { buildSearchIndex, normalizeSearch, searchIndex, type SearchItem } from './globalSearch/searchIndex';
import { findSessionWindow } from './windowMatch';

/** A chat or a window a message can name. */
export interface DirectoryEntry {
  kind: ConversationReference['kind'];
  number: number;
  name: string;
  projectId: number;
  projectName: string;
  serverName: string;
  state: ConversationReference['state'];
  /** Set for a chat. */
  sessionId?: number;
  /** A window's own ID, or the CLI window a chat is bound to. */
  windowId?: number;
  /** Set for a chat: numbers of windows that name it too. */
  formerNumbers?: number[];
  /** Set for a window. */
  tmuxTarget?: string;
  /** Epoch ms of the last use known to this screen; 0 when none is. */
  recent: number;
  item: SearchItem;
}

/** The conversation a message is written in. */
export type ReferenceSender = { sessionId: number } | { windowId: number };

export interface DirectorySources {
  projects: ProjectListItem[];
  tasks: Task[];
  chats: ChatSession[];
  /** The window listings of the servers, for the pane titles; a server not read yet has none. */
  sessions: Record<string, Session[]>;
  untitled: (number: number) => string;
  isWindowWorking: (window: Window) => boolean;
  windowRecent: (window: Window) => number;
}

const isWorkingChat = (chat: ChatSession) => chat.activity === 'running' || chat.activity === 'waiting';

export function buildDirectory({ projects, tasks, chats, sessions, untitled, isWindowWorking, windowRecent }: DirectorySources): DirectoryEntry[] {
  const items = buildSearchIndex(projects, tasks, {}, new Set(), sessions, chats.map((chat) => ({
    id: chat.id, number: chat.number, projectId: chat.projectId, title: chat.title ?? untitled(chat.number), untitled: chat.title == null, activity: chat.activity,
  })));
  const windows = new Map(items.flatMap((item) => (item.window ? [[item.id, item.window] as const] : [])));
  const windowState = (window: Window): DirectoryEntry['state'] => (window.sleeping ? 'sleeping' : isWindowWorking(window) ? 'responding' : 'idle');
  /** A window is found by the name it was given and by its pane's title, whichever of the two is shown. */
  const withBothNames = (item: SearchItem, window: Window): SearchItem => {
    const panes = findSessionWindow(window, sessions[window.serverName] ?? [])?.window.panes;
    const paneTitle = (panes?.find((pane) => pane.active) ?? panes?.[0])?.title;
    return { ...item, fields: [...item.fields, ...[window.label, paneTitle].flatMap((name) => (name ? [normalizeSearch(name)] : []))] };
  };
  return items.flatMap((found): DirectoryEntry[] => {
    const item = found.window ? withBothNames(found, found.window) : found;
    const shared = { name: item.title, projectId: item.projectId, projectName: item.projectName, item };
    if (item.window) {
      return [{ ...shared, kind: 'terminal', number: item.id, windowId: item.id, serverName: item.window.serverName, tmuxTarget: item.window.tmuxTarget, state: windowState(item.window), recent: windowRecent(item.window) }];
    }
    if (item.kind !== 'chat') return [];
    const chat = chats.find((c) => c.id === item.id)!;
    const cliWindow = chat.owner === 'cli' && chat.windowId !== null ? windows.get(chat.windowId) : undefined;
    return [{
      ...shared, kind: 'chat', number: chat.number, sessionId: chat.id, serverName: chat.serverName,
      ...(chat.windowId !== null && { windowId: chat.windowId }),
      formerNumbers: chat.formerNumbers,
      state: cliWindow ? windowState(cliWindow) : isWorkingChat(chat) ? 'responding' : 'idle',
      // The hub's times are UTC without saying so.
      recent: Date.parse(`${chat.updatedAt.replace(' ', 'T')}Z`),
    }];
  });
}

/** What a number names, looked up in the hub's order: a chat, the chat taken from a window, a CLI window's chat, a window. */
export function findByNumber(entries: readonly DirectoryEntry[], number: number): DirectoryEntry | null {
  return entries.find((e) => e.kind === 'chat' && e.number === number)
    ?? entries.find((e) => e.formerNumbers?.includes(number))
    ?? entries.find((e) => e.kind === 'chat' && e.windowId === number)
    ?? entries.find((e) => e.kind === 'terminal' && e.number === number)
    ?? null;
}

export function findSender(entries: readonly DirectoryEntry[], sender: ReferenceSender): DirectoryEntry | null {
  if ('windowId' in sender) {
    const bound = entries.find((e) => e.kind === 'chat' && e.windowId === sender.windowId);
    if (bound) return bound;
    const named = findByNumber(entries, sender.windowId);
    // A window left open after its conversation was moved is not that chat.
    return named?.formerNumbers?.includes(sender.windowId)
      ? entries.find((e) => e.kind === 'terminal' && e.number === sender.windowId) ?? null
      : named;
  }
  return entries.find((e) => e.sessionId === sender.sessionId) ?? null;
}

/**
 * The conversations to offer for what follows `@`: the one a number names first, then those of the sender's project, then
 * the most recently used. The sender and the CLI window of a chat (listed as that chat) are left out.
 */
export function suggestConversations(entries: readonly DirectoryEntry[], query: string, sender: ReferenceSender, limit: number): DirectoryEntry[] {
  const self = findSender(entries, sender);
  const offered = entries.filter((e) => e !== self && !(e.kind === 'terminal' && findByNumber(entries, e.number) !== e));
  const byItem = new Map(offered.map((entry) => [entry.item, entry]));
  const typed = normalizeSearch(query);
  const rank = (e: DirectoryEntry) => [Number(e.item.identifiers.includes(typed)), Number(e.projectId === self?.projectId), e.recent, e.number];
  return searchIndex(offered.map((entry) => entry.item), query)
    .map((item) => byItem.get(item)!)
    .sort((a, b) => {
      const [left, right] = [rank(a), rank(b)];
      const at = left.findIndex((value, i) => value !== right[i]);
      return at < 0 ? 0 : right[at] - left[at];
    })
    .slice(0, limit);
}
