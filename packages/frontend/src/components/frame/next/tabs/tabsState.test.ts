// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { listPanes } from '../../../../hooks/paneLayoutTree';
import { renameServers } from './tabsRename';
import {
  activeKey, closeTab, emptyState, focusPane, mergePanes, moveTab, moveToSide, openTab, resizeSplit, selectTab,
  offerTab, setTabData, setTabTitle, type NewTab,
} from './tabsState';
import type { TabsState } from './tabTypes';

const chat = (id: number): NewTab => ({ key: `chat:${id}`, kind: 'chat', data: { projectId: 1, sessionId: id }, title: null });
const file = (line?: number): NewTab => ({ key: 'file:local:/a', kind: 'file', data: { serverName: 'local', path: '/a', line }, title: 'a' });
const open = (...tabs: NewTab[]): TabsState => tabs.reduce(openTab, emptyState());
const keys = (state: TabsState) => state.tabs.map((t) => t.key);

describe('the tabs of the new screen', () => {
  it('adds a tab without replacing the others, and keeps one for the same thing opened twice', () => {
    const state = open(chat(1), chat(2), chat(1));
    expect(keys(state)).toEqual(['chat:1', 'chat:2']);
    expect(activeKey(state)).toBe('chat:1');
    expect(openTab(state, chat(1))).toBe(state);
  });

  it('takes over what a second request newly says, and drops nothing it leaves out', () => {
    const state = open(file(3), file(9), file(undefined));
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]).toMatchObject({ data: { line: 9 } });
  });

  it('writes what a tab keeps without selecting it, and nothing for a closed one', () => {
    const state = open(chat(1), chat(2));
    const written = setTabData(state, 'chat:1', { projectId: 1, sessionId: 7 });
    expect(activeKey(written)).toBe('chat:2');
    expect(written.tabs[0]).toMatchObject({ data: { sessionId: 7 } });
    expect(setTabData(state, 'chat:9', { projectId: 1, sessionId: 7 })).toBe(state);
    expect(setTabData(state, 'chat:1', { projectId: 1, sessionId: 1 })).toBe(state);
  });

  it('goes back to the tab the closed one was opened from, else to its neighbour', () => {
    const opened = selectTab(open(chat(1), chat(2), chat(3)), 'chat:1');
    const fromFirst = openTab(opened, chat(4));
    expect(activeKey(closeTab(fromFirst, 'chat:4'))).toBe('chat:1');
    expect(activeKey(closeTab(closeTab(fromFirst, 'chat:1'), 'chat:4'))).toBe('chat:3');
    expect(activeKey(closeTab(selectTab(opened, 'chat:2'), 'chat:2'))).toBe('chat:1');
    expect(activeKey(closeTab(open(chat(1)), 'chat:1'))).toBeNull();
  });

  it('keeps the selection when another tab is closed, and ignores a second close', () => {
    const state = closeTab(open(chat(1), chat(2)), 'chat:1');
    expect(activeKey(state)).toBe('chat:2');
    expect(closeTab(state, 'chat:1')).toBe(state);
  });

  it('reorders within the row, and stays put past its ends', () => {
    const state = open(chat(1), chat(2), chat(3));
    expect(keys(moveTab(state, 'chat:3', 0))).toEqual(['chat:3', 'chat:1', 'chat:2']);
    expect(moveTab(state, 'chat:3', 3)).toBe(state);
    expect(moveTab(state, 'chat:1', -1)).toBe(state);
  });

  it('names a tab, without a change for the same name', () => {
    const named = setTabTitle(open(chat(1)), 'chat:1', 'Hi');
    expect(named.tabs[0].title).toBe('Hi');
    expect(setTabTitle(named, 'chat:1', 'Hi')).toBe(named);
  });
});

