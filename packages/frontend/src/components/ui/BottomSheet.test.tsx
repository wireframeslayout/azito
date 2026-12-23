import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { BottomSheet } from './BottomSheet';

let root: HTMLElement;
beforeEach(() => { root = document.createElement('div'); root.id = 'root'; document.body.append(root); });
afterEach(() => root.remove());

function Nested() {
  const [outer, setOuter] = useState(false);
  const [inner, setInner] = useState(false);
  return <><button onClick={() => setOuter(true)}>open outer</button>
    <BottomSheet open={outer} onClose={() => setOuter(false)} label="outer"><button onClick={() => setInner(true)}>open inner</button>
      <BottomSheet open={inner} onClose={() => setInner(false)} label="inner"><button>item</button></BottomSheet>
    </BottomSheet></>;
}

/** As the storage uses it: the outer sheet is mounted open, with the closed inner one already in it. */
function MountedOpen() {
  const [inner, setInner] = useState(false);
  return <BottomSheet open onClose={() => {}} label="outer"><button onClick={() => setInner(true)}>open inner</button>
    <BottomSheet open={inner} onClose={() => setInner(false)} label="inner"><button>item</button></BottomSheet>
  </BottomSheet>;
}
const depthOf = (element: Element) => Number((element as HTMLElement).style.getPropertyValue('--sheet-depth'));

describe('BottomSheet', () => {
  it('puts the inner sheet and its backdrop over the outer one, whichever comes first in the page', () => {
    render(<HotkeyProvider><MountedOpen /></HotkeyProvider>, { container: root.appendChild(document.createElement('div')) });
    fireEvent.click(screen.getByRole('button', { name: 'open inner' }));
    const outer = screen.getByRole('dialog', { name: 'outer' });
    const inner = screen.getByRole('dialog', { name: 'inner' });
    // The case the depth is for: the page order alone would draw the outer sheet last.
    expect(inner.compareDocumentPosition(outer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect([depthOf(outer), depthOf(inner)]).toEqual([0, 1]);
    expect([...document.querySelectorAll('.bottom-sheet-backdrop')].map(depthOf).sort()).toEqual([0, 1]);
  });
  it('draws a sheet opened from a sheet beside it, not inside it, and returns the focus step by step', async () => {
    render(<HotkeyProvider><Nested /></HotkeyProvider>, { container: root.appendChild(document.createElement('div')) });
    const press = (name: string) => { const button = screen.getByRole('button', { name }); act(() => button.focus()); fireEvent.click(button); };
    press('open outer');
    const outer = screen.getByRole('dialog', { name: 'outer' });
    expect(outer).toHaveFocus();
    press('open inner');
    const inner = screen.getByRole('dialog', { name: 'inner' });
    expect(inner).toHaveFocus();
    expect(outer).not.toContainElement(inner);
    expect(outer.inert).toBe(true);
    fireEvent.keyDown(inner, { key: 'Escape' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'open inner' })).toHaveFocus());
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'open outer' })).toHaveFocus());
  });
});
