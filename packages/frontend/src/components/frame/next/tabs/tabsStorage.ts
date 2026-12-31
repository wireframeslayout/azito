import { createPane, findPane, findPaneByTab, listPanes, normalizeLayout, reconcile, reseedPaneIdCounter, type LayoutNode } from '../../../../hooks/paneLayoutTree';
import { asRecord, isKindName, kindFor, TAB_KINDS } from './tabKinds';
import { isTabNo, nextTabNo, noteTabNo } from './tabNumbers';
import { UPPER_RULES, type TabRules } from './tabRules';
import { activeKey, arrange, selectTab } from './tabsState';
import type { KnownTab, NextTab, TabsLayout, TabsState, UnknownTabEntry } from './tabTypes';

export const TABS_KEY = 'azito.frame.next.tabs';

const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const isTextOrAbsent = (value: unknown): boolean => value === undefined || value === null || typeof value === 'string';

/** Null when the entry cannot be read here: a kind unknown or not taken, or a shape that is not the kind's. */
function readKnown(entry: unknown, rules: TabRules): Omit<KnownTab, 'no'> | null {
  const raw = asRecord(entry);
  if (!raw || !isKindName(raw.kind) || !isTextOrAbsent(raw.title) || !isTextOrAbsent(raw.openerId)) return null;
  const { level } = TAB_KINDS[raw.kind];
  if (level !== 'any' && level !== rules.level) return null;
  const data = TAB_KINDS[raw.kind].parse(raw.data);
  if (!data || kindFor({ kind: raw.kind }).idOf(data) !== raw.id) return null;
  return { status: 'ok', key: raw.id as string, kind: raw.kind, data, title: textOrNull(raw.title), openerId: textOrNull(raw.openerId), raw } as Omit<KnownTab, 'no'>;
}

/** `renumbered`: a tab was saved without a number of its own (an older version opened it), and has one now. */
function readEntries(entries: unknown[], rules: TabRules): { tabs: NextTab[]; renumbered: boolean } {
  const used = new Set<string>();
  const numbers = new Set<number>();
  let renumbered = false;
  // All of them first: a new one must not be one that a later entry has.
  entries.forEach((entry) => {
    const no = asRecord(entry)?.no;
    if (isTabNo(no)) noteTabNo(no);
  });
  const numberOf = (entry: unknown, readable: boolean): number => {
    const saved = asRecord(entry)?.no;
    if (isTabNo(saved) && !numbers.has(saved)) {
      numbers.add(saved);
      return saved;
    }
    // One that cannot be read is written back as it was, so nothing is saved for it.
    renumbered ||= readable;
    return nextTabNo();
  };
  // The id of the tab that is always there is kept for it: an entry that cannot be read and has it gets another.
  const taken = (key: string): boolean => used.has(key) || key === rules.fixed?.key;
  const unique = (wanted: string): string => {
    let key = wanted;
    for (let n = 2; taken(key); n++) key = `${wanted}#${n}`;
    used.add(key);
    return key;
  };
  const tabs = entries.map((entry, index): NextTab => {
    const known = readKnown(entry, rules);
    // A second entry of one id is not merged away: it stays as it was saved.
    if (known && !used.has(known.key)) {
      used.add(known.key);
      // The one that is always there has its own number, whatever was saved.
      return { ...known, no: known.key === rules.fixed?.key ? rules.fixed.no : numberOf(entry, true) } as KnownTab;
    }
    const raw = asRecord(entry);
    const unknown: UnknownTabEntry = {
      status: 'unknown',
      key: unique(textOrNull(raw?.id) ?? `unreadable:${index}`),
      no: numberOf(entry, false),
      title: textOrNull(raw?.title),
      openerId: textOrNull(raw?.openerId),
      raw: entry,
    };
    return unknown;
  });
  return { tabs, renumbered };
}

/**
 * The entries with exactly one of the tab that is always there: the saved one, else a new one at the front. Every other
 * entry of its kind goes.
 */
function withFixed(tabs: NextTab[], fixed: NonNullable<TabRules['fixed']>): NextTab[] {
  const kept = tabs.find((tab) => tab.status === 'ok' && tab.key === fixed.key);
  const rest = tabs.filter((tab) => tab === kept || asRecord(tab.raw)?.kind !== fixed.kind);
  return kept ? rest : [{ ...fixed, status: 'ok', openerId: null, raw: null } as KnownTab, ...rest];
}

