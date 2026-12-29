import { createPane, findPane, listPanes, normalizeLayout, reconcile, reseedPaneIdCounter, type LayoutNode } from '../../../../hooks/paneLayoutTree';
import { asRecord, isKindName, kindFor, TAB_KINDS } from './tabKinds';
import { activeKey, arrange, emptyState, selectTab } from './tabsState';
import type { KnownTab, NextTab, TabsLayout, TabsState, UnknownTabEntry } from './tabTypes';

export const TABS_KEY = 'azito.frame.next.tabs';

const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const isTextOrAbsent = (value: unknown): boolean => value === undefined || value === null || typeof value === 'string';

/** Null when this version cannot read the entry: an unknown kind, or a shape that is not the kind's. */
function readKnown(entry: unknown): KnownTab | null {
  const raw = asRecord(entry);
  if (!raw || !isKindName(raw.kind) || !isTextOrAbsent(raw.title) || !isTextOrAbsent(raw.openerId)) return null;
  const data = TAB_KINDS[raw.kind].parse(raw.data);
  if (!data || kindFor({ kind: raw.kind }).idOf(data) !== raw.id) return null;
  return { status: 'ok', key: raw.id as string, kind: raw.kind, data, title: textOrNull(raw.title), openerId: textOrNull(raw.openerId), raw } as KnownTab;
}

function readEntries(entries: unknown[]): NextTab[] {
  const used = new Set<string>();
  const unique = (wanted: string): string => {
    let key = wanted;
    for (let n = 2; used.has(key); n++) key = `${wanted}#${n}`;
    used.add(key);
    return key;
  };
  return entries.map((entry, index): NextTab => {
    const known = readKnown(entry);
    // A second entry of one id is not merged away: it stays as it was saved.
    if (known && !used.has(known.key)) {
      used.add(known.key);
      return known;
    }
    const raw = asRecord(entry);
    const unknown: UnknownTabEntry = {
      status: 'unknown',
      key: unique(textOrNull(raw?.id) ?? `unreadable:${index}`),
      title: textOrNull(raw?.title),
      openerId: textOrNull(raw?.openerId),
      raw: entry,
    };
    return unknown;
  });
}

/** One pane, or two side by side with a tab in each: the only shapes the new screen draws. */
function isDrawable(root: LayoutNode): boolean {
  if (root.type === 'pane') return true;
  return root.dir === 'row' && [root.a, root.b].every((side) => side.type === 'pane' && side.tabIds.length > 0);
}

/**
 * The saved panes, fitted to the tabs that are there (an older version opens and closes without them). One pane when
 * none were saved, or what was saved cannot be drawn.
 */
function readLayout(saved: unknown, keys: string[]): TabsLayout {
  const record = asRecord(saved);
  const root = record && normalizeLayout(record.root);
  if (!root || !isDrawable(root)) {
    const pane = createPane(keys, keys[0] ?? null);
    return { root: pane, focusedPaneId: pane.id };
  }
  reseedPaneIdCounter(root);
  const focused = typeof record.focusedPaneId === 'string' ? findPane(root, record.focusedPaneId) : null;
  const focusedPaneId = (focused ?? listPanes(root)[0]).id;
  return { root: reconcile(root, keys, focusedPaneId), focusedPaneId };
}

interface Saved {
  state: TabsState;
  /** The saved value around the tabs, so that fields a newer version added are written back. */
  envelope: Record<string, unknown>;
}

function read(saved: string): Saved | null {
  let value: unknown;
  try {
    value = JSON.parse(saved);
  } catch {
    return null;
  }
  const envelope = asRecord(value);
  if (!envelope || envelope.v !== 1 || !Array.isArray(envelope.tabs)) return null;
  const tabs = readEntries(envelope.tabs);
  const layout = readLayout(envelope.layout, tabs.map((t) => t.key));
  const state = arrange(tabs, layout.root, layout.focusedPaneId);
  // The selection an older version wrote wins over the panes it did not know of.
  return { state: typeof envelope.activeId === 'string' ? selectTab(state, envelope.activeId) : state, envelope };
}

/** `canSave` is false when writing would destroy a saved value that could not be read or copied. */
export function loadTabs(storageKey: string): Saved & { canSave: boolean } {
  const empty: Saved = { state: emptyState(), envelope: {} };
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === null) return { ...empty, canSave: true };
    const found = read(saved);
    if (found) return { ...found, canSave: true };
    localStorage.setItem(`${storageKey}.broken`, saved);
    return { ...empty, canSave: true };
  } catch (error) {
    console.error('The saved tabs could not be read or set aside', error);
    return { ...empty, canSave: false };
  }
}

function written(tab: NextTab): unknown {
  if (tab.status === 'unknown') return tab.raw;
  return {
    ...tab.raw,
    id: tab.key,
    kind: tab.kind,
    title: tab.title,
    openerId: tab.openerId,
    data: { ...asRecord(tab.raw?.data), ...tab.data },
  };
}

/**
 * False when the browser did not take it. The tabs are written left to right with the selected one, so that a version
 * that knows no panes opens them as one row.
 */
export function saveTabs(storageKey: string, { state, envelope }: Saved): boolean {
  try {
    const value = { ...envelope, v: 1, tabs: state.tabs.map(written), activeId: activeKey(state), layout: state.layout };
    localStorage.setItem(storageKey, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
