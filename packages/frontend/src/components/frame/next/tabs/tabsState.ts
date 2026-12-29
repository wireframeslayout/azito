import type { KnownTab, NextTab, TabsState } from './tabTypes';

export type NewTab = Pick<KnownTab, 'key' | 'kind' | 'data' | 'title'>;

function definedFields(data: object): object {
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
}

/** The tab with what `data` names, `undefined` included; the tab itself when nothing is changed by it. */
function withData(tab: KnownTab, data: KnownTab['data']): KnownTab {
  const merged = { ...tab.data, ...data };
  return JSON.stringify(merged) === JSON.stringify(tab.data) ? tab : ({ ...tab, data: merged } as KnownTab);
}

/** Selects the tab of the same id, taking over what the request newly says (a line); else adds one at the end. */
export function openTab(state: TabsState, tab: NewTab): TabsState {
  if (!state.tabs.some((t) => t.key === tab.key)) {
    const added = { ...tab, status: 'ok', openerId: state.activeId, raw: null } as KnownTab;
    return { tabs: [...state.tabs, added], activeId: tab.key };
  }
  return selectTab(setTabData(state, tab.key, definedFields(tab.data) as KnownTab['data']), tab.key);
}

/** Takes over what `data` says without selecting the tab. A tab this version cannot read keeps its saved value. */
export function setTabData(state: TabsState, key: string, data: KnownTab['data']): TabsState {
  const existing = state.tabs.find((t) => t.key === key);
  if (existing?.status !== 'ok') return state;
  const next = withData(existing, data);
  return next === existing ? state : { ...state, tabs: state.tabs.map((t) => (t === existing ? next : t)) };
}

export function selectTab(state: TabsState, key: string): TabsState {
  if (state.activeId === key || !state.tabs.some((t) => t.key === key)) return state;
  return { ...state, activeId: key };
}

/** Closing the selected tab goes back to the one it was opened from, else to its neighbour. */
export function closeTab(state: TabsState, key: string): TabsState {
  const index = state.tabs.findIndex((t) => t.key === key);
  if (index === -1) return state;
  const tabs = state.tabs.filter((t) => t.key !== key);
  if (state.activeId !== key) return { ...state, tabs };
  const opener = tabs.find((t) => t.key === state.tabs[index].openerId);
  const next: NextTab | undefined = opener ?? tabs[Math.min(index, tabs.length - 1)];
  return { tabs, activeId: next?.key ?? null };
}

export function moveTab(state: TabsState, key: string, toIndex: number): TabsState {
  const from = state.tabs.findIndex((t) => t.key === key);
  if (from === -1 || toIndex === from || toIndex < 0 || toIndex >= state.tabs.length) return state;
  const tabs = [...state.tabs];
  const [moved] = tabs.splice(from, 1);
  tabs.splice(toIndex, 0, moved);
  return { ...state, tabs };
}

export function setTabTitle(state: TabsState, key: string, title: string): TabsState {
  const tab = state.tabs.find((t) => t.key === key);
  if (tab?.status !== 'ok' || tab.title === title) return state;
  return { ...state, tabs: state.tabs.map((t) => (t === tab ? { ...tab, title } : t)) };
}

/** Takes the saved names out of the tabs `isPrivate` picks; the state itself when none has one. */
export function forgetTitles(state: TabsState, isPrivate: (tab: KnownTab) => boolean): TabsState {
  const named = (tab: NextTab): tab is KnownTab => tab.status === 'ok' && tab.title !== null && isPrivate(tab);
  if (!state.tabs.some(named)) return state;
  return { ...state, tabs: state.tabs.map((tab) => (named(tab) ? { ...tab, title: null } : tab)) };
}
