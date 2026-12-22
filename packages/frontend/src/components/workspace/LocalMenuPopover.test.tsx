import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { Overlay } from '../ui/Overlay';
import LocalMenuPopover from './LocalMenuPopover';

vi.mock('react-i18next', async (original) => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }));

function Content() {
  const [open, setOpen] = useState(false);
  return <><button onClick={() => setOpen(true)}>info</button><input aria-label="name" onKeyDown={(event) => event.preventDefault()} />
    <Overlay open={open} onClose={() => setOpen(false)} labelledBy="title"><h2 id="title">dialog</h2><button>inside</button></Overlay></>;
}
function show() {
  const onClose = vi.fn();
  render(<HotkeyProvider><LocalMenuPopover open onClose={onClose} anchorY={0}><Content /></LocalMenuPopover><button>elsewhere</button></HotkeyProvider>);
  return onClose;
}

describe('LocalMenuPopover', () => {
  it('stays while a dialog opened from it is used, and closes on a press elsewhere', async () => {
    const onClose = show();
    fireEvent.click(screen.getByRole('button', { name: 'info' }));
    fireEvent.pointerDown(screen.getByRole('button', { name: 'inside' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'inside' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'inside' })).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'elsewhere' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
  it('leaves Escape to a field that handled it', () => {
    const onClose = show();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'name' }), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
