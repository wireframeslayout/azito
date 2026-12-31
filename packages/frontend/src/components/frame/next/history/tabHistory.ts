// What a history entry says of the tabs, and what a change of them does to the history. Only numbers of tabs are kept there.

import { listPanes } from '../../../../hooks/paneLayoutTree';
import { selectTab } from '../tabs/tabsState';
import { TABS_KEY } from '../tabs/tabsStorage';
import type { TabsState } from '../tabs/tabTypes';
import { threadTabsKey } from '../../../threads/threadTabsStorage';

/** What one set of tabs shows. */
export interface SetView {
  panes: number;
  all: ReadonlySet<number>;
  /** The selected tab of each pane, that of the pane last touched at the end. */
  shown: number[];
}

/** The sets on the screen: the screen's own, then those of the threads it shows. */
export type View = ReadonlyMap<string, SetView>;

/** A narrow screen shows the pane last touched alone. */
function setView({ tabs, layout }: TabsState, narrow: boolean): SetView {
  const panes = listPanes(layout.root);
  const focused = panes.find((pane) => pane.id === layout.focusedPaneId)!;
  const seen = narrow ? [focused] : [...panes.filter((pane) => pane !== focused), focused];
  return {
    panes: panes.length,
    all: new Set(tabs.map((tab) => tab.no)),
    shown: seen.flatMap((pane) => tabs.find((tab) => tab.key === pane.activeTabId)?.no ?? []),
  };
}

export function viewOf(sets: ReadonlyMap<string, TabsState>, narrow: boolean): View {
  const view = new Map<string, SetView>();
  const upper = sets.get(TABS_KEY);
  if (!upper) return view;
  const own = setView(upper, narrow);
  view.set(TABS_KEY, own);
  for (const tab of upper.tabs) {
    if (tab.status !== 'ok' || tab.kind !== 'thread' || !own.shown.includes(tab.no)) continue;
    const key = threadTabsKey(tab.data.threadId);
    const inner = sets.get(key);
    if (inner) view.set(key, setView(inner, narrow));
  }
  return view;
}

export const numbersOf = (view: View): number[] => [...view.values()].flatMap((set) => set.shown);

/** The same for two views that look the same: which pane was touched last shows nowhere. */
export const lookOf = (view: View): string => numbersOf(view).sort((a, b) => a - b).join();

/** The same, of the screen's own tabs alone: it does not change when a thread draws its own. */
export const upperLookOf = (view: View): string => [...(view.get(TABS_KEY)?.shown ?? [])].sort((a, b) => a - b).join();

/** The numbers an entry holds, or null where it holds none. */
export function recordedOf(state: unknown): number[] | null {
  const kept = (state as { tabViews?: unknown } | null)?.tabViews;
  return Array.isArray(kept) && kept.every((no) => typeof no === 'number') ? kept : null;
}

/**
 * What a change from `prev` to `next` does to the entry that holds `recorded`. A new entry only for a tab that was opened
 * or selected: a tab that was closed or moved to another pane, a set that has just appeared or been renamed, and a change
 * of the pane last touched alone are written over the entry.
 */
export function stepFor(prev: View | null, next: View, recorded: number[] | null): 'none' | 'push' | 'replace' {
  if (recorded?.join() === numbersOf(next).join()) return 'none';
  if (!recorded || !prev) return 'replace';
  let chosen = false;
  for (const [key, set] of next) {
    const before = prev.get(key);
    if (!before) continue;
    if (before.panes !== set.panes || [...before.all].some((no) => !set.all.has(no))) return 'replace';
    chosen ||= before.shown.length > 0 && set.shown.some((no) => !before.shown.includes(no));
  }
  return chosen ? 'push' : 'replace';
}

/** Whether a thread on screen has not drawn its tabs yet. */
export function awaitsThread(sets: ReadonlyMap<string, TabsState>, narrow: boolean): boolean {
  const upper = sets.get(TABS_KEY);
  if (!upper) return true;
  const { shown } = setView(upper, narrow);
  return upper.tabs.some((tab) => tab.status === 'ok' && tab.kind === 'thread' && shown.includes(tab.no) && !sets.has(threadTabsKey(tab.data.threadId)));
}

export interface RestorePlan {
  /** In the order to be selected: the last one is the tab last touched. */
  selections: { set: string; key: string }[];
  /** The sets as they are once all are selected. */
  sets: ReadonlyMap<string, TabsState>;
  /** Whether selecting them would change what a set shows or which pane was touched last. */
  changes: boolean;
  /** Numbers found in no set: closed, or of a thread that has not been drawn since the page was loaded. */
  missing: number[];
  /** Nothing of the screen's own tabs that the entry showed is left. */
  upperGone: boolean;
}

export function restorePlan(sets: ReadonlyMap<string, TabsState>, numbers: number[]): RestorePlan {
  const next = new Map(sets);
  const selections: RestorePlan['selections'] = [];
  const missing: number[] = [];
  for (const no of numbers) {
    const found = [...next].find(([, state]) => state.tabs.some((tab) => tab.no === no));
    if (!found) {
      missing.push(no);
      continue;
    }
    const [set, state] = found;
    const { key } = state.tabs.find((tab) => tab.no === no)!;
    next.set(set, selectTab(state, key));
    selections.push({ set, key });
  }
  const changes = [...next].some(([set, state]) => JSON.stringify(state.layout) !== JSON.stringify(sets.get(set)!.layout));
  return { selections, sets: next, changes, missing, upperGone: numbers.length > 0 && !selections.some(({ set }) => set === TABS_KEY) };
}
