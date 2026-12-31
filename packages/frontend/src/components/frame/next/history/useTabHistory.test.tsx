// @vitest-environment jsdom
import { useCallback, useEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listPanes } from '../../../../hooks/paneLayoutTree';
import { useCloseOnBack } from '../../../../hooks/useCloseOnBack';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import BackCloses from '../mobile/BackCloses';
import { publishTabs, withdrawTabs } from '../tabs/openTabs';
import TabListSheet from '../tabs/TabListSheet';
import { activeKey, closeTab, emptyState, moveToSide, openTab, selectTab, type NewTab } from '../tabs/tabsState';
import { TABS_KEY } from '../tabs/tabsStorage';
import type { TabsState } from '../tabs/tabTypes';
import { useTabHistory } from './useTabHistory';

const narrow = vi.hoisted(() => ({ value: false }));
vi.mock('../../../../hooks/useIsMobile', () => ({ useIsMobile: () => narrow.value }));

const tab = (name: string): NewTab => ({ key: `file:local:/work/${name}`, kind: 'file', data: { serverName: 'local', path: `/work/${name}` }, title: name });

let change: (update: (state: TabsState) => TabsState) => void;
let now: TabsState;
/** What the next screen loads its tabs as. */
let loaded: TabsState | null = null;
let sheet: (open: boolean) => void;
/** A second one, opened from the first: a dialog chosen in a menu. */
let dialog: (open: boolean) => void;
let refreshScreen: () => void;

function Set_() {
  const [state, setState] = useState(() => loaded ?? emptyState());
  now = state;
  change = setState;
  const select = useCallback((key: string) => setState((current) => selectTab(current, key)), []);
  useEffect(() => publishTabs(TABS_KEY, { state, select }), [state, select]);
  useEffect(() => () => withdrawTabs(TABS_KEY), []);
  return null;
}

function Sheet({ take }: { take: (set: (open: boolean) => void) => void }) {
  const [open, setOpen] = useState(false);
  take(setOpen);
  useCloseOnBack(open, () => setOpen(false));
  return null;
}

const listOpener: { current: (() => void) | undefined } = { current: undefined };

/** The real list of tabs of a narrow screen, over the same set. */
function List() {
  const [state, setState] = useState<TabsState | null>(null);
  useEffect(() => { setState(now); });
  const items = (state?.tabs ?? []).map((t) => ({
    tab: t, key: t.key, title: t.title!, icon: { name: 'transcript' as const }, dirty: false, unsaved: [], closable: true, endLabel: null, hidesRow: false, Body: null,
  }));
  return (
    <HotkeyProvider>
      <TabListSheet
        scope="" items={items} activeId={state ? activeKey(state) : null} openerRef={listOpener} onClose={() => {}} canMove={() => false} onMove={() => {}}
        onSelect={(key) => change((current) => selectTab(current, key))}
      />
    </HotkeyProvider>
  );
}

