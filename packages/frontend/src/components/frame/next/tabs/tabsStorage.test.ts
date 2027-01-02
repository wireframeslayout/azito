// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listPanes } from '../../../../hooks/paneLayoutTree';
import { kindFor, TAB_KINDS } from './tabKinds';
import { activeKey, closeTab, emptyState, moveToSide, openTab, resizeSplit, selectTab } from './tabsState';
import { threadRules } from '../../../threads/threadRules';
import { loadTabs, saveTabs, TABS_KEY } from './tabsStorage';
import type { TabData, TabKindName } from './tabTypes';

const SAMPLES: { [K in TabKindName]: TabData[K] } = {
  chat: { projectId: 1, sessionId: 2 },
  thread: { threadId: 612, sessionId: 34 },
  file: { serverName: 'local', path: '/work/a.ts', projectId: 1, line: 3 },
  'storage-file': { projectId: 1, filename: 'f1', originalName: 'note.md' },
  diff: { serverName: 'local', path: '/work', baseBranch: 'main', projectId: 1 },
  git: { threadId: 612, projectId: 1, serverName: 'local', path: '/work' },
  actions: { threadId: 612 },
  'thread-actions': { threadId: 612, list: 'confirm' },
  conversations: { threadId: 612 },
  'thread-archive': {},
  activity: { threadId: 612 },
  'automation-fires': { threadId: 612 },
  workflow: { threadId: 612, runId: 4 },
  references: { threadId: 612 },
  'new-thread': { projectId: 1 },
  automation: { automationId: 3, projectId: 1, workflow: 'fix' },
  project: { projectId: 1, section: 'git', files: { source: 'folder', place: { projectId: 1, serverName: 'local', root: '/work' }, path: '/work/a.ts' }, git: { serverName: 'local', path: '/work' } },
  'new-chat': { threadId: 612 },
  browser: { serverName: 'local', groupId: 'g-1', pageId: 't2' },
  terminal: { serverName: 'local', pane: 2, windowId: 7, projectId: 1 },
  files: { id: 'a1', threadId: 612, source: 'folder', place: { projectId: 1, serverName: 'local', root: '/work' }, path: '/work/a.ts', listWidth: 300 },
};
/** Kinds whose data may be empty. */
const ALL_OPTIONAL: TabKindName[] = ['actions', 'thread-archive', 'new-thread', 'automation'];
const KINDS = Object.keys(TAB_KINDS) as TabKindName[];
/** What a project's tab cannot read is left out field by field, not the whole tab (its own tests). */
const READ_WHOLE = KINDS.filter((kind) => kind !== 'project');
const EMPTY = emptyState();
const idOf = (kind: TabKindName) => kindFor({ kind }).idOf(SAMPLES[kind]);
const stored = () => JSON.parse(localStorage.getItem(TABS_KEY)!);
const save = (tabs: unknown[], activeId: string | null = null) => localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs, activeId }));

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('the table of kinds', () => {
  it('takes a terminal by its number or by its ref, not both and not neither', () => {
    const { parse, idOf } = kindFor({ kind: 'terminal' });
    const ref = '{"kind":"tmux","workspace":"main","window":"w"}';
    expect(parse({ serverName: 'local', pane: 1, windowId: 7, ref })).toBeNull();
    expect(parse({ serverName: 'local', pane: 1 })).toBeNull();
    expect(parse({ serverName: 'local', pane: 1, ref: 'main:w' })).toBeNull();
    expect(idOf(parse({ serverName: 'local', pane: 1, ref }) as never)).toBe(`terminal:local::ref:${encodeURIComponent(ref)}.1`);
  });

  it.each(KINDS)('brings a %s tab back as it was saved, in order and with the selection', (kind) => {
    const state = openTab(openTab(EMPTY, { key: idOf(kind), kind, data: SAMPLES[kind], title: 'T' } as never), { key: 'chat:9', kind: 'chat', data: { projectId: 1, sessionId: 9 }, title: null });
    saveTabs(TABS_KEY, { state: selectTab(state, idOf(kind)), envelope: {} });
    // Read back where the kind may be.
    const rules = kindFor({ kind }).level === 'thread' ? threadRules(612) : undefined;
    const loaded = loadTabs(TABS_KEY, rules).state;
    expect(activeKey(loaded)).toBe(idOf(kind));
    // A thread's own tabs always have the conversations, in front of what was saved without them.
    const added = rules && kind !== 'conversations' ? [{ kind: 'conversations' }] : [];
    expect(loaded.tabs).toMatchObject([...added, { status: 'ok', kind, data: SAMPLES[kind], title: 'T' }, { key: 'chat:9', openerId: idOf(kind) }]);
  });

  it.each(READ_WHOLE)('reads no %s data with a missing field, a wrong type, or null', (kind) => {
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
    let { state } = loadTabs(TABS_KEY);
    expect(state.tabs.map((t) => t.status)).toEqual(['unknown', 'unknown', 'unknown']);
    state = openTab(state, { key: 'chat:2', kind: 'chat', data: SAMPLES.chat, title: null });
    state = closeTab(state, 'chat:2');
    saveTabs(TABS_KEY, { state, envelope: {} });
    expect(stored()).toMatchObject({ v: 1, activeId: 'board:1' });
    expect(stored().tabs).toEqual([newer, reshaped, odd]);
  });

  it('is only selected when the thing of its id is opened', () => {
    save([reshaped]);
    const state = openTab(loadTabs(TABS_KEY).state, { key: 'chat:5', kind: 'chat', data: { projectId: 1, sessionId: 5 }, title: null });
    saveTabs(TABS_KEY, { state, envelope: {} });
    expect(stored().tabs).toEqual([reshaped]);
  });

  it('includes a second entry of one id, which is not merged away', () => {
    const entry = { id: 'chat:2', kind: 'chat', title: null, openerId: null, data: SAMPLES.chat };
    save([entry, entry]);
    const { state } = loadTabs(TABS_KEY);
    expect(state.tabs.map((t) => [t.status, t.key])).toEqual([['ok', 'chat:2'], ['unknown', 'chat:2#2']]);
  });

  it('includes the fields a newer version added to a tab that can be read', () => {
    const entry = { id: 'file:local:/a', kind: 'file', title: 'a', openerId: null, pinned: true, data: { serverName: 'local', path: '/a', column: 7 } };
    save([entry], entry.id);
    const state = openTab(loadTabs(TABS_KEY).state, { key: entry.id, kind: 'file', data: { serverName: 'local', path: '/a', line: 4 }, title: 'a' });
    saveTabs(TABS_KEY, { state, envelope: {} });
    expect(stored().tabs).toEqual([{ ...entry, no: expect.any(Number), data: { ...entry.data, line: 4 } }]);
  });
});

