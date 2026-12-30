import { useState } from 'react';
import { act, render, screen } from '@testing-library/react';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { useCloseOnBack } from '../../../../hooks/useCloseOnBack';
import BackCloses from './BackCloses';

const setters = new Map<string, (open: boolean) => void>();

function Sheet({ name, busy = false }: { name: string; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  setters.set(name, setOpen);
  useCloseOnBack(open, () => {
    if (busy) return false;
    setOpen(false);
  });
  return open ? <p>{name}</p> : null;
}

function Screen({ busy }: { busy?: boolean }) {
  return (
    <>
      <BackCloses />
      <Sheet name="first" busy={busy} />
      <Sheet name="second" />
    </>
  );
}

const wait = () => act(() => new Promise((resolve) => setTimeout(resolve, 250)));
const set = async (name: string, open: boolean) => { await act(async () => { setters.get(name)!(open); }); await wait(); };
const back = async () => { await act(async () => { window.history.back(); }); await wait(); };
const forward = async () => { await act(async () => { window.history.forward(); }); await wait(); };
const shown = (name: string) => screen.queryByText(name) !== null;
const index = () => (window.history.state as { idx: number }).idx;

async function mount(busy?: boolean) {
  const router = createBrowserRouter([{ path: '*', element: <Screen busy={busy} /> }]);
  render(<RouterProvider router={router} />);
  await wait();
  return router;
}

beforeEach(() => {
  setters.clear();
  window.history.replaceState(null, '', '/');
});

describe('"back" over sheets and dialogs', () => {
  it('closes the top one, then the one under it', async () => {
    await mount();
    await set('first', true);
    await set('second', true);
    await back();
    expect([shown('first'), shown('second')]).toEqual([true, false]);
    await back();
    expect(shown('first')).toBe(false);
  });

  it('has nothing to go through where one was closed by itself', async () => {
    await mount();
    const before = index();
    await set('first', true);
    expect(index()).toBe(before + 1);
    await set('first', false);
    expect(index()).toBe(before);
  });

  it('keeps one that opens as another closes', async () => {
    await mount();
    await set('first', true);
    await act(async () => { setters.get('first')!(false); setters.get('second')!(true); });
    await wait();
    expect(shown('second')).toBe(true);
    await back();
    expect(shown('second')).toBe(false);
  });

  it('stays on one that is busy, which "back" then still does not pass', async () => {
    await mount(true);
    const before = index();
    await set('first', true);
    await back();
    // Given again by an effect, which runs as `act` ends: seen on the next wait.
    await wait();
    expect(shown('first')).toBe(true);
    expect(index()).toBe(before + 1);
  });

  it('does not pass one that is busy when "back" is pressed twice in a moment', async () => {
    const router = await mount(true);
    // Something behind, which the second press would go to.
    await act(async () => { await router.navigate('/over'); });
    await set('first', true);
    const at = index();
    await act(async () => { window.history.back(); });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    await back();
    await wait();
    expect(shown('first')).toBe(true);
    expect([window.location.pathname, index()]).toEqual(['/over', at]);
  });

  it('brings nothing back with "forward"', async () => {
    await mount();
    await set('first', true);
    await back();
    await forward();
    expect(shown('first')).toBe(false);
  });
});
