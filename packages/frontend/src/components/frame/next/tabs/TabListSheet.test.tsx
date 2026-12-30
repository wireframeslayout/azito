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
const openerRef: { current: (() => void) | undefined } = { current: undefined };

let addFirst: (key: string) => void;
let drop: (key: string) => void;

function Sheet() {
  const [items, setItems] = useState([item('a'), item('b')]);
  addFirst = (key) => setItems((now) => [item(key), ...now]);
  drop = (key) => setItems((now) => now.filter((one) => one.key !== key));
  return (
    <HotkeyProvider>
      <TabListSheet scope="" items={items} activeId="a" onSelect={onSelect} onClose={onClose} openerRef={openerRef} />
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
  await i18n.changeLanguage('en');
});

describe('the list of tabs', () => {
  it('selects a tab and leaves the history as it was before the sheet', async () => {
    const router = await mount();
    expect(row('a')).toHaveAttribute('aria-current', 'true');
    await act(async () => { fireEvent.click(row('b')); });
    expect(onSelect).toHaveBeenCalledWith('b');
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
});
