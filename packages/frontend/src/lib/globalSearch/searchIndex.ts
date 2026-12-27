import { formatWindowId, formatWindowTitleLine, resolveWindowTitle } from '@azito/shared';
import { findSessionWindow } from '../windowMatch';
import { RUNNING_STATUSES } from '../taskStatus';
import type { ProjectListItem, Session, Task, Window } from '../../pages/workspace/types';

export type SearchKind = 'window' | 'task' | 'project' | 'chat';
export interface SearchItem {
  kind: SearchKind;
  id: number;
  /** A chat's W-number. */
  number?: number;
  title: string;
  projectId: number;
  projectName: string;
  fields: string[];
  /** The item's own numbers (`#371` / `371` for a task, `W-806` / `806` for a window), not what it merely relates to. */
  identifiers: string[];
  /** A chat without a title of its own: `title` is its generated "Chat W-n" name and already carries the number. */
  untitled?: boolean;
  window?: Window;
  task?: Task;
  recent: number;
  active: boolean;
}

/** A headless conversation, as far as search needs it. */
export interface SearchChat {
  id: number;
  number: number;
  projectId: number;
  /** The name shown: its title, or "Chat W-n" while it has none. */
  title: string;
  /** True while the chat has no title of its own (its displayed name is generated from the number). */
  untitled: boolean;
  activity: string;
}

export function normalizeSearch(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().trim();
}

export function buildSearchIndex(projects: ProjectListItem[], tasks: Task[], taskOpenedAt: Record<number, number>, activeWindowIds: ReadonlySet<number>, sessions: Record<string, Session[]>, chats: readonly SearchChat[] = []): SearchItem[] {
  const items: SearchItem[] = [];
  const projectById = new Map(projects.map(project => [project.id, project]));
  const seenWindows = new Set<number>();
  const addWindow = (window: Window, project: ProjectListItem, task?: Task) => {
    if (seenWindows.has(window.id)) return;
    seenWindows.add(window.id);
    const matched = findSessionWindow(window, sessions[window.serverName] ?? []);
    const pane = matched?.window.panes.find(p => p.active) ?? matched?.window.panes[0];
    const display = resolveWindowTitle({ ...window, paneTitle: pane?.title, paneCommand: pane?.command, taskTitle: task?.title });
    const title = display.title;
    items.push({ kind: 'window', id: window.id, title, projectId: project.id, projectName: project.name,
      fields: [title, formatWindowTitleLine(display), formatWindowId(window.id), `w${window.id}`, String(window.id), window.serverName, project.name, task?.title ?? '', task ? `#${task.id}` : ''].map(normalizeSearch),
      identifiers: [formatWindowId(window.id), `w${window.id}`, String(window.id)].map(normalizeSearch),
      window, task, recent: task ? taskOpenedAt[task.id] ?? 0 : 0, active: activeWindowIds.has(window.id) });
  };
  for (const task of tasks) {
    const project = projectById.get(task.projectId);
    if (!project) continue;
    items.push({ kind: 'task', id: task.id, title: task.title, projectId: project.id, projectName: project.name,
      fields: [task.title, `#${task.id}`, String(task.id), project.name, task.status, task.sourceRef ?? ''].map(normalizeSearch), task,
      identifiers: [`#${task.id}`, String(task.id)],
      recent: taskOpenedAt[task.id] ?? 0, active: RUNNING_STATUSES.has(task.status) });
    for (const window of task.windows ?? []) addWindow(window, project, task);
  }
  for (const project of projects) {
    items.push({ kind: 'project', id: project.id, title: project.name, projectId: project.id, projectName: project.name,
      fields: [project.name].map(normalizeSearch), identifiers: [], recent: 0, active: false });
    for (const window of project.windows ?? []) addWindow(window, project);
  }
  for (const chat of chats) {
    const project = projectById.get(chat.projectId);
    if (!project) continue;
    const numbers = [formatWindowId(chat.number), `w${chat.number}`, String(chat.number)];
    items.push({ kind: 'chat', id: chat.id, number: chat.number, title: chat.title, untitled: chat.untitled, projectId: project.id, projectName: project.name,
      fields: [chat.title, project.name, ...numbers].map(normalizeSearch),
      identifiers: numbers.map(normalizeSearch), recent: 0, active: chat.activity !== 'idle' });
  }
  return items;
}

function score(field: string, term: string): number {
  if (field === term) return 4;
  if (field.startsWith(term)) return 3;
  if (field.split(/[^\p{L}\p{N}]+/u).some(word => word.startsWith(term))) return 2;
  return field.includes(term) ? 1 : 0;
}

const OWN_NUMBER = 3;

/** How directly the query names the item itself: its number (3), its whole name (2), the start of its name (1). */
function ownMatch(item: SearchItem, query: string): number {
  if (!query) return 0;
  if (item.identifiers.includes(query)) return OWN_NUMBER;
  const name = normalizeSearch(item.title);
  if (name === query) return 2;
  return name.startsWith(query) ? 1 : 0;
}

/**
 * Orders two items (or the best items of two kinds) by `ownMatch`, ahead of the usual kind order. A bare number can be
 * both a task's and a window's: the task goes first. `0` leaves the order to the caller.
 */
export function compareOwnMatch(a: SearchItem | undefined, b: SearchItem | undefined, query: string): number {
  const normalized = normalizeSearch(query);
  const rankA = a ? ownMatch(a, normalized) : 0;
  const rankB = b ? ownMatch(b, normalized) : 0;
  if (rankA !== rankB) return rankB - rankA;
  return rankA === OWN_NUMBER ? Number(b?.kind === 'task') - Number(a?.kind === 'task') : 0;
}

export function searchIndex(items: SearchItem[], query: string): SearchItem[] {
  const normalized = normalizeSearch(query);
  const terms = normalized ? normalized.split(/\s+/u) : [];
  return items.map(item => {
    const fields = item.fields;
    const scores = terms.map(term => Math.max(...fields.map(field => score(field, term))));
    return { item, score: scores.length ? Math.min(...scores) : 1 };
  }).filter(result => result.score > 0).sort((a, b) => compareOwnMatch(a.item, b.item, normalized) || b.score - a.score || Number(b.item.active) - Number(a.item.active) || b.item.recent - a.item.recent || a.item.title.localeCompare(b.item.title) || a.item.id - b.item.id).map(result => result.item);
}
