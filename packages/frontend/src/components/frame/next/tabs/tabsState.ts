import {
  closeTab as closeInTree,
  createPane,
  findPane,
  findPaneByTab,
  listPanes,
  mergePaneIntoNext,
  moveTab as moveInTree,
  openTab as openInTree,
  replaceTabId,
  setActiveTab,
  setRatio,
  splitPane,
  type LayoutNode,
  type PaneNode,
} from '../../../../hooks/paneLayoutTree';
import type { KnownTab, NextTab, TabsState } from './tabTypes';

export type NewTab = Pick<KnownTab, 'key' | 'kind' | 'data' | 'title'>;
export type Side = 'left' | 'right';

export function emptyState(): TabsState {
  const pane = createPane();
  return { tabs: [], layout: { root: pane, focusedPaneId: pane.id } };
}

/** The selected tab of the pane last touched. */
export function activeKey(state: TabsState): string | null {
  return findPane(state.layout.root, state.layout.focusedPaneId)!.activeTabId;
}

/** Every change to the panes ends here: the tabs follow their order, and the focus stays on a pane that exists. */
export function arrange(tabs: NextTab[], root: LayoutNode, focusedPaneId: string): TabsState {
  const panes = listPanes(root);
  const focused = panes.find((pane) => pane.id === focusedPaneId) ?? panes[0];
  const byKey = new Map(tabs.map((tab) => [tab.key, tab]));
  const ordered = panes.flatMap((pane) => pane.tabIds.map((key) => byKey.get(key)!));
  return { tabs: ordered, layout: { root, focusedPaneId: focused.id } };
}

/** The state itself when neither the panes nor the focus changed. */
function withLayout(state: TabsState, root: LayoutNode, focusedPaneId: string): TabsState {
  if (root === state.layout.root && focusedPaneId === state.layout.focusedPaneId) return state;
  return arrange(state.tabs, root, focusedPaneId);
}

function definedFields(data: object): object {
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
}

/** The tab with what `data` names, `undefined` included; the tab itself when nothing is changed by it. */
function withData(tab: KnownTab, data: KnownTab['data']): KnownTab {
  const merged = { ...tab.data, ...data };
  return JSON.stringify(merged) === JSON.stringify(tab.data) ? tab : ({ ...tab, data: merged } as KnownTab);
}

/**
 * Selects the tab of the same id where it is, taking over what the request newly says (a line); else adds one to the
 * pane last touched.
 */
export function openTab(state: TabsState, tab: NewTab): TabsState {
  if (!state.tabs.some((t) => t.key === tab.key)) {
    const added = { ...tab, status: 'ok', openerId: activeKey(state), raw: null } as KnownTab;
    const { root, paneId } = openInTree(state.layout.root, tab.key, state.layout.focusedPaneId);
    return arrange([...state.tabs, added], root, paneId);
  }
  return selectTab(setTabData(state, tab.key, definedFields(tab.data) as KnownTab['data']), tab.key);
}

/**
 * Puts `tab` where the tab `key` is: the same pane and place, selected there if that one was. The pane last touched
 * stays. A tab of the new id that is already there is left where it is, and takes the selection over.
 */
export function replaceTab(state: TabsState, key: string, tab: NewTab): TabsState {
  const pane = findPaneByTab(state.layout.root, key);
  if (!pane) return state;
  if (state.tabs.some((t) => t.key === tab.key)) {
    return closeTab(activeKey(state) === key ? selectTab(state, tab.key) : state, key);
  }
  const tabs = state.tabs.map((t): NextTab => {
    if (t.key === key) return { ...tab, status: 'ok', openerId: t.openerId, raw: null } as KnownTab;
    return t.openerId === key ? { ...t, openerId: tab.key } : t;
  });
  return { tabs, layout: { ...state.layout, root: replaceTabId(state.layout.root, key, tab.key) } };
}

/** Takes over what `data` says without selecting the tab. A tab this version cannot read keeps its saved value. */
export function setTabData(state: TabsState, key: string, data: KnownTab['data']): TabsState {
  const existing = state.tabs.find((t) => t.key === key);
  if (existing?.status !== 'ok') return state;
  const next = withData(existing, data);
  return next === existing ? state : { ...state, tabs: state.tabs.map((t) => (t === existing ? next : t)) };
}

export function selectTab(state: TabsState, key: string): TabsState {
  const pane = findPaneByTab(state.layout.root, key);
  if (!pane) return state;
  return withLayout(state, setActiveTab(state.layout.root, pane.id, key), pane.id);
}

/**
 * Closing the selected tab of a pane goes back to the one it was opened from, else to its neighbour, within that pane.
 * A pane left empty goes away.
 */
export function closeTab(state: TabsState, key: string): TabsState {
  const pane = findPaneByTab(state.layout.root, key);
  if (!pane) return state;
  let { root } = state.layout;
  if (pane.activeTabId === key) {
    const rest = pane.tabIds.filter((t) => t !== key);
    const openerId = state.tabs.find((t) => t.key === key)!.openerId;
    const next = rest.find((t) => t === openerId) ?? rest[Math.min(pane.tabIds.indexOf(key), rest.length - 1)];
    if (next !== undefined) root = setActiveTab(root, pane.id, next);
  }
  return arrange(state.tabs.filter((t) => t.key !== key), closeInTree(root, pane.id, key), state.layout.focusedPaneId);
}

/** Reorders within the pane of the tab: `toIndex` is where it ends up there. The selection stays. */
export function moveTab(state: TabsState, key: string, toIndex: number): TabsState {
  const pane = findPaneByTab(state.layout.root, key);
  if (!pane) return state;
  const from = pane.tabIds.indexOf(key);
  if (toIndex === from || toIndex < 0 || toIndex >= pane.tabIds.length) return state;
  // The tree takes the place to insert at while the tab is still in the row.
  const moved = moveInTree(state.layout.root, key, pane.id, pane.id, toIndex > from ? toIndex + 1 : toIndex);
  return withLayout(state, setActiveTab(moved, pane.id, pane.activeTabId!), state.layout.focusedPaneId);
}

/**
 * Moves the tab to the other side, which becomes the pane last touched. With one pane, that splits it, which takes a
 * second tab to stay behind.
 */
export function moveToSide(state: TabsState, key: string, side: Side, index?: number): TabsState {
  const { root } = state.layout;
  const from = findPaneByTab(root, key);
  if (!from) return state;
  const panes = listPanes(root);
  if (panes.length > 1) {
    const to = panes[side === 'left' ? 0 : 1];
    return to.id === from.id ? state : arrange(state.tabs, moveInTree(root, key, from.id, to.id, index), to.id);
  }
  if (from.tabIds.length < 2) return state;
  const split = splitPane(root, from.id, side, key, from.id);
  return arrange(state.tabs, split, findPaneByTab(split, key)!.id);
}

/** Puts both panes into one, left before right, keeping what was selected. */
export function mergePanes(state: TabsState): TabsState {
  const panes: PaneNode[] = listPanes(state.layout.root);
  if (panes.length < 2) return state;
  const [left, right] = panes;
  const selected = activeKey(state)!;
  const merged = mergePaneIntoNext(state.layout.root, right.id);
  return arrange(state.tabs, setActiveTab(merged, left.id, selected), left.id);
}

export function focusPane(state: TabsState, paneId: string): TabsState {
  return findPane(state.layout.root, paneId) ? withLayout(state, state.layout.root, paneId) : state;
}

export function resizeSplit(state: TabsState, splitPath: string, ratio: number): TabsState {
  return withLayout(state, setRatio(state.layout.root, splitPath, ratio), state.layout.focusedPaneId);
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
