import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { memo, useRef, useState } from 'react';
import { HotkeyProvider, useHotkey, useHotkeyDispatch, useOverlayStack } from './useHotkeys';
import { parseKeySpec } from '../lib/hotkeys/keySpec';
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });
function Global({ handler }: { handler: () => void }) {
  useHotkey({ action: 'local:global', spec: parseKeySpec('Space Space'), scope: 'global', when: 'not-editable', handler });
  return <input aria-label="input" />;
}
function Layer({ handler }: { handler: () => void }) {
  const ref = useRef<HTMLDivElement>(null); const { id } = useOverlayStack(true, ref);
  useHotkey({ action: 'local:escape', spec: parseKeySpec('Escape'), scope: 'overlay', overlayId: id, handler });
  return <div ref={ref} />;
}
it('suppresses global keys in editable targets', () => {
  const handler = vi.fn(); render(<HotkeyProvider><Global handler={handler} /></HotkeyProvider>);
  fireEvent.keyDown(screen.getByLabelText('input'), { key: ' ' }); fireEvent.keyDown(screen.getByLabelText('input'), { key: ' ' }); expect(handler).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { key: ' ' }); fireEvent.keyDown(document.body, { key: ' ' }); expect(handler).toHaveBeenCalledOnce();
});
it('only dispatches escape to the top layer and suppresses global keys', async () => {
  const global = vi.fn(); const first = vi.fn(); const second = vi.fn();
  render(<HotkeyProvider><Global handler={global} /><Layer handler={first} /><Layer handler={second} /></HotkeyProvider>);
  fireEvent.keyDown(document.body, { key: ' ' }); fireEvent.keyDown(document.body, { key: ' ' });
  fireEvent.keyDown(document.body, { key: 'Escape' }); await waitFor(() => expect(second).toHaveBeenCalledOnce());
  expect(first).not.toHaveBeenCalled(); expect(global).not.toHaveBeenCalled();
});
it('honors preventDefault during propagation for escape', async () => {
  const close = vi.fn(); render(<HotkeyProvider><Layer handler={close} /><input aria-label="escape" onKeyDown={e => e.preventDefault()} /></HotkeyProvider>);
  fireEvent.keyDown(screen.getByLabelText('escape'), { key: 'Escape' }); await Promise.resolve(); expect(close).not.toHaveBeenCalled();
});
it('decides escape after propagation even when microtasks run between listeners', async () => {
  vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(callback => callback());
  const close = vi.fn(); render(<HotkeyProvider><Layer handler={close} /><input aria-label="suggest" onKeyDown={e => e.preventDefault()} /><input aria-label="plain" /></HotkeyProvider>);
  fireEvent.keyDown(screen.getByLabelText('suggest'), { key: 'Escape' });
  await new Promise(resolve => setTimeout(resolve)); expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByLabelText('plain'), { key: 'Escape' });
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
});
it('does not rerender hotkey and terminal consumers when overlays open or close', async () => {
  const renderHotkey = vi.fn(); const renderTerminal = vi.fn();
  const HotkeyConsumer = memo(() => { renderHotkey(); useHotkey({ action: 'local:global', spec: parseKeySpec('Space Space'), scope: 'global', handler: () => {} }); return null; });
  const TerminalConsumer = memo(() => { renderTerminal(); useHotkeyDispatch(); return null; });
  function App() { const [open, setOpen] = useState(false); return <><button onClick={() => setOpen(value => !value)}>Toggle</button><HotkeyConsumer /><TerminalConsumer />{open && <Layer handler={() => {}} />}</>; }
  const user = userEvent.setup(); render(<HotkeyProvider><App /></HotkeyProvider>);
  await user.click(screen.getByText('Toggle')); await user.click(screen.getByText('Toggle'));
  expect(renderHotkey).toHaveBeenCalledTimes(1); expect(renderTerminal).toHaveBeenCalledTimes(1);
});
