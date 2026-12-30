// @vitest-environment jsdom
import { useCallback, useEffect, useState } from 'react';
import { act, render } from '@testing-library/react';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listPanes } from '../../../../hooks/paneLayoutTree';
import { useCloseOnBack } from '../../../../hooks/useCloseOnBack';
import BackCloses from '../mobile/BackCloses';
import { publishTabs, withdrawTabs } from '../tabs/openTabs';
import { activeKey, closeTab, emptyState, moveToSide, openTab, selectTab, type NewTab } from '../tabs/tabsState';
import { TABS_KEY } from '../tabs/tabsStorage';
import type { TabsState } from '../tabs/tabTypes';
import { useTabHistory } from './useTabHistory';

const narrow = vi.hoisted(() => ({ value: false }));
vi.mock('../../../../hooks/useIsMobile', () => ({ useIsMobile: () => narrow.value }));

const tab = (name: string): NewTab => ({ key: `file:local:/work/${name}`, kind: 'file', data: { serverName: 'local', path: `/work/${name}` }, title: name });

let change: (update: (state: TabsState) => TabsState) => void;
let now: TabsState;
let sheet: (open: boolean) => void;

function Set_() {
  const [state, setState] = useState(emptyState);
  now = state;
  change = setState;
  const select = useCallback((key: string) => setState((current) => selectTab(current, key)), []);
  useEffect(() => publishTabs(TABS_KEY, { state, select }), [state, select]);
  useEffect(() => () => withdrawTabs(TABS_KEY), []);
  return null;
}

function Sheet() {
  const [open, setOpen] = useState(false);
  sheet = setOpen;
  useCloseOnBack(open, () => setOpen(false));
  return null;
}

function Screen() {
  useTabHistory(false);
  return (
    <>
      <Set_ />
      <BackCloses />
      <Sheet />
    </>
  );
}

const wait = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));
const run = async (action: () => void) => { await act(async () => action()); await wait(); };
// An entry passed over is left by an effect, which runs as `act` ends: the second wait sees it.
const back = async () => { await run(() => window.history.back()); await wait(); };
const forward = () => run(() => window.history.forward());
const open = (name: string) => run(() => change((state) => openTab(state, tab(name))));
const close = (name: string) => run(() => change((state) => closeTab(state, tab(name).key)));
const select = (name: string) => run(() => change((state) => selectTab(state, tab(name).key)));
const shown = () => activeKey(now)?.split('/').pop();
const shownInPanes = () => listPanes(now.layout.root).map((pane) => pane.activeTabId!.split('/').pop());
const index = () => (window.history.state as { idx: number }).idx;
const recorded = () => (window.history.state as { usr: { tabViews: number[] } }).usr.tabViews;

async function mount() {
  const router = createBrowserRouter([{ path: '*', element: <Screen /> }]);
  render(<RouterProvider router={router} />);
  await wait();
  return router;
}

beforeEach(() => {
  narrow.value = false;
  window.history.replaceState(null, '', '/');
});

describe('"back" and "forward" over the tabs', () => {
  it('goes through them in the order they were looked at, holding numbers only', async () => {
    await mount();
    for (const name of ['a', 'b', 'c']) await open(name);
    await select('a');
    expect(JSON.stringify(window.history.state)).not.toContain('work');
    expect(recorded()).toEqual([now.tabs.find((t) => t.title === 'a')!.no]);
    await back();
    expect(shown()).toBe('c');
    await back();
    expect(shown()).toBe('b');
    await back();
    expect(shown()).toBe('a');
    await forward();
    expect(shown()).toBe('b');
  });

  it('adds nothing for the same tab chosen again, or a new title', async () => {
    await mount();
    await open('a');
    await open('b');
    const at = index();
    await select('b');
    await run(() => change((state) => ({ ...state, tabs: state.tabs.map((t) => ({ ...t, title: `${t.title}!` })) })));
    expect(index()).toBe(at);
  });

  it('passes over a closed tab, and an entry that would change nothing', async () => {
    await mount();
    for (const name of ['a', 'b', 'c', 'd']) await open(name);
    await close('c');
    const before = index();
    expect(shown()).toBe('d');
    await back();
    expect(shown()).toBe('b');
    expect(index()).toBeLessThan(before - 1);
  });

  it('goes back in each of two panes to what it showed', async () => {
    await mount();
    for (const name of ['a', 'b', 'c', 'd']) await open(name);
    await run(() => change((state) => moveToSide(state, tab('d').key, 'right')));
    await select('a');
    await select('c');
    await back();
    expect(shownInPanes()).toEqual(['a', 'd']);
  });

  it('keeps what a sheet opened when the sheet closes, and goes back from it', async () => {
    narrow.value = true;
    await mount();
    await open('a');
    await run(() => sheet(true));
    await run(() => { sheet(false); change((state) => openTab(state, tab('b'))); });
    expect(shown()).toBe('b');
    await back();
    expect(shown()).toBe('a');
  });

  it('closes a sheet with "back" without moving the tabs', async () => {
    narrow.value = true;
    await mount();
    await open('a');
    await open('b');
    await run(() => sheet(true));
    await back();
    expect(shown()).toBe('b');
    await back();
    expect(shown()).toBe('a');
  });

  it('does not add a second entry for a request to open what is shown', async () => {
    const router = await mount();
    await open('a');
    const at = index();
    await run(() => { void router.navigate('/', { state: { openThread: { threadId: 1 } } }); });
    await run(() => { void router.navigate('/', { replace: true, state: {} }); });
    expect(index()).toBe(at);
  });

  it('adds one entry to go to a page over the whole screen, and one to come back', async () => {
    const router = await mount();
    await open('a');
    await open('b');
    const at = index();
    await run(() => { void router.navigate('/projects'); });
    expect(index()).toBe(at + 1);
    await run(() => { void router.navigate('/', { state: { openThread: { threadId: 1 } } }); });
    await run(() => { void router.navigate('/', { replace: true, state: {} }); change((state) => selectTab(state, tab('a').key)); });
    expect(index()).toBe(at + 2);
    await back();
    expect(window.location.pathname).toBe('/projects');
    await back();
    expect([window.location.pathname, shown()]).toEqual(['/', 'b']);
  });
});
