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

describe('BottomSheet', () => {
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
