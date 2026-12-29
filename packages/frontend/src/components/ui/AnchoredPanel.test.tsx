import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { AnchoredPanel } from './AnchoredPanel';

const mobile = vi.hoisted(() => ({ value: false }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => mobile.value }));

beforeEach(() => { mobile.value = false; });

function Host() {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={anchor} type="button" onClick={() => setOpen(!open)}>anchor</button>
      <AnchoredPanel anchorRef={anchor} open={open} onClose={() => setOpen(false)} label="panel" width={360} className="p" bodyClassName="b"
        initialFocus={(body) => body.querySelector<HTMLElement>('[data-first]')}>
        <button type="button">one</button>
        <button type="button" data-first>two</button>
      </AnchoredPanel>
      <p>outside</p>
    </>
  );
}

const anchor = () => screen.getByRole('button', { name: 'anchor' });
const open = () => {
  render(<Host />, { wrapper: HotkeyProvider });
  anchor().focus();
  fireEvent.click(anchor());
  return screen.getByRole('dialog', { name: 'panel' });
};

it('focuses what it is told to, and Escape closes it and gives the focus back to the anchor', async () => {
  const dialog = open();
  expect(screen.getByRole('button', { name: 'two' })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  expect(anchor()).toHaveFocus();
});

it('closes at a press outside, not at one inside or on the anchor', () => {
  const dialog = open();
  fireEvent.pointerDown(screen.getByRole('button', { name: 'one' }));
  fireEvent.pointerDown(anchor());
  expect(dialog).toBeInTheDocument();
  fireEvent.pointerDown(screen.getByText('outside'));
  expect(dialog).not.toBeInTheDocument();
});

it('keeps Tab inside', () => {
  open();
  fireEvent.keyDown(screen.getByRole('button', { name: 'two' }), { key: 'Tab' });
  expect(screen.getByRole('button', { name: 'one' })).toHaveFocus();
});

it('is a sheet on a phone', () => {
  mobile.value = true;
  const dialog = open();
  expect(dialog).toHaveClass('bottom-sheet');
});
