import { useCallback } from 'react';
import type { TabData } from './tabs/tabTypes';
import { useOpenTab } from './useOpenTab';

/** Asks the new screen for the tab of the list of actions, from wherever one is. */
export function useOpenActions(): (request: TabData['actions']) => void {
  const openTab = useOpenTab();
  return useCallback((request) => openTab('actions', request), [openTab]);
}