/** Whether the screen can draw the panes: no more than allowed, split only the ways allowed, none of them empty. */
function isDrawable(root: LayoutNode, rules: TabRules): boolean {
  if (root.type === 'pane') return true;
  const dirsAllowed = (node: LayoutNode): boolean => node.type === 'pane' || (rules.dirs.includes(node.dir) && dirsAllowed(node.a) && dirsAllowed(node.b));
  const panes = listPanes(root);
  return panes.length <= rules.maxPanes && panes.every((pane) => pane.tabIds.length > 0) && dirsAllowed(root);
}

/** The tree with `key` first in its first pane. */
function withFirst(node: LayoutNode, key: string): LayoutNode {
  if (node.type === 'split') return { ...node, a: withFirst(node.a, key) };
  return { ...node, tabIds: [key, ...node.tabIds], activeTabId: node.activeTabId ?? key };
}

/**
 * The saved panes, fitted to the tabs that are there (an older version opens and closes without them). One pane when
 * none were saved, or what was saved cannot be drawn.
 */
function readLayout(saved: unknown, keys: string[], rules: TabRules): TabsLayout {
  const record = asRecord(saved);
  let root = record && normalizeLayout(record.root);
  if (!record || !root || !isDrawable(root, rules)) {
    const pane = createPane(keys, keys[0] ?? null);
    return { root: pane, focusedPaneId: pane.id };
  }
  reseedPaneIdCounter(root);
  if (rules.fixed && !findPaneByTab(root, rules.fixed.key)) root = withFirst(root, rules.fixed.key);
  const focused = typeof record.focusedPaneId === 'string' ? findPane(root, record.focusedPaneId) : null;
  const focusedPaneId = (focused ?? listPanes(root)[0]).id;
  return { root: reconcile(root, keys, focusedPaneId), focusedPaneId };
}

interface Saved {
  state: TabsState;
  /** The saved value around the tabs, so that fields a newer version added are written back. */
  envelope: Record<string, unknown>;
  renumbered: boolean;
}

function build(envelope: Record<string, unknown>, entries: unknown[], rules: TabRules): Saved {
  const { tabs: read, renumbered } = readEntries(entries, rules);
  const tabs = rules.fixed ? withFixed(read, rules.fixed) : read;
  const layout = readLayout(envelope.layout, tabs.map((t) => t.key), rules);
  const state = arrange(tabs, layout.root, layout.focusedPaneId);
  // The selection an older version wrote wins over the panes it did not know of.
  return { state: typeof envelope.activeId === 'string' ? selectTab(state, envelope.activeId) : state, envelope, renumbered };
}

function read(saved: string, rules: TabRules): Saved | null {
  let value: unknown;
  try {
    value = JSON.parse(saved);
  } catch {
    return null;
  }
  const envelope = asRecord(value);
  if (!envelope || envelope.v !== 1 || !Array.isArray(envelope.tabs)) return null;
  return build(envelope, envelope.tabs, rules);
}

/** `canSave` is false when writing would destroy a saved value that could not be read or copied. */
export function loadTabs(storageKey: string, rules: TabRules = UPPER_RULES): Saved & { canSave: boolean } {
  const empty = build({}, [], rules);
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === null) return { ...empty, canSave: true };
    const found = read(saved, rules);
    if (found) return { ...found, canSave: true };
    localStorage.setItem(`${storageKey}.broken`, saved);
    return { ...empty, canSave: true };
  } catch (error) {
    console.error('The saved tabs could not be read or set aside', error);
    return { ...empty, canSave: false };
  }
}

/** The saved tabs of a set, without writing anything: for one that is not drawn. */
export function peekTabs(savedAs: string, rules: TabRules): TabsState | null {
  try {
    const saved = localStorage.getItem(savedAs);
    return saved === null ? null : read(saved, rules)?.state ?? null;
  } catch (error) {
    console.error('The saved tabs could not be read', error);
    return null;
  }
}

function written(tab: NextTab): unknown {
  if (tab.status === 'unknown') return tab.raw;
  return {
    ...tab.raw,
    id: tab.key,
    no: tab.no,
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
export function saveTabs(storageKey: string, { state, envelope }: Omit<Saved, 'renumbered'>): boolean {
  try {
    const value = { ...envelope, v: 1, tabs: state.tabs.map(written), activeId: activeKey(state), layout: state.layout };
    localStorage.setItem(storageKey, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
