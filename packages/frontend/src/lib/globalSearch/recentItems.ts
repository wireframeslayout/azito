import type { SearchItem } from './searchIndex';

export function recentItems(items: SearchItem[], recentProjectIds: readonly number[]): SearchItem[] {
  const windows = items.filter(item => item.window && item.active);
  const tasks = items.filter(item => item.kind === 'task' && item.recent > 0).sort((a, b) => b.recent - a.recent).slice(0, 5);
  const projects = recentProjectIds.flatMap(id => items.filter(item => item.kind === 'project' && item.id === id));
  // The hub lists the most recently used first.
  const chats = items.filter(item => item.kind === 'chat').slice(0, 5);
  return [...windows, ...tasks, ...chats, ...projects];
}