const panes = (state: TabsState) => listPanes(state.layout.root).map((p) => p.tabIds);
const selected = (state: TabsState) => listPanes(state.layout.root).map((p) => p.activeTabId);
/** `chat:1 chat:2 | chat:3`, with the right pane last touched. */
const split = () => moveToSide(open(chat(1), chat(2), chat(3)), 'chat:3', 'right');

describe('the tabs in two panes', () => {
  it('splits by moving a tab to a side, which a single tab cannot do', () => {
    const alone = open(chat(1));
    expect(moveToSide(alone, 'chat:1', 'right')).toBe(alone);
    expect(panes(split())).toEqual([['chat:1', 'chat:2'], ['chat:3']]);
    expect(activeKey(split())).toBe('chat:3');
    expect(panes(moveToSide(open(chat(1), chat(2)), 'chat:2', 'left'))).toEqual([['chat:2'], ['chat:1']]);
  });

  it('moves between two panes, never making a third, and drops the pane left empty', () => {
    const state = split();
    expect(moveToSide(state, 'chat:3', 'right')).toBe(state);
    expect(panes(moveToSide(state, 'chat:1', 'right', 0))).toEqual([['chat:2'], ['chat:1', 'chat:3']]);
    expect(panes(moveToSide(state, 'chat:3', 'left'))).toEqual([['chat:1', 'chat:2', 'chat:3']]);
    expect(activeKey(moveToSide(state, 'chat:3', 'left'))).toBe('chat:3');
  });

  it('opens in the pane last touched, and selects an open tab where it is', () => {
    const state = openTab(split(), chat(4));
    expect(panes(state)).toEqual([['chat:1', 'chat:2'], ['chat:3', 'chat:4']]);
    const again = openTab(state, chat(1));
    expect(panes(again)).toEqual(panes(state));
    expect(selected(again)).toEqual(['chat:1', 'chat:4']);
    expect(activeKey(again)).toBe('chat:1');
  });

  it('closes within its pane, going to the other one only when the pane is gone', () => {
    const left = selectTab(split(), 'chat:2');
    expect(selected(closeTab(left, 'chat:2'))).toEqual(['chat:1', 'chat:3']);
    expect(activeKey(closeTab(left, 'chat:2'))).toBe('chat:1');
    const gone = closeTab(split(), 'chat:3');
    expect(panes(gone)).toEqual([['chat:1', 'chat:2']]);
    expect(activeKey(gone)).toBe('chat:2');
    // The tab of the pane not touched leaves the focus where it is.
    expect(activeKey(closeTab(split(), 'chat:2'))).toBe('chat:3');
  });

  it('merges left before right, keeping the selection', () => {
    const merged = mergePanes(selectTab(split(), 'chat:1'));
    expect(panes(merged)).toEqual([['chat:1', 'chat:2', 'chat:3']]);
    expect(activeKey(merged)).toBe('chat:1');
    expect(mergePanes(merged)).toBe(merged);
  });

  it('reorders within a pane, and changes nothing for a focus or a width it already has', () => {
    const state = split();
    expect(panes(moveTab(state, 'chat:2', 0))).toEqual([['chat:2', 'chat:1'], ['chat:3']]);
    expect(activeKey(moveTab(state, 'chat:2', 0))).toBe('chat:3');
    expect(focusPane(state, state.layout.focusedPaneId)).toBe(state);
    expect(focusPane(state, 'narrow')).toBe(state);
    const wide = resizeSplit(state, '', 0.3);
    expect(resizeSplit(wide, '', 0.3)).toBe(wide);
  });

  it('keeps the one of two tabs that already had the id, and drops the pane that empties', () => {
    const fileTab = (server: string): NewTab => ({ key: `file:${server}:/a`, kind: 'file', data: { serverName: server, path: '/a' }, title: 'a' });
    const state = moveToSide(open(fileTab('new'), fileTab('old')), 'file:old:/a', 'right');
    const renamed = renameServers(state, new Map([['old', 'new']]));
    expect(panes(renamed)).toEqual([['file:new:/a']]);
    expect(activeKey(renamed)).toBe('file:new:/a');
  });

  it('gives what a tab keeps the new name of its server, where the id does not name it', () => {
    const data = { id: 'a', threadId: 1, source: 'folder', place: { projectId: 1, serverName: 'old', root: '/w' }, path: '/w/a' } as const;
    const state = open({ key: 'files:a', kind: 'files', data, title: null });
    const renamed = renameServers(state, new Map([['old', 'new']]));
    expect(renamed.tabs[0]).toMatchObject({ key: 'files:a', data: { place: { serverName: 'new' }, path: '/w/a' } });
    expect(renameServers(renamed, new Map([['old', 'new']]))).toBe(renamed);
  });

  it('holds every tab in exactly one pane through any run of operations', () => {
    // A fixed seed: a failure comes back the same.
    let seed = 7;
    const random = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    const fileTab = (server: string, n: number): NewTab => ({ key: `file:${server}:/${n}`, kind: 'file', data: { serverName: server, path: `/${n}` }, title: null });
    let state = emptyState();
    for (let step = 0; step < 3000; step++) {
      const key = state.tabs[random(state.tabs.length || 1)]?.key ?? 'none';
      const side = random(2) === 0 ? 'left' : 'right';
      const operations = [
        () => openTab(state, fileTab(random(2) === 0 ? 'old' : 'new', random(8))),
        () => closeTab(state, key),
        () => moveToSide(state, key, side, random(2) === 0 ? undefined : random(4)),
        () => mergePanes(state),
        () => moveTab(state, key, random(5)),
        () => selectTab(state, key),
        () => (random(10) === 0 ? renameServers(state, new Map([['old', 'new']])) : state),
      ];
      state = operations[random(operations.length)]();
      const rows = listPanes(state.layout.root);
      expect(rows.length).toBeLessThanOrEqual(2);
      if (rows.length === 2) expect(rows.every((p) => p.tabIds.length > 0)).toBe(true);
      expect(rows.flatMap((p) => p.tabIds)).toEqual(state.tabs.map((t) => t.key));
      expect(new Set(state.tabs.map((t) => t.key)).size).toBe(state.tabs.length);
      expect(rows.every((p) => (p.tabIds.length === 0 ? p.activeTabId === null : p.tabIds.includes(p.activeTabId!)))).toBe(true);
      expect(rows.some((p) => p.id === state.layout.focusedPaneId)).toBe(true);
    }
  });
});

