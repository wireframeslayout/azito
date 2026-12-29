// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import i18n from 'i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import { listPanes, type LayoutNode } from '../../hooks/paneLayoutTree';
import { useThreadTabsRetention } from '../frame/next/useThreadTabsRetention';
import { listNames } from '../frame/unsavedWork';
import { fits, paneView } from '../frame/next/tabs/paneView';
import { activeKey, mergePanes, moveToSide, neighborPane, openTab, openTabBeside, splitWith } from '../frame/next/tabs/tabsState';
import { loadTabs, saveTabs } from '../frame/next/tabs/tabsStorage';
import { UPPER_RULES } from '../frame/next/tabs/tabRules';
import type { TabsState } from '../frame/next/tabs/tabTypes';
import { threadRules } from './threadRules';
import { keepThreadTabs, KEPT_THREADS, THREAD_TABS_INDEX_KEY, threadTabsKey } from './threadTabsStorage';

const RULES = threadRules(612);
const CHAT = 'conversations:612';
const tab = (n: number) => ({ key: `chat:${n}`, kind: 'chat' as const, data: { projectId: 1, sessionId: n }, title: null });
const fresh = (): TabsState => loadTabs(threadTabsKey(612), RULES).state;
const panes = (state: TabsState) => listPanes(state.layout.root).map((pane) => pane.tabIds);
const save = (tabs: unknown[], layout?: unknown) => localStorage.setItem(threadTabsKey(612), JSON.stringify({ v: 1, tabs, layout, activeId: null }));
const entry = (n: number) => ({ id: `chat:${n}`, kind: 'chat', title: null, openerId: null, data: { projectId: 1, sessionId: n } });
const conversations = (threadId: number) => ({ id: `conversations:${threadId}`, kind: 'conversations', title: null, openerId: null, data: { threadId } });

beforeEach(() => localStorage.clear());

describe('the panes of a thread', () => {
  const three = () => openTabBeside(openTabBeside(fresh(), tab(1), 'right', 3), tab(2), 'bottom', 3);

  it('splits right and down, up to three, and takes a fourth into a pane that is there', () => {
    expect(panes(three())).toEqual([[CHAT], ['chat:1'], ['chat:2']]);
    // From the pane below, there is nothing to the right or below.
    const more = openTabBeside(three(), tab(3), 'right', 3);
    expect(panes(more)).toEqual([[CHAT], ['chat:1'], ['chat:2', 'chat:3']]);
    expect(splitWith(more, 'chat:3', listPanes(more.layout.root)[0].id, 'bottom', 3)).toBeNull();
  });

  it('adds to the pane that is beside, and only selects what is open already', () => {
    const two = openTabBeside(fresh(), tab(1), 'right', 3);
    const [left] = listPanes(two.layout.root);
    const back = { ...two, layout: { ...two.layout, focusedPaneId: left.id } };
    expect(panes(openTabBeside(back, tab(2), 'right', 3))).toEqual([[CHAT], ['chat:1', 'chat:2']]);
    const again = openTabBeside(back, tab(1), 'bottom', 3);
    expect(panes(again)).toEqual([[CHAT], ['chat:1']]);
    expect(activeKey(again)).toBe('chat:1');
  });

  it('finds the neighbour on each side, moves there, and merges all into one', () => {
    const state = three();
    const [left, top, bottom] = listPanes(state.layout.root);
    expect(neighborPane(state.layout.root, left.id, 'right')?.id).toBe(top.id);
    expect(neighborPane(state.layout.root, bottom.id, 'top')?.id).toBe(top.id);
    expect(neighborPane(state.layout.root, bottom.id, 'left')?.id).toBe(left.id);
    expect(neighborPane(state.layout.root, left.id, 'bottom')).toBeNull();
    expect(panes(moveToSide(state, 'chat:2', 'top', undefined, 3))).toEqual([[CHAT], ['chat:1', 'chat:2']]);
    expect(panes(mergePanes(state))).toEqual([[CHAT, 'chat:1', 'chat:2']]);
  });

  it('splits no more at the limit, also for a tab whose own pane would go', () => {
    const [left] = listPanes(three().layout.root);
    expect(splitWith(three(), 'chat:2', left.id, 'right', 3)).toBeNull();
    // The screen's two panes: the only tab of one is not dropped on an edge of the other.
    const two = openTabBeside(openTab(loadTabs('other').state, tab(1)), tab(2), 'right', 2);
    const [first] = listPanes(two.layout.root);
    expect(splitWith(two, 'chat:2', first.id, 'left', 2)).toBeNull();
  });

  it('fits only where every pane keeps 300px by 160px, and draws one row otherwise', () => {
    const state = three();
    const { root } = state.layout;
    expect(fits(root, { width: 604, height: 324 })).toBe(true);
    expect(fits(root, { width: 603, height: 324 })).toBe(false);
    expect(fits(root, { width: 604, height: 323 })).toBe(false);
    const keys = state.tabs.map((t) => t.key);
    expect(paneView(state.layout, keys, keys[0], { width: 1000, height: 300 }).root.type).toBe('pane');
    const low = JSON.parse(JSON.stringify(state.layout));
    low.root.b.ratio = 0.85;
    const drawn = paneView(low, keys, keys[0], { width: 1000, height: 400 }).root;
    expect(drawn.type === 'split' && drawn.b.type === 'split' && drawn.b.ratio * 400 - 2).toBeLessThanOrEqual(400 - 4 - 160);
  });
});

