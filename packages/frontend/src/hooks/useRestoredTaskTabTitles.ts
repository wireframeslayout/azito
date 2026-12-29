import { useEffect } from 'react';
import type { PersistedTab } from './useTabPersistence';

/**
 * A task tab saved while this browser was a `read` device's is named `#<id>`; it gets the task's title back once the list has it.
 */
export function useRestoredTaskTabTitles(
  tabs: readonly PersistedTab[],
  tasks: ReadonlyArray<{ id: number; title: string }>,
  renameTab: (tabId: string, label: string) => void,
): void {
  useEffect(() => {
    for (const tab of tabs) {
      if (tab.type !== 'task' || tab.label !== `#${tab.entityId}`) continue;
      const task = tasks.find((candidate) => candidate.id === tab.entityId);
      if (task) renameTab(tab.id, task.title);
    }
  }, [tabs, tasks, renameTab]);
}
