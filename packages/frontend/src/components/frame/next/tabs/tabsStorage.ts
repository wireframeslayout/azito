import { asRecord, isKindName, kindFor, TAB_KINDS } from './tabKinds';
import type { KnownTab, NextTab, TabsState, UnknownTabEntry } from './tabTypes';

export const TABS_KEY = 'azito.frame.next.tabs';
export const BROKEN_TABS_KEY = `${TABS_KEY}.broken`;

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
  const active = tabs.find((t) => t.key === envelope.activeId) ?? tabs[0];
  return { state: { tabs, activeId: active?.key ?? null }, envelope };
}

/** `canSave` is false when writing would destroy a saved value that could not be read or copied. */
export function loadTabs(): Saved & { canSave: boolean } {
  const empty: Saved = { state: { tabs: [], activeId: null }, envelope: {} };
  try {
    const saved = localStorage.getItem(TABS_KEY);
    if (saved === null) return { ...empty, canSave: true };
    const found = read(saved);
    if (found) return { ...found, canSave: true };
    localStorage.setItem(BROKEN_TABS_KEY, saved);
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

/** False when the browser did not take it. */
export function saveTabs({ state, envelope }: Saved): boolean {
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify({ ...envelope, v: 1, tabs: state.tabs.map(written), activeId: state.activeId }));
    return true;
  } catch {
    return false;
  }
}
