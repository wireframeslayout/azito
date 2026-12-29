import type { KnownTab, NextTab, TabsState } from './tabTypes';

export type NewTab = Pick<KnownTab, 'key' | 'kind' | 'data' | 'title'>;

function definedFields(data: object): object {
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
}

/** Selects the tab of the same id, taking over what the request newly says (a line); else adds one at the end. */
export function openTab(state: TabsState, tab: NewTab): TabsState {
  const existing = state.tabs.find((t) => t.key === tab.key);
  if (!existing) {
    const added = { ...tab, status: 'ok', openerId: state.activeId, raw: null } as KnownTab;
    return { tabs: [...state.tabs, added], activeId: tab.key };
  }
  // A tab this version cannot read is only selected: its saved value stays as it is.
  if (existing.status === 'ok') {
    const data = { ...existing.data, ...definedFields(tab.data) };
    const changed = JSON.stringify(data) !== JSON.stringify(existing.data);
    if (changed) {
      return { tabs: state.tabs.map((t) => (t === existing ? { ...existing, data } as KnownTab : t)), activeId: tab.key };
    }
  }
  return selectTab(state, tab.key);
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
