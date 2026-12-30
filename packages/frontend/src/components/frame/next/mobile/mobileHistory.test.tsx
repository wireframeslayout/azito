import { act, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { layerState, readLayers } from './mobileLayers';
import { useBackUnderDialogs, useUnpromptedList } from './useLayerHistory';
import { useMobileLayers, type MobileLayerActions } from './useMobileLayers';

let layers: MobileLayerActions;

function Probe({ tabs, dialog }: { tabs: number | null; dialog: 'none' | 'foreign' | 'layer' }) {
  layers = useMobileLayers();
  useBackUnderDialogs();
  useUnpromptedList(tabs);
  if (dialog === 'none') return null;
  return <div role="dialog" aria-modal="true">{dialog === 'layer' ? <span data-mobile-layer /> : <input aria-label="field" />}</div>;
}

function mount(path = '/', tabs: number | null = 1) {
  let props = { tabs, dialog: 'none' as 'none' | 'foreign' | 'layer' };
  const element = () => <Probe {...props} />;
  const routes = () => [{ path: '*', element: element() }];
  const router = createMemoryRouter(routes(), { initialEntries: [path] });
  const view = render(<RouterProvider router={router} />);
  const set = async (next: Partial<typeof props>) => {
    props = { ...props, ...next };
    await act(async () => { router._internalSetRoutes(routes()); await router.revalidate(); });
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
    expect(now()).toEqual({ list: true, unprompted: true, sheet: null });
  });

  it('does what was chosen in a sheet only once the sheet has left the history', async () => {
    const { router, now } = mount();
    await run(() => layers.openSheet('menu'));
    const action = vi.fn(() => { void router.navigate('/servers'); });
    await run(() => layers.closeSheetThen(action));
    expect(action).toHaveBeenCalledTimes(1);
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

  it('does not change what lies behind a dialog that is not a layer', async () => {
    const { router, set, now } = mount('/', 1);
    await run(() => layers.showList());
    await run(() => { void router.navigate('/', { state: {} }); });
    await set({ dialog: 'foreign' });
    await run(() => { void router.navigate(-1); });
    await vi.waitFor(() => expect(now().list).toBe(false));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('closes a dialog over the list by its own Escape, and keeps the list', async () => {
    const { router, set, now } = mount('/', 1);
    await run(() => layers.showList());
    await set({ dialog: 'foreign' });
    const escaped = vi.fn();
    document.addEventListener('keydown', escaped);
    screen.getByRole('textbox', { name: 'field' }).focus();
    await run(() => { void router.navigate(-1); });
    await vi.waitFor(() => expect(escaped).toHaveBeenCalledWith(expect.objectContaining({ key: 'Escape' })));
    expect(now().list).toBe(true);
    document.removeEventListener('keydown', escaped);
  });

  it('closes a sheet of its own with "back"', async () => {
    const { router, set, now } = mount('/', 1);
    await run(() => layers.openSheet('menu'));
    await set({ dialog: 'layer' });
    await run(() => { void router.navigate(-1); });
    expect(now()).toEqual(readLayers(layerState(null, { list: false, unprompted: false, sheet: null })));
  });
});