describe('a tab offered beside another', () => {
  const panes = (state: TabsState) => listPanes(state.layout.root).map((pane) => [pane.tabIds, pane.activeTabId]);

  it('goes to a new pane on the right, and the focus stays', () => {
    const before = open(chat(1));
    const state = offerTab(offerTab(before, chat(2), 'chat:1', 3), chat(3), 'chat:1', 3);
    expect(panes(state)).toEqual([[['chat:1'], 'chat:1'], [['chat:2', 'chat:3'], 'chat:2']]);
    expect(state.layout.focusedPaneId).toBe(before.layout.focusedPaneId);
  });

  it('leaves what the pane on the right shows, and a tab that is there stays where it is', () => {
    const before = selectTab(offerTab(open(chat(1)), chat(2), 'chat:1', 3), 'chat:1');
    const state = offerTab(before, chat(3), 'chat:1', 3);
    expect(panes(state)).toEqual([[['chat:1'], 'chat:1'], [['chat:2', 'chat:3'], 'chat:2']]);
    expect(offerTab(state, chat(2), 'chat:1', 3)).toBe(state);
  });

  it('goes behind the tabs of the pane where no further pane is allowed', () => {
    const state = offerTab(open(chat(1)), chat(2), 'chat:1', 1);
    expect(panes(state)).toEqual([[['chat:1', 'chat:2'], 'chat:1']]);
  });
});
