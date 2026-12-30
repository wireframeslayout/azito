// The tabs of every set that is open: the screen's own, and those inside each thread it has a tab of. A set that is drawn
// tells what it holds; one that is not (a thread not looked at since the page was loaded) is read from where it is saved.

import { threadRules } from '../../../threads/threadRules';
import { threadTabsKey } from '../../../threads/threadTabsStorage';
import { kindFor } from './tabKinds';
import { UPPER_RULES, type TabRules } from './tabRules';
import { renameServers } from './tabsRename';
import { peekTabs, TABS_KEY } from './tabsStorage';
import type { KnownTab, NextTab, TabsState } from './tabTypes';

/** A set that is drawn: what it holds, and how one of its tabs is selected. */
export interface DrawnSet {
  state: TabsState;
  select: (key: string) => void;
}

const drawn = new Map<string, DrawnSet>();
const listeners = new Set<() => void>();
/** Old server names to current ones: a set not drawn yet is still saved under the old name. */
let serverAliases: ReadonlyMap<string, string> = new Map();

const changed = (): void => listeners.forEach((listener) => listener());

export const drawnSets = (): ReadonlyMap<string, DrawnSet> => drawn;

/** A set is named by the key it is saved under (`savedAs`); nothing is written here. */
export function publishTabs(savedAs: string, set: DrawnSet): void {
  drawn.set(savedAs, set);
  changed();
}

export function withdrawTabs(savedAs: string): void {
  drawn.delete(savedAs);
  changed();
}

export function setServerAliases(aliases: ReadonlyMap<string, string>): void {
  serverAliases = aliases;
  changed();
}

export function subscribeOpenTabs(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function savedTabs(savedAs: string, rules: TabRules): readonly NextTab[] {
  const state = peekTabs(savedAs, rules);
  return state ? renameServers(state, serverAliases).tabs : [];
}

export function collectOpenTabs(): KnownTab[] {
  const tabsOf = (savedAs: string, rules: TabRules): KnownTab[] =>
    (drawn.get(savedAs)?.state.tabs ?? savedTabs(savedAs, rules)).filter((tab): tab is KnownTab => tab.status === 'ok');
  const upper = tabsOf(TABS_KEY, UPPER_RULES);
  const inside = upper.flatMap((tab) => {
    const threadId = kindFor(tab).threadOf(tab.data);
    return threadId === null ? [] : tabsOf(threadTabsKey(threadId), threadRules(threadId));
  });
  return [...upper, ...inside];
}
