import { useEffect } from 'react';
import { listPanes } from '../../../hooks/paneLayoutTree';
import { keepThreadTabs } from '../../threads/threadTabsStorage';
import type { NextTabs } from './tabs/useNextTabs';

/** Keeps the saved tabs of the threads looked at last, and of those that have a tab on the screen. */
export function useThreadTabsRetention({ items, layout }: Pick<NextTabs, 'items' | 'layout'>): void {
  const threads = new Map(items.flatMap(({ key, tab }) => (tab.status === 'ok' && tab.kind === 'thread' ? [[key, tab.data.threadId] as const] : [])));
  const shown = listPanes(layout.root).flatMap((pane) => threads.get(pane.activeTabId ?? '') ?? []);
  const shownIds = shown.join();
  const openIds = [...threads.values()].join();

  useEffect(() => {
    if (shownIds !== '') keepThreadTabs(shown, new Set(threads.values()));
    // Read anew at every render; the ids are what changes.
  }, [shownIds, openIds]);
}
