// What the screen's tabs tell the narrow screen's menu and list and the bar under the screen, which stand outside them.

import { useSyncExternalStore } from 'react';
import type { IconName } from '../../../ui/Icon';
import type { TabKindName } from '../tabs/tabTypes';

export interface ActiveTab {
  tabCount: number;
  /** Null: no tab is selected, or it cannot be read. */
  kind: TabKindName | null;
  /** The thread and the conversation looked at in the selected tab, whether it is covered or not. */
  watchedId: string | null;
  threadId: number | null;
  /** What the selected tab shows has a "back" of its own. */
  ownBack: boolean;
  /** The name and picture of the selected tab; null when none is looked at (no tab, or something stands over them). */
  viewing: { title: string; icon: { name: IconName; color?: string } } | null;
}

let current: ActiveTab | null = null;
const listeners = new Set<() => void>();

export function publishActiveTab(next: ActiveTab | null): void {
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Null until the tabs have said what they hold. */
export function useActiveTab(): ActiveTab | null {
  return useSyncExternalStore(subscribe, () => current);
}
