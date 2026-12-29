// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { kindFor, TAB_KINDS } from './tabKinds';
import { closeTab, openTab } from './tabsState';
import { BROKEN_TABS_KEY, loadTabs, saveTabs, TABS_KEY } from './tabsStorage';
import type { TabData, TabKindName, TabsState } from './tabTypes';

const SAMPLES: { [K in TabKindName]: TabData[K] } = {
  chat: { projectId: 1, sessionId: 2 },
  thread: { threadId: 612, sessionId: 34 },
  file: { serverName: 'local', path: '/work/a.ts', projectId: 1, line: 3 },
  'storage-file': { projectId: 1, filename: 'f1', originalName: 'note.md' },
  diff: { serverName: 'local', path: '/work', baseBranch: 'main', projectId: 1 },
  actions: { threadId: 612 },
};
/** Kinds whose data may be empty. */
const ALL_OPTIONAL: TabKindName[] = ['actions'];
const KINDS = Object.keys(TAB_KINDS) as TabKindName[];
const EMPTY: TabsState = { tabs: [], activeId: null };
const idOf = (kind: TabKindName) => kindFor({ kind }).idOf(SAMPLES[kind]);
const stored = () => JSON.parse(localStorage.getItem(TABS_KEY)!);
const save = (tabs: unknown[], activeId: string | null = null) => localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs, activeId }));

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('the table of kinds', () => {
  it.each(KINDS)('brings a %s tab back as it was saved, in order and with the selection', (kind) => {
    const state = openTab(openTab(EMPTY, { key: idOf(kind), kind, data: SAMPLES[kind], title: 'T' } as never), { key: 'chat:9', kind: 'chat', data: { projectId: 1, sessionId: 9 }, title: null });
    saveTabs({ state: { ...state, activeId: idOf(kind) }, envelope: {} });
    const loaded = loadTabs().state;
    expect(loaded.activeId).toBe(idOf(kind));
    expect(loaded.tabs).toMatchObject([{ status: 'ok', kind, data: SAMPLES[kind], title: 'T' }, { key: 'chat:9', openerId: idOf(kind) }]);
  });

  it.each(KINDS)('reads no %s data with a missing field, a wrong type, or null', (kind) => {
    const { parse } = kindFor({ kind });
    const sample = SAMPLES[kind] as unknown as Record<string, unknown>;
    expect(parse(null)).toBeNull();
    expect(parse([])).toBeNull();
    if (!ALL_OPTIONAL.includes(kind)) expect(parse({})).toBeNull();
    for (const name of Object.keys(sample)) {
      expect(parse({ ...sample, [name]: {} }), name).toBeNull();
      expect(parse({ ...sample, [name]: null }), name).toBeNull();
    }
    expect(parse(sample)).toEqual(sample);
  });
});

describe('the tab of the list of actions', () => {
  it('is one for everything and one for each thread', () => {
    const { parse, idOf, closeConfirm } = kindFor({ kind: 'actions' });
    expect(parse({})).toEqual({});
    expect(idOf({} as never)).toBe('actions');
    expect(idOf({ threadId: 7 } as never)).toBe('actions:7');
    expect(closeConfirm({ dirty: false, name: 'Actions', t: ((key: string) => key) as never })).toBeNull();
  });
});

describe('what this version cannot read', () => {
  const newer = { id: 'board:1', kind: 'board', title: 'Board', openerId: null, data: { boardId: 1 }, extra: [1] };
  const reshaped = { id: 'chat:5', kind: 'chat', title: 'Five', openerId: null, data: { conversation: 'x' } };
  const odd = 'not an entry';

  it('is kept exactly, after other tabs were opened and closed', () => {
    save([newer, reshaped, odd], 'board:1');
    let { state } = loadTabs();
    expect(state.tabs.map((t) => t.status)).toEqual(['unknown', 'unknown', 'unknown']);
    state = openTab(state, { key: 'chat:2', kind: 'chat', data: SAMPLES.chat, title: null });
    state = closeTab(state, 'chat:2');
    saveTabs({ state, envelope: {} });
    expect(stored()).toEqual({ v: 1, tabs: [newer, reshaped, odd], activeId: 'board:1' });
  });

  it('is only selected when the thing of its id is opened', () => {
    save([reshaped]);
    const state = openTab(loadTabs().state, { key: 'chat:5', kind: 'chat', data: { projectId: 1, sessionId: 5 }, title: null });
    saveTabs({ state, envelope: {} });
    expect(stored().tabs).toEqual([reshaped]);
  });

  it('includes a second entry of one id, which is not merged away', () => {
    const entry = { id: 'chat:2', kind: 'chat', title: null, openerId: null, data: SAMPLES.chat };
    save([entry, entry]);
    const { state } = loadTabs();
    expect(state.tabs.map((t) => [t.status, t.key])).toEqual([['ok', 'chat:2'], ['unknown', 'chat:2#2']]);
  });

  it('includes the fields a newer version added to a tab that can be read', () => {
    const entry = { id: 'file:local:/a', kind: 'file', title: 'a', openerId: null, pinned: true, data: { serverName: 'local', path: '/a', column: 7 } };
    save([entry], entry.id);
    const state = openTab(loadTabs().state, { key: entry.id, kind: 'file', data: { serverName: 'local', path: '/a', line: 4 }, title: 'a' });
    saveTabs({ state, envelope: {} });
    expect(stored().tabs).toEqual([{ ...entry, data: { ...entry.data, line: 4 } }]);
  });
});

describe('the saved value around the tabs', () => {
  it('keeps the fields a newer version added', () => {
    localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs: [], activeId: null, pinned: ['chat:1'] }));
    const { state, envelope } = loadTabs();
    saveTabs({ state: openTab(state, { key: 'chat:2', kind: 'chat', data: SAMPLES.chat, title: null }), envelope });
    expect(stored()).toMatchObject({ v: 1, activeId: 'chat:2', pinned: ['chat:1'] });
  });
});

describe('a saved value that is broken', () => {
  it.each(['{oops', '[]', '{"v":2,"tabs":[]}'])('is set aside (%s), and the row starts empty', (value) => {
    localStorage.setItem(TABS_KEY, value);
    expect(loadTabs()).toEqual({ state: EMPTY, envelope: {}, canSave: true });
    expect(localStorage.getItem(BROKEN_TABS_KEY)).toBe(value);
  });

  it('is not to be written over when it cannot be set aside', () => {
    localStorage.setItem(TABS_KEY, '{oops');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    expect(loadTabs().canSave).toBe(false);
    expect(saveTabs({ state: EMPTY, envelope: {} })).toBe(false);
  });
});

describe('where the kinds are told apart', () => {
  it('is the table alone: no other file of the tabs names a kind', () => {
    const named = new RegExp(`(['"\`])(${KINDS.join('|')})\\1`);
    const others = readdirSync(__dirname).filter((name) => /\.tsx?$/.test(name) && !/\.test\.|^tabKinds|^tabTypes/.test(name));
    expect(others.length).toBeGreaterThan(5);
    expect(others.filter((name) => named.test(readFileSync(join(__dirname, name), 'utf8')))).toEqual([]);
  });
});