function Screen() {
  const [, setVersion] = useState(0);
  refreshScreen = () => setVersion((version) => version + 1);
  useTabHistory(false);
  return (
    <>
      <Set_ />
      <BackCloses />
      <Sheet take={(set) => { sheet = set; }} />
      <Sheet take={(set) => { dialog = set; }} />
      {narrow.value && <List />}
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
  loaded = null;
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

  it('does not keep a mobile list on a tab selection added while wide', async () => {
    const router = await mount();
    await open('a');
    await open('b');
    narrow.value = true;
    await run(() => refreshScreen());
    await run(() => router.navigate('/', { replace: true, state: { mobileList: true, tabViews: [now.tabs.find((candidate) => candidate.title === 'b')!.no] } }));
    narrow.value = false;
    await run(() => refreshScreen());
    await select('a');
    expect((window.history.state as { usr?: { mobileList?: boolean } }).usr?.mobileList).toBeUndefined();
    await select('b');
    narrow.value = true;
    await run(() => refreshScreen());
    await back();
    expect(shown()).toBe('a');
  });

  it('returns to the mobile list after a wide tab selection (390 -> 1000 -> two tabs -> 390 -> back)', async () => {
    narrow.value = true;
    const router = await mount();
    await open('a');
    await open('b');
    narrow.value = true;
    await run(() => refreshScreen());
    await run(() => router.navigate('/', { replace: true, state: { mobileList: true, tabViews: [now.tabs.find((candidate) => candidate.title === 'b')!.no] } }));

    narrow.value = false;
    await run(() => refreshScreen());
    await select('a');
    expect((window.history.state as { usr?: { mobileList?: boolean } }).usr?.mobileList).toBeUndefined();

    narrow.value = true;
    await run(() => refreshScreen());
    await back();
    expect((window.history.state as { usr?: { mobileList?: boolean } }).usr?.mobileList).toBe(true);
  });

  it('pushes a newly selected tab when resize and selection land in one render', async () => {
    narrow.value = true;
    const router = await mount();
    await open('a');
    await open('b');
    await run(() => router.navigate('/', { replace: true, state: { mobileList: true, tabViews: [now.tabs.find((candidate) => candidate.title === 'b')!.no] } }));
    const before = index();

    await run(() => {
      narrow.value = false;
      change((state) => selectTab(state, tab('a').key));
      refreshScreen();
    });

    expect(index()).toBe(before + 1);
    expect((window.history.state as { usr?: { mobileList?: boolean } }).usr?.mobileList).toBeUndefined();
  });

  it('does not replace unchanged recorded tabs before an immediate selection', async () => {
    narrow.value = true;
    const router = await mount();
    await open('a');
    await open('b');
    const b = now.tabs.find((candidate) => candidate.title === 'b')!.no;
    const a = now.tabs.find((candidate) => candidate.title === 'a')!.no;
    await run(() => router.navigate('/', { replace: true, state: { mobileList: true, tabViews: [b] } }));
    const before = index();

    const previousKey = (window.history.state as { key: string }).key;
    act(() => { narrow.value = false; refreshScreen(); });
    expect((window.history.state as { key: string }).key).toBe(previousKey);
    act(() => { change((state) => selectTab(state, tab('a').key)); refreshScreen(); });
    await wait();

    expect(index()).toBe(before + 1);
    expect(recorded()).toEqual([a]);
  });

  it.each([false, true])('keeps the mobile list through a wide replacement and back on mobile (split panes: %s)', async (split) => {
    const router = await mount();
    for (const name of ['a', 'b', 'c']) await open(name);
    if (split) await run(() => change((state) => moveToSide(state, tab('c').key, 'right')));
    narrow.value = true;
    await run(() => refreshScreen());
    await run(() => router.navigate('/', { replace: true, state: { mobileList: true, tabViews: [now.tabs.find((candidate) => candidate.title === 'c')!.no] } }));

    // Rotation to landscape widens the workspace; closing a tab replaces the current entry.
    narrow.value = false;
    await run(() => refreshScreen());
    await close('c');
    expect((window.history.state as { usr?: { mobileList?: boolean } }).usr?.mobileList).toBe(true);

    // Returning to portrait still restores the list over the tabs that remain.
    narrow.value = true;
    await run(() => refreshScreen());
    expect((window.history.state as { usr?: { mobileList?: boolean } }).usr?.mobileList).toBe(true);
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

describe('what a reload and a sheet of the history leave', () => {
  it('selects what the entry says when the screen is loaded anew', async () => {
    await mount();
    await open('a');
    await open('b');
    const entry = window.history.state;
    const saved = now;
    cleanup();
    // Another tab of the browser has left "a" selected in what is saved; this entry showed "b".
    loaded = selectTab(saved, tab('a').key);
    window.history.replaceState(entry, '');
    await mount();
    expect(shown()).toBe('b');
  });

  it('goes back one entry from a tab whose own entry the history left before it could be written', async () => {
    const router = await mount();
    await open('z');
    await open('a');
    await run(() => { void router.navigate('/', { state: { openThread: { threadId: 1 } } }); });
    // The request is taken and the tab opened, while the history is already elsewhere: "back" was pressed in between.
    await run(() => {
      void router.navigate('/', { replace: true, state: {} });
      change((state) => openTab(state, tab('b')));
      window.history.replaceState({ ...window.history.state, key: 'gone-on' }, '');
    });
    await back();
    expect(shown()).toBe('a');
    // And "forward" comes back to it, though nothing could be written there.
    await forward();
    await wait();
    expect(shown()).toBe('b');
  });

  it('passes over what a closed tab opened from a sheet leaves, with one "back"', async () => {
    narrow.value = true;
    await mount();
    await open('a');
    await open('b');
    await run(() => sheet(true));
    await run(() => { sheet(false); change((state) => openTab(state, tab('c'))); });
    await close('c');
    expect(shown()).toBe('b');
    await back();
    await wait();
    expect(shown()).toBe('a');
  });

  it('moves nothing when a dialog closes by itself', async () => {
    narrow.value = true;
    await mount();
    await open('a');
    await open('b');
    const at = index();
    await run(() => sheet(true));
    await run(() => sheet(false));
    await wait();
    expect([shown(), index()]).toEqual(['b', at]);
  });

  it.each([
    ['"back"', () => back()],
    ['its own button', () => run(() => dialog(false))],
  ])('stays where it is when a dialog chosen in a menu is closed with %s', async (_, shut) => {
    narrow.value = true;
    await mount();
    await open('a');
    await open('b');
    await run(() => sheet(true));
    await run(() => { sheet(false); dialog(true); });
    await shut();
    await wait();
    await wait();
    expect(shown()).toBe('b');
    await back();
    expect(shown()).toBe('a');
  });

  it('adds an entry for a tab chosen while a thread of the entry is never drawn', async () => {
    await mount();
    await open('a');
    await run(() => change((state) => openTab(state, { key: 'thread:1', kind: 'thread', data: { threadId: 1 }, title: 'thread' })));
    const entry = window.history.state;
    const saved = now;
    cleanup();
    // As a device that only reads: the entry names a tab inside the thread, and its set is not drawn.
    loaded = saved;
    window.history.replaceState({ ...entry, usr: { tabViews: [...entry.usr.tabViews, -1] } }, '');
    await mount();
    const at = index();
    await select('a');
    expect(index()).toBe(at + 1);
    await back();
    expect(activeKey(now)).toBe('thread:1');
  });

  it('goes back from a tab chosen in the list of tabs to the one before, with the list closed', async () => {
    narrow.value = true;
    await mount();
    await open('a');
    await open('b');
    const at = index();
    await run(() => listOpener.current!());
    await run(() => fireEvent.click(screen.getByRole('button', { name: /^a/ })));
    await wait();
    expect(shown()).toBe('a');
    expect(window.history.state.usr.mobileSheet).toBeUndefined();
    expect(index()).toBe(at + 1);
    await back();
    expect(shown()).toBe('b');
    // The list is not there again: a sheet stays drawn while it slides out.
    expect(window.history.state.usr.mobileSheet).toBeUndefined();
  });

  it('goes back and forward to the end through what was opened from a sheet', async () => {
    narrow.value = true;
    await mount();
    await open('a');
    for (const name of ['b', 'c']) {
      await run(() => sheet(true));
      await run(() => { sheet(false); change((state) => openTab(state, tab(name))); });
    }
    for (const name of ['b', 'a']) {
      await back();
      expect(shown()).toBe(name);
    }
    for (const name of ['b', 'c']) {
      await forward();
      await wait();
      expect(shown()).toBe(name);
    }
  });
});
