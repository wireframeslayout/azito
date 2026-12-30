import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../../../i18n';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import TabListSheet from './TabListSheet';
import type { TabItem } from './useNextTabs';

const item = (key: string): TabItem => ({
  tab: {} as TabItem['tab'], key, title: `tab ${key}`, icon: { name: 'transcript' }, dirty: false, unsaved: [], closable: true, endLabel: null, hidesRow: false, Body: null,
});
const onSelect = vi.fn();
const onClose = vi.fn();
const onMove = vi.fn();
const openerRef: { current: (() => void) | undefined } = { current: undefined };

let addFirst: (key: string) => void;
let drop: (key: string) => void;

function Sheet() {
  const [items, setItems] = useState([item('a'), item('b')]);
  addFirst = (key) => setItems((now) => [item(key), ...now]);
  drop = (key) => setItems((now) => now.filter((one) => one.key !== key));
  return (
    <HotkeyProvider>
      <TabListSheet
        scope="" items={items} activeId="a" onSelect={onSelect} onClose={onClose} openerRef={openerRef}
        canMove={(key, step) => items[items.findIndex((one) => one.key === key) + step] !== undefined}
        onMove={(key, step) => {
          onMove(key, step);
          setItems((now) => {
            const next = [...now];
            const at = next.findIndex((one) => one.key === key);
            next.splice(at + step, 0, ...next.splice(at, 1));
            return next;
          });
        }}
      />
    </HotkeyProvider>
  );
}

async function mount() {
  const router = createMemoryRouter([{ path: '*', element: <Sheet /> }]);
  render(<RouterProvider router={router} />);
  await act(async () => { openerRef.current!(); });
  return router;
}
const row = (name: string) => screen.getByRole('button', { name: new RegExp(`^tab ${name}`) });

beforeEach(async () => {
  onSelect.mockClear();
  onClose.mockClear();
  onMove.mockClear();
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  await i18n.changeLanguage('en');
});

describe('the list of tabs', () => {
  it('selects a tab and leaves the history as it was before the sheet', async () => {
    const router = await mount();
    expect(row('a')).toHaveAttribute('aria-current', 'true');
    await act(async () => { fireEvent.click(row('b')); });
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith('b'));
    expect(router.state.location.state).toBeNull();
  });

  it('closes the tab whose "×" was pressed', async () => {
    await mount();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close tab b' })); });
    expect(onClose).toHaveBeenCalledWith('b');
  });

  it('keeps the keyboard in the sheet when the row that had it is closed', async () => {
    await mount();
    screen.getByRole('button', { name: 'Close tab b' }).focus();
    act(() => drop('b'));
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  });

  it('does not take a click that lands on another row than the one pressed, after a row was added', async () => {
    await mount();
    fireEvent.pointerDown(row('b'), { pointerId: 1, isPrimary: true });
    act(() => addFirst('c'));
    // What is now where the finger is.
    await act(async () => { fireEvent.click(row('a')); });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('moves a tab from its menu, keeps the keyboard on it and says where it is', async () => {
    await mount();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reorder tab a' })); });
    expect(screen.getByRole('menuitem', { name: 'Move earlier' })).toBeDisabled();
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Move later' })); });
    expect(onMove).toHaveBeenCalledWith('a', 1);
    expect(screen.getByRole('button', { name: 'Reorder tab a' })).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('tab a: 2 of 2');
  });
});