describe('the saved tabs of a thread', () => {
  it('begin with the conversations alone, one set for each thread', () => {
    saveTabs(threadTabsKey(612), { state: openTab(fresh(), tab(1)), envelope: {} });
    expect(fresh().tabs.map((t) => t.key)).toEqual([CHAT, 'chat:1']);
    expect(loadTabs(threadTabsKey(7), threadRules(7)).state.tabs.map((t) => t.key)).toEqual(['conversations:7']);
  });

  it('bring back the split both ways', () => {
    const state = openTabBeside(openTabBeside(fresh(), tab(1), 'right', 3), tab(2), 'bottom', 3);
    saveTabs(threadTabsKey(612), { state, envelope: {} });
    expect(fresh().layout.root).toEqual(state.layout.root);
  });

  it('have the conversations exactly once: put first when missing, the others of the kind dropped', () => {
    save([entry(1)], { root: { type: 'pane', id: 'p1', tabIds: ['chat:1'], activeTabId: 'chat:1' }, focusedPaneId: 'p1' });
    expect(fresh().tabs.map((t) => t.key)).toEqual([CHAT, 'chat:1']);
    save([entry(1), conversations(612), conversations(612), conversations(7)]);
    expect(fresh().tabs.map((t) => t.key)).toEqual(['chat:1', CHAT]);
  });

  it('keep what only the screen may show as a tab that cannot be opened', () => {
    save([conversations(612), { id: 'thread:7', kind: 'thread', title: 'Other', openerId: null, data: { threadId: 7 } }]);
    expect(fresh().tabs.map((t) => t.status)).toEqual(['ok', 'unknown']);
    expect(loadTabs('other', UPPER_RULES).state.tabs).toEqual([]);
  });

  it('start over from a broken value, keeping a copy of it', () => {
    localStorage.setItem(threadTabsKey(612), '{broken');
    expect(fresh().tabs.map((t) => t.key)).toEqual([CHAT]);
    expect(localStorage.getItem(`${threadTabsKey(612)}.broken`)).toBe('{broken');
  });

  it('are kept for the threads opened last, and for those with a tab on the screen', () => {
    for (let id = 1; id <= KEPT_THREADS; id++) {
      localStorage.setItem(threadTabsKey(id), 'saved');
      keepThreadTabs([id], new Set());
    }
    localStorage.setItem(`${threadTabsKey(2)}.broken`, 'broken');
    keepThreadTabs([51], new Set([1]));
    expect(localStorage.getItem(threadTabsKey(1))).toBe('saved');
    expect(localStorage.getItem(threadTabsKey(2))).toBe('saved');
    keepThreadTabs([52], new Set([1]));
    expect(localStorage.getItem(threadTabsKey(1))).toBe('saved');
    expect(localStorage.getItem(threadTabsKey(2))).toBeNull();
    expect(localStorage.getItem(`${threadTabsKey(2)}.broken`)).toBeNull();
    expect(localStorage.getItem(threadTabsKey(3))).toBe('saved');
  });

  it('are noted for the threads the screen shows, the one shown last first', () => {
    const items = [1, 2].map((threadId) => ({ key: `thread:${threadId}`, tab: { status: 'ok', kind: 'thread', data: { threadId } } }));
    const showing = (key: string) => ({ items, layout: { root: { type: 'pane', id: 'p', tabIds: ['thread:1', 'thread:2'], activeTabId: key }, focusedPaneId: 'p' } });
    const { rerender } = renderHook((tabs) => useThreadTabsRetention(tabs as never), { initialProps: showing('thread:1') });
    rerender(showing('thread:2'));
    expect(localStorage.getItem(THREAD_TABS_INDEX_KEY)).toBe('[2,1]');
  });

  it('say nothing when the browser does not take the list', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    expect(() => keepThreadTabs([1], new Set())).not.toThrow();
    vi.restoreAllMocks();
  });
});

