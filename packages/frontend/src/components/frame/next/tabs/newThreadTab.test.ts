import { describe, expect, it } from 'vitest';
import { listPanes } from '../../../../hooks/paneLayoutTree';
import { activeKey, emptyState, moveToSide, openTab, replaceTab, selectTab } from './tabsState';
import type { TabsState } from './tabTypes';

const chat = (id: number) => ({ key: `chat:${id}`, kind: 'chat' as const, data: { projectId: 1, sessionId: id }, title: null });
const form = { key: 'new-thread', kind: 'new-thread' as const, data: {}, title: null };
const thread = { key: 'thread:7', kind: 'thread' as const, data: { threadId: 7 }, title: 'made' };
const rows = (state: TabsState) => listPanes(state.layout.root).map((pane) => [pane.tabIds, pane.activeTabId]);
const opened = () => openTab(openTab(openTab(emptyState(), chat(1)), form), chat(2));

describe('putting the thread where its form was', () => {
  it('replaces an issue target with an explicit targetless request', () => {
    const initial = openTab(emptyState(), { key: 'new-thread', kind: 'new-thread', data: { issueReference: { provider: 'github', ref: 'acme/repo#2', title: 'old' } }, title: null });
    const reopened = openTab(initial, { key: 'new-thread', kind: 'new-thread', data: { requestNonce: 2 }, title: null });
    const tab = reopened.tabs.find((candidate) => candidate.key === 'new-thread');
    expect(tab?.status === 'ok' && tab.kind === 'new-thread' ? tab.data : null).toEqual({ requestNonce: 2 });
  });
  it('keeps the place and the selection', () => {
    const state = replaceTab(selectTab(opened(), 'new-thread'), 'new-thread', thread);
    expect(rows(state)).toEqual([[['chat:1', 'thread:7', 'chat:2'], 'thread:7']]);
    expect(state.tabs.map((tab) => tab.key)).toEqual(['chat:1', 'thread:7', 'chat:2']);
    expect(state.tabs[2].openerId).toBe('thread:7');
  });

  it('takes no selection from another tab, in this pane or the other', () => {
    expect(activeKey(replaceTab(opened(), 'new-thread', thread))).toBe('chat:2');
    const split = selectTab(moveToSide(selectTab(opened(), 'new-thread'), 'new-thread', 'right'), 'chat:2');
    const state = replaceTab(split, 'new-thread', thread);
    expect(rows(state)).toEqual([[['chat:1', 'chat:2'], 'chat:2'], [['thread:7'], 'thread:7']]);
    expect(activeKey(state)).toBe('chat:2');
  });

  it('selects the tab of the thread that is there already, and drops the form', () => {
    const state = replaceTab(selectTab(openTab(opened(), thread), 'new-thread'), 'new-thread', thread);
    expect(state.tabs.map((tab) => tab.key)).toEqual(['chat:1', 'chat:2', 'thread:7']);
    expect(activeKey(state)).toBe('thread:7');
  });

  it('does nothing when the form is closed', () => {
    const state = openTab(emptyState(), chat(1));
    expect(replaceTab(state, 'new-thread', thread)).toBe(state);
  });

  it('is one tab, selected where it is when asked for again from the other pane', () => {
    const split = selectTab(moveToSide(opened(), 'new-thread', 'right'), 'chat:2');
    const state = openTab(split, form);
    expect(state.tabs.filter((tab) => tab.key === 'new-thread')).toHaveLength(1);
    expect(activeKey(state)).toBe('new-thread');
  });
});