describe('the tab of a browser', () => {
  it('is named by its page, or "Browser" when the page has no title', () => {
    const { title } = kindFor({ kind: 'browser' });
    const context = { t: ((key: string) => key) as never, chats: [], threads: [], projects: [], waiting: null };
    expect(title(SAMPLES.browser as never, 'Docs', context)).toBe('Docs');
    expect(title(SAMPLES.browser as never, '', context)).toBe('workspace:frame.next.browser.title');
  });

  it('is left as it was by a version that does not know the kind', () => {
    const key = idOf('browser');
    const state = openTab(EMPTY, { key, kind: 'browser', data: SAMPLES.browser, title: 'Docs' });
    saveTabs(TABS_KEY, { state, envelope: {} });
    const written = stored().tabs;
    const kinds = TAB_KINDS as Partial<typeof TAB_KINDS>;
    const browser = kinds.browser!;
    delete kinds.browser;
    try {
      const older = loadTabs(TABS_KEY);
      expect(older.state.tabs).toMatchObject([{ status: 'unknown', key }]);
      saveTabs(TABS_KEY, { state: openTab(older.state, { key: 'chat:2', kind: 'chat', data: SAMPLES.chat, title: null }), envelope: older.envelope });
      expect(stored().tabs[0]).toEqual(written[0]);
    } finally {
      kinds.browser = browser;
    }
  });
});

describe('the saved value around the tabs', () => {
  it('keeps the fields a newer version added', () => {
    localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs: [], activeId: null, pinned: ['chat:1'] }));
    const { state, envelope } = loadTabs(TABS_KEY);
    saveTabs(TABS_KEY, { state: openTab(state, { key: 'chat:2', kind: 'chat', data: SAMPLES.chat, title: null }), envelope });
    expect(stored()).toMatchObject({ v: 1, activeId: 'chat:2', pinned: ['chat:1'] });
  });
});

