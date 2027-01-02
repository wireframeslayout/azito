import { act, render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { readLayers } from './mobileLayers';
import { useUnpromptedList } from './useLayerHistory';
import { useMobileLayers, type MobileLayerActions } from './useMobileLayers';

let layers: MobileLayerActions;

function Probe({ tabs }: { tabs: number | null }) {
  layers = useMobileLayers();
  useUnpromptedList(tabs);
  return null;
}

function mount(path = '/', tabs: number | null = 1) {
  const routes = (count: number | null) => [{ path: '*', element: <Probe tabs={count} /> }];
  const router = createMemoryRouter(routes(tabs), { initialEntries: [path] });
  const view = render(<RouterProvider router={router} />);
  const set = async (next: { tabs: number }) => {
    await act(async () => { router._internalSetRoutes(routes(next.tabs)); await router.revalidate(); });
    view.rerender(<RouterProvider router={router} />);
  };
  return { router, set, now: () => readLayers(router.state.location.state) };
}

const run = (action: () => void) => act(async () => { action(); });

describe('the history of the narrow screen', () => {
  it('goes back once however often a sheet is told to close', async () => {
    const { router, now } = mount();
    await run(() => layers.showList());
    await run(() => layers.openSheet('menu'));
    expect(now()).toMatchObject({ list: true, sheet: 'menu' });
    await run(() => { layers.closeSheet(); layers.closeSheet(); });
    expect(now()).toMatchObject({ list: true, sheet: null });
    await run(() => { void router.navigate(-1); });
    expect(now().list).toBe(false);
  });

  it('closes a sheet that was come back to with "forward"', async () => {
    const { router, now } = mount();
    await run(() => layers.openSheet('menu'));
    await run(() => layers.closeSheet());
    await run(() => { void router.navigate(1); });
    expect(now().sheet).toBe('menu');
    await run(() => layers.closeSheet());
    expect(now().sheet).toBeNull();
  });

  it('takes the list of tabs away with the last tab', async () => {
    const { set, now } = mount('/', 1);
    await run(() => layers.openSheet('tabs:'));
    await set({ tabs: 0 });
    expect(now()).toEqual({ list: true, unprompted: true, sheet: null, detail: null });
  });

  it('does what was chosen in a sheet only once the sheet has left the history', async () => {
    const { router, now } = mount();
    await run(() => layers.openSheet('menu'));
    const action = vi.fn(() => { void router.navigate('/servers'); });
    await run(() => layers.closeSheetThen(action));
    await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(router.state.location.pathname).toBe('/servers');
    await run(() => { void router.navigate(-1); });
    expect(router.state.location.pathname).toBe('/');
    expect(now().sheet).toBeNull();
  });

  it('writes the list in where nothing is open, and takes it out when a tab appears on that entry', async () => {
    const { set, now } = mount('/', null);
    await set({ tabs: 0 });
    expect(now()).toMatchObject({ list: true, unprompted: true });
    await set({ tabs: 1 });
    expect(now()).toMatchObject({ list: false, unprompted: false });
  });

  it('keeps the list for "back" from what was chosen in it', async () => {
    const { router, set, now } = mount('/', 0);
    await run(() => { void router.navigate('/', { state: {} }); });
    await set({ tabs: 1 });
    await run(() => { void router.navigate(-1); });
    expect(now().list).toBe(true);
  });

  it('writes no list while the address still asks for something', () => {
    const { now } = mount('/?thread=3', 0);
    expect(now().list).toBe(false);
  });

  it('goes back once however often "back" is pressed', async () => {
    const { router, now } = mount();
    window.history.replaceState({ idx: 1 }, '');
    await run(() => layers.showList());
    await run(() => { void router.navigate('/?a', { state: {} }); });
    await run(() => { layers.back(); layers.back(); });
    expect(now().list).toBe(true);
    await run(() => { void router.navigate(-1); });
    expect(now().list).toBe(false);
    window.history.replaceState(null, '');
  });

  it('goes to the list where the app has no entry behind this one', async () => {
    window.history.replaceState(null, '');
    const { now } = mount();
    await run(() => layers.back());
    expect(now().list).toBe(true);
  });
});
