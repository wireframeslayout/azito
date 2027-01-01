// @vitest-environment jsdom
import { useCallback, useEffect, useState } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTabHistory } from '../history/useTabHistory';
import { publishTabs, withdrawTabs } from '../tabs/openTabs';
import { activeKey, emptyState, openTab, selectTab, type NewTab } from '../tabs/tabsState';
import { TABS_KEY } from '../tabs/tabsStorage';
import type { TabsState } from '../tabs/tabTypes';
import { readLayers } from './mobileLayers';
import { useDetailLayer, type ShownDetail } from './useDetailLayer';

vi.mock('../../../../hooks/useIsMobile', () => ({ useIsMobile: () => true }));

const tab = (name: string): NewTab => ({ key: `file:local:/work/${name}`, kind: 'file', data: { serverName: 'local', path: `/work/${name}` }, title: name });
const LIST = tab('list').key;

let change: (update: (state: TabsState) => TabsState) => void;
let tabs: TabsState;
let show: (item: string | null) => void;
let shown: string | null;
let forget: () => void;
/** What the items are by now. */
let kindNow: string;
/** The items the list has. */
let listed: string[];

function Screen() {
  useTabHistory(false);
  const [state, setState] = useState(emptyState);
  const [item, setItem] = useState<string | null>(null);
  tabs = state;
  change = setState;
  show = setItem;
  shown = item;
  const select = useCallback((key: string) => setState((current) => selectTab(current, key)), []);
  useEffect(() => publishTabs(TABS_KEY, { state, select }), [state, select]);
  useEffect(() => () => withdrawTabs(TABS_KEY), []);
  const adopt = useCallback((next: ShownDetail | null) => {
    if (next !== null && (!listed.includes(next.item) || next.kind !== kindNow)) return false;
    setItem(next?.item ?? null);
    return true;
  }, []);
  forget = useDetailLayer({
    list: 'actions', isVisible: state.tabs.length > 0 && activeKey(state) === LIST, shown: item === null ? null : { item, kind: kindNow }, adopt,
  });
  return null;
}

const wait = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));
const run = async (action: () => void) => { await act(async () => action()); await wait(); await wait(); };
const back = () => run(() => window.history.back());
const open = (name: string) => run(() => change((state) => openTab(state, tab(name))));
const usr = () => (window.history.state as { usr: unknown }).usr;
const index = () => (window.history.state as { idx: number }).idx;
const kept = () => readLayers(usr()).detail?.item ?? null;
const on = () => activeKey(tabs)?.split('/').pop();

async function mount() {
  const router = createBrowserRouter([{ path: '*', element: <Screen /> }]);
  render(<RouterProvider router={router} />);
  await wait();
  await open('a');
}

beforeEach(() => {
  listed = ['action:1', 'action:2'];
  kindNow = 'confirm';
  window.history.replaceState(null, '', '/');
});
afterEach(cleanup);

describe('the item shown over a list, in the history of a narrow screen', () => {
  it('has an entry of its own over the list\'s, which another item takes over', async () => {
    await mount();
    await open('list');
    const atList = index();
    await run(() => show('action:1'));
    expect([index(), kept()]).toEqual([atList + 1, 'action:1']);
    await run(() => show('action:2'));
    expect([index(), kept()]).toEqual([atList + 1, 'action:2']);
    await back();
    expect([shown, on(), kept()]).toEqual([null, 'list', null]);
    await back();
    expect(on()).toBe('a');
  });

  // The order is by what has been written, not by how long it took: chosen before its tab is there, or with it.
  it.each([['at once', 0], ['late', 400]])('is written over the list\'s entry where the tab comes %s', async (_, delay) => {
    await mount();
    const before = index();
    await run(() => show('action:1'));
    expect(index()).toBe(before);
    await act(() => new Promise((resolve) => setTimeout(resolve, delay)));
    await open('list');
    expect([index(), kept()]).toEqual([before + 2, 'action:1']);
    await back();
    expect([shown, on()]).toEqual([null, 'list']);
    await back();
    expect(on()).toBe('a');
  });

  it('is written again where its tab is chosen anew with it still shown', async () => {
    await mount();
    await open('list');
    await run(() => show('action:1'));
    await run(() => change((state) => selectTab(state, tab('a').key)));
    expect(kept()).toBeNull();
    await run(() => change((state) => selectTab(state, LIST)));
    expect([shown, kept()]).toEqual(['action:1', 'action:1']);
    await back();
    expect([shown, on()]).toEqual([null, 'list']);
  });

  it('goes back to the list where "back" comes before the written entry is drawn', async () => {
    await mount();
    await open('list');
    const atList = index();
    // Pressed the moment the entry is written, as on a phone that is slow to draw.
    const push = window.history.pushState.bind(window.history);
    const written = vi.spyOn(window.history, 'pushState').mockImplementation((...args) => {
      push(...args);
      window.history.back();
    });
    await run(() => show('action:1'));
    written.mockRestore();
    expect([index(), shown, on()]).toEqual([atList, null, 'list']);
  });

  it.each([['does not have', () => { listed = []; }], ['has as another kind of thing', () => { kindNow = 'todo'; }]])(
    'goes back to the list where the entry names what the list %s', async (_, change_) => {
      await mount();
      await open('list');
      await run(() => show('action:1'));
      await back();
      change_();
      await run(() => window.history.forward());
      expect([shown, kept(), on()]).toEqual([null, null, 'list']);
    });

  it('lets go of an item closed without "back", with the history no longer', async () => {
    await mount();
    await open('list');
    await run(() => show('action:1'));
    const length = window.history.length;
    await run(() => { show(null); forget(); });
    expect([shown, kept(), window.history.length]).toEqual([null, null, length]);
    // The entry below looks the same now: one "back" passes over it.
    await back();
    expect(on()).toBe('a');
  });
});