describe('a saved value that is broken', () => {
  it.each(['{oops', '[]', '{"v":2,"tabs":[]}'])('is set aside (%s), and the row starts empty', (value) => {
    localStorage.setItem(TABS_KEY, value);
    expect(loadTabs(TABS_KEY)).toMatchObject({ state: { tabs: [] }, envelope: {}, canSave: true });
    expect(localStorage.getItem(`${TABS_KEY}.broken`)).toBe(value);
  });

  it('is not to be written over when it cannot be set aside', () => {
    localStorage.setItem(TABS_KEY, '{oops');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    expect(loadTabs(TABS_KEY).canSave).toBe(false);
    expect(saveTabs(TABS_KEY, { state: EMPTY, envelope: {} })).toBe(false);
  });
});

describe('the saved panes', () => {
  const chat = (id: number) => ({ id: `chat:${id}`, kind: 'chat', title: null, openerId: null, data: { projectId: 1, sessionId: id } });
  const pane = (id: string, ...ids: number[]) => ({ type: 'pane', id, tabIds: ids.map((n) => `chat:${n}`), activeTabId: ids.length > 0 ? `chat:${ids[0]}` : null });
  const row = (a: unknown, b: unknown, ratio = 0.3, dir = 'row') => ({ type: 'split', dir, ratio, a, b });
  const write = (value: object) => localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, ...value }));
  const load = () => loadTabs(TABS_KEY).state;
  const panesOf = () => listPanes(load().layout.root).map((p) => [p.tabIds, p.activeTabId]);

  it('come back as they were saved: order, each selection, the divider and the pane last touched', () => {
    let state = openTab(openTab(openTab(EMPTY, { key: 'chat:1', kind: 'chat', data: { projectId: 1, sessionId: 1 }, title: null }),
      { key: 'chat:2', kind: 'chat', data: { projectId: 1, sessionId: 2 }, title: null }), { key: 'chat:3', kind: 'chat', data: { projectId: 1, sessionId: 3 }, title: null });
    state = resizeSplit(moveToSide(state, 'chat:1', 'right'), '', 0.3);
    state = selectTab(state, 'chat:2');
    saveTabs(TABS_KEY, { state, envelope: {} });
    const loaded = load();
    expect(loaded.layout).toEqual(state.layout);
    expect(loaded.tabs.map((t) => t.key)).toEqual(['chat:2', 'chat:3', 'chat:1']);
    expect(stored().tabs.map((t: { id: string }) => t.id)).toEqual(['chat:2', 'chat:3', 'chat:1']);
    expect(stored().activeId).toBe('chat:2');
  });

  it.each([
    ['not a tree', 'x'],
    ['stacked', row(pane('p1', 1), pane('p2', 2), 0.5, 'col')],
    ['three panes', row(pane('p1', 1), row(pane('p2', 2), pane('p3', 3)))],
    ['an empty pane', row(pane('p1', 1, 2, 3), pane('p2'))],
    ['a tab in two panes', row(pane('p1', 1), pane('p2', 1))],
    ['an unknown shape', { type: 'grid' }],
  ])('give one pane with every tab when they are %s', (_name, root) => {
    write({ tabs: [chat(1), chat(2), chat(3)], activeId: 'chat:2', layout: { root, focusedPaneId: 'p1' } });
    expect(panesOf()).toEqual([[['chat:1', 'chat:2', 'chat:3'], 'chat:2']]);
  });

  it('are fitted to tabs an older version opened and closed, following its selection', () => {
    const layout = { root: row(pane('p1', 1, 2), pane('p2', 3)), focusedPaneId: 'p1' };
    write({ tabs: [chat(1), chat(2), chat(4)], activeId: 'chat:2', layout });
    expect(panesOf()).toEqual([[['chat:1', 'chat:2', 'chat:4'], 'chat:2']]);
    write({ tabs: [chat(1), chat(3), chat(4)], activeId: 'chat:3', layout });
    const state = load();
    expect(panesOf()).toEqual([[['chat:1', 'chat:4'], 'chat:1'], [['chat:3'], 'chat:3']]);
    expect(state.layout.focusedPaneId).toBe('p2');
  });

  it('keep a tab this version cannot open on its side, without touching what it holds', () => {
    const newer = { id: 'board:1', kind: 'board', data: { boardId: 1 } };
    write({ tabs: [chat(1), newer], activeId: 'chat:1' });
    const state = moveToSide(load(), 'board:1', 'right');
    saveTabs(TABS_KEY, { state, envelope: {} });
    expect(stored().tabs[1]).toEqual(newer);
    expect(panesOf()).toEqual([[['chat:1'], 'chat:1'], [['board:1'], 'board:1']]);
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

describe('the tab of a project', () => {
  it('round-trips the selected repository in a project tab', () => {
    const project = kindFor({ kind: 'project' });
    expect(project.parse({ projectId: 1, section: 'repositories', repositories: { repositoryId: 19 } })).toEqual({
      projectId: 1, section: 'repositories', repositories: { repositoryId: 19 },
    });
  });
  const { parse, idOf, renameServer, title, listed } = kindFor({ kind: 'project' });
  const context = { t: ((key: string) => key) as never, chats: [], threads: [], projects: [{ id: 1, name: 'alpha' }], waiting: null };

  it('is one for each project and one for all of them', () => {
    expect(idOf({ projectId: 1 } as never)).toBe('project:1');
    expect(idOf({} as never)).toBe('project:all');
    expect(parse({})).toEqual({});
    expect(parse({ projectId: 'a' })).toBeNull();
  });

  it('leaves out only what cannot be read, so that the tab stays', () => {
    expect(parse({ projectId: 1, section: 'nowhere', files: { source: 'nowhere' }, git: { path: 3 } })).toEqual({ projectId: 1 });
    expect(parse(SAMPLES.project)).toEqual(SAMPLES.project);
  });

  it('keeps what its wiki, workflows and skills looked at, and leaves out only a part that cannot be read', () => {
    const looked = {
      projectId: 1, section: 'wiki',
      wiki: { view: 'proposals', scope: '1', page: { projectId: 1, pageId: 'ports' }, proposalId: 3 },
      workflows: { name: 'dev-standard' }, skills: { name: 'planning-default' },
    };
    expect(parse(looked)).toEqual(looked);
    expect(parse({ ...looked, wiki: { view: 'settings' }, workflows: { name: 3 } }))
      .toEqual({ projectId: 1, section: 'wiki', skills: looked.skills });
    expect(parse({ projectId: 1, wiki: { scope: 'x' } })).toEqual({ projectId: 1 });
    expect(parse({ projectId: 1, wiki: { page: { projectId: 1 } } })).toEqual({ projectId: 1 });
  });

  it('keeps no folder of another project, nor the file chosen in it', () => {
    const files = { source: 'folder', place: { projectId: 2, serverName: 'local', root: '/b' }, path: '/b/x', listWidth: 300 };
    expect(parse({ projectId: 1, files })).toEqual({ projectId: 1, files: { source: 'folder', listWidth: 300 } });
  });

  it('follows a renamed server in both places', () => {
    const renamed = renameServer(SAMPLES.project as never, (name: string) => `${name}-new`) as TabData['project'];
    expect(renamed.files!.place!.serverName).toBe('local-new');
    expect(renamed.git!.serverName).toBe('local-new');
  });

  it('is named by the project, then by what was saved once it is gone', () => {
    expect(title({ projectId: 1 } as never, 'old', context)).toBe('alpha');
    expect(listed!.name({ projectId: 1 } as never, context)).toBe('alpha');
    expect(title({ projectId: 9 } as never, 'old', context)).toBe('old');
    expect(listed!.name({ projectId: 9 } as never, context)).toBeNull();
  });
});

describe('the numbers of the tabs', () => {
  const file = (name: string, no?: number) => ({ id: `storage-file:1:${name}`, ...(no !== undefined && { no }), kind: 'storage-file', title: name, openerId: null, data: { projectId: 1, filename: name, originalName: name } });
  const numbers = () => loadTabs(TABS_KEY).state.tabs.map((t) => t.no);

  it('are kept over a reload', () => {
    save([file('a'), file('b')]);
    const first = loadTabs(TABS_KEY);
    expect(first.renumbered).toBe(true);
    saveTabs(TABS_KEY, first);
    const again = loadTabs(TABS_KEY);
    expect(again.renumbered).toBe(false);
    expect(again.state.tabs.map((t) => t.no)).toEqual(first.state.tabs.map((t) => t.no));
  });

  // An earlier version writes back what it read, `no` included, and saves the tabs it opens without one.
  it('stay unique, and no tab is lost, over tabs an earlier version saved in between', () => {
    const later = Date.now() + 10_000_000;
    save([file('new'), file('kept', later), file('twice', later)]);
    const found = numbers();
    expect(found).toHaveLength(3);
    expect(new Set(found).size).toBe(3);
    expect(found[1]).toBe(later);
    expect(Math.min(found[0], found[2])).toBeGreaterThan(later);
  });

  it('gives the tab that is always there the same number without saving it', () => {
    const rules = threadRules(612);
    expect(loadTabs('none', rules).state.tabs.map((t) => t.no)).toEqual([-612]);
    expect(loadTabs('none', rules).renumbered).toBe(false);
  });
});
