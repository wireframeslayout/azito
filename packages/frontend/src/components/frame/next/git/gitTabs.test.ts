// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { applyStorageScope } from '../../../../lib/conversationStorage';
import { threadRules } from '../../../threads/threadRules';
import { threadTabsKey } from '../../../threads/threadTabsStorage';
import { diffTabId, gitTabId } from './gitTabIds';
import { TAB_KINDS } from '../tabs/tabKinds';
import { renameServers } from '../tabs/tabsRename';
import { emptyState, openTab, replaceTab } from '../tabs/tabsState';
import { loadTabs, saveTabs, TABS_KEY } from '../tabs/tabsStorage';
import type { TabData, TabsState } from '../tabs/tabTypes';

const OLD: TabData['diff'] = { serverName: 'local', path: '/work', baseBranch: 'main', projectId: 1 };
const git = (data: TabData['git']) => ({ key: gitTabId(data), kind: 'git' as const, data, title: null });
const reload = (state: TabsState) => {
  saveTabs(TABS_KEY, { state, envelope: {} });
  return loadTabs(TABS_KEY, threadRules(9)).state.tabs.filter((tab) => tab.key.startsWith('git:'));
};

beforeEach(() => localStorage.clear());

describe('a saved Git or diff tab', () => {
  it('reads a diff saved before as it is, under the same id', () => {
    expect(TAB_KINDS.diff.parse(OLD)).toEqual(OLD);
    expect(diffTabId(OLD)).toBe('diff:local:/work:main');
  });

  it('is another tab for a commit', () => {
    expect(diffTabId({ ...OLD, commit: 'abc1234' })).toBe('diff:local:/work:commit:abc1234');
    expect(diffTabId({ ...OLD, commit: 'abc1234' })).not.toBe(diffTabId(OLD));
  });

  it('may be without a folder inside a thread only', () => {
    expect(TAB_KINDS.diff.parse({ threadId: 9 })).toEqual({ threadId: 9 });
    expect(TAB_KINDS.diff.parse({})).toBeNull();
    expect(TAB_KINDS.diff.parse({ serverName: 'local' })).toBeNull();
  });

  it('is read after its place was changed, and the one of that place is selected', () => {
    const waiting = openTab(emptyState(), git({ threadId: 9 }));
    const placed = replaceTab(waiting, 'git:new:9', git({ threadId: 9, projectId: 1, serverName: 'local', path: '/work' }));
    expect(reload(placed)).toMatchObject([{ status: 'ok', key: 'git:local:/work' }]);

    const two = openTab(placed, git({ threadId: 9, projectId: 1, serverName: 'other', path: '/work' }));
    const chosen = replaceTab(two, 'git:other:/work', git({ threadId: 9, projectId: 1, serverName: 'local', path: '/work' }));
    expect(chosen.tabs.map((tab) => tab.key)).toEqual(['git:local:/work']);
  });

  it('follows the new name of a merged server in its id and in what it keeps', () => {
    const saved = openTab(emptyState(), git({ threadId: 9, projectId: 1, serverName: 'old', path: '/work' }));
    const renamed = renameServers(saved, new Map([['old', 'local']]));
    expect(renamed.tabs).toMatchObject([{ key: 'git:local:/work', data: { serverName: 'local' } }]);
    // One that has no folder yet names no server.
    const waiting = openTab(emptyState(), git({ threadId: 9 }));
    expect(renameServers(waiting, new Map([['old', 'local']]))).toBe(waiting);
  });

  it('leaves nothing of its folder, its id included, in a browser that turned read-only', () => {
    const data = { threadId: 9, projectId: 1, serverName: 'host-a', path: '/secret/work' };
    let state = openTab(emptyState(), { key: 'chat:3', kind: 'chat', data: { projectId: 1, sessionId: 3 }, title: null });
    state = openTab(state, git(data));
    state = openTab(state, { key: diffTabId(data), kind: 'diff', data: { ...data, request: { at: 1, file: 'secret/a.ts' } }, title: null });
    for (const key of [threadTabsKey(9), TABS_KEY]) {
      localStorage.clear();
      saveTabs(key, { state, envelope: {} });
      expect(localStorage.getItem(key)).toContain('/secret/work');
      sessionStorage.clear();
      applyStorageScope('read');
      const left = localStorage.getItem(key)!;
      expect(left).not.toMatch(/secret|host-a/);
      expect(loadTabs(key).state.tabs.map((tab) => tab.key)).toEqual(['chat:3']);
    }
  });
});
