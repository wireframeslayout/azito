import { describe, expect, it } from 'vitest';
import { closeTab, moveTab, openTab, selectTab, setTabData, setTabTitle, type NewTab } from './tabsState';
import type { TabsState } from './tabTypes';

const chat = (id: number): NewTab => ({ key: `chat:${id}`, kind: 'chat', data: { projectId: 1, sessionId: id }, title: null });
const file = (line?: number): NewTab => ({ key: 'file:local:/a', kind: 'file', data: { serverName: 'local', path: '/a', line }, title: 'a' });
const open = (...tabs: NewTab[]): TabsState => tabs.reduce(openTab, { tabs: [], activeId: null } as TabsState);
const keys = (state: TabsState) => state.tabs.map((t) => t.key);

describe('the tabs of the new screen', () => {
  it('adds a tab without replacing the others, and keeps one for the same thing opened twice', () => {
    const state = open(chat(1), chat(2), chat(1));
    expect(keys(state)).toEqual(['chat:1', 'chat:2']);
    expect(state.activeId).toBe('chat:1');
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
    expect(written.activeId).toBe('chat:2');
    expect(written.tabs[0]).toMatchObject({ data: { sessionId: 7 } });
    expect(setTabData(state, 'chat:9', { projectId: 1, sessionId: 7 })).toBe(state);
    expect(setTabData(state, 'chat:1', { projectId: 1, sessionId: 1 })).toBe(state);
  });

  it('goes back to the tab the closed one was opened from, else to its neighbour', () => {
    const opened = selectTab(open(chat(1), chat(2), chat(3)), 'chat:1');
    const fromFirst = openTab(opened, chat(4));
    expect(closeTab(fromFirst, 'chat:4').activeId).toBe('chat:1');
    expect(closeTab(closeTab(fromFirst, 'chat:1'), 'chat:4').activeId).toBe('chat:3');
    expect(closeTab(selectTab(opened, 'chat:2'), 'chat:2').activeId).toBe('chat:1');
    expect(closeTab(open(chat(1)), 'chat:1').activeId).toBeNull();
  });

  it('keeps the selection when another tab is closed, and ignores a second close', () => {
    const state = closeTab(open(chat(1), chat(2)), 'chat:1');
    expect(state.activeId).toBe('chat:2');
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