describe('the names a question about losing tabs says', () => {
  it('are three at most, and how many more', async () => {
    await i18n.changeLanguage('en');
    expect(listNames(['a', 'b', 'c'], i18n.t)).toBe('a, b, c');
    expect(listNames(['a', 'b', 'c', 'd', 'e'], i18n.t)).toBe('a, b, c and 2 more');
  });
});

/** The sizes `SplitLayout` gives the panes: a side gets its share less half the splitter. */
function sizes(node: LayoutNode, width: number, height: number): { width: number; height: number }[] {
  if (node.type === 'pane') return [{ width, height }];
  const isRow = node.dir === 'row';
  const length = isRow ? width : height;
  const first = length * node.ratio - 2;
  const side = (child: LayoutNode, part: number) => sizes(child, isRow ? part : width, isRow ? height : part);
  return [...side(node.a, first), ...side(node.b, length - 4 - first)];
}

describe('the least size of a pane', () => {
  const split = (first: 'right' | 'bottom', second: 'right' | 'bottom') => openTabBeside(openTabBeside(fresh(), tab(1), first, 3), tab(2), second, 3);
  const withRatios = (node: LayoutNode, ratio: number): LayoutNode => (node.type === 'pane' ? node : { ...node, ratio, a: withRatios(node.a, ratio), b: withRatios(node.b, ratio) });

  it.each([['right', 'right'], ['bottom', 'bottom'], ['right', 'bottom'], ['bottom', 'right']] as const)('is kept at every width and height (%s, %s)', (first, second) => {
    const state = split(first, second);
    const keys = state.tabs.map((t) => t.key);
    for (const ratio of [0.15, 0.5, 0.85]) {
      const layout = { ...state.layout, root: withRatios(state.layout.root, ratio) };
      for (let step = 0; step <= 600; step += 5) {
        const width = 604 + step;
        const height = 324 + step;
        for (const pane of sizes(paneView(layout, keys, keys[0], { width, height }).root, width, height)) {
          expect(pane.width, `${width}x${height} ${ratio}`).toBeGreaterThanOrEqual(299.999);
          expect(pane.height, `${width}x${height} ${ratio}`).toBeGreaterThanOrEqual(159.999);
        }
      }
    }
  });
});

describe('a saved tab of a kind this version does not know', () => {
  it('does not take the place of the conversations by having their id', () => {
    const newer = { id: CHAT, kind: 'newer', title: 'New', openerId: null, data: {} };
    save([newer]);
    const loaded = loadTabs(threadTabsKey(612), RULES);
    expect(loaded.state.tabs.map((t) => [t.key === CHAT, t.status])).toEqual([[true, 'ok'], [false, 'unknown']]);
    saveTabs(threadTabsKey(612), loaded);
    expect(JSON.parse(localStorage.getItem(threadTabsKey(612))!).tabs[1]).toEqual(newer);
    expect(fresh().tabs.map((t) => t.status)).toEqual(['ok', 'unknown']);
  });
});
