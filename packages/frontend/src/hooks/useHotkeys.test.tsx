import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { memo, useRef, useState } from 'react';
import { HotkeyProvider, useHotkey, useHotkeyBindings, useHotkeyDispatch, useOverlayStack } from './useHotkeys';
import { formatKeySpec, parseKeySpec } from '../lib/hotkeys/keySpec';
beforeEach(() => { localStorage.setItem('azito-hotkeys', JSON.stringify({ 'search.open': { text: 'Space Space' } })); });
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });
function Global({ handler }: { handler: () => void }) {
  useHotkey({ action: 'search.open', scope: 'global', when: 'not-editable', handler });
  return <input aria-label="input" />;
}
function Layer({ handler }: { handler: () => void }) {
  const ref = useRef<HTMLDivElement>(null); const { id } = useOverlayStack(true, ref);
  useHotkey({ action: 'local:escape', spec: parseKeySpec('Escape'), scope: 'overlay', overlayId: id, handler });
  return <div ref={ref} />;
}
function Change() { const { setBinding } = useHotkeyBindings(); return <button onClick={() => setBinding('search.open', parseKeySpec('Ctrl+K'))}>Change</button>; }
it('suppresses global keys in editable targets and updates bindings', () => {
  const handler = vi.fn(); render(<HotkeyProvider><Global handler={handler} /><Change /></HotkeyProvider>);
  fireEvent.keyDown(screen.getByLabelText('input'), { key: ' ' }); fireEvent.keyDown(screen.getByLabelText('input'), { key: ' ' }); expect(handler).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Change')); fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true }); expect(handler).toHaveBeenCalledOnce();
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
  const HotkeyConsumer = memo(() => { renderHotkey(); useHotkey({ action: 'search.open', scope: 'global', handler: () => {} }); return null; });
  const TerminalConsumer = memo(() => { renderTerminal(); useHotkeyDispatch(); return null; });
  function App() { const [open, setOpen] = useState(false); return <><button onClick={() => setOpen(value => !value)}>Toggle</button><HotkeyConsumer /><TerminalConsumer />{open && <Layer handler={() => {}} />}</>; }
  const user = userEvent.setup(); render(<HotkeyProvider><App /></HotkeyProvider>);
  await user.click(screen.getByText('Toggle')); await user.click(screen.getByText('Toggle'));
  expect(renderHotkey).toHaveBeenCalledTimes(1); expect(renderTerminal).toHaveBeenCalledTimes(1);
});

it('prevents Ctrl+R only when the configured shortcut is handled', () => {
  function AssignReload() { const { setBinding } = useHotkeyBindings(); return <button onClick={() => setBinding('search.open', parseKeySpec('Ctrl+R'))}>Assign reload</button>; }
  const handler = vi.fn(); render(<HotkeyProvider><Global handler={handler} /><AssignReload /></HotkeyProvider>);
  fireEvent.click(screen.getByText('Assign reload'));
  const editable = new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true, cancelable: true });
  screen.getByLabelText('input').dispatchEvent(editable);
  expect(editable.defaultPrevented).toBe(false);
  const global = new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true, cancelable: true });
  document.body.dispatchEvent(global);
  expect(global.defaultPrevented).toBe(true);
  expect(handler).toHaveBeenCalledOnce();
});

function Search({ handler, keys }: { handler: () => void; keys?: string }) {
  const { setBinding } = useHotkeyBindings();
  useHotkey({ action: 'search.open', scope: 'global', when: 'not-editable', handler });
  return <>
    <button onClick={() => keys && setBinding('search.open', parseKeySpec(keys))}>Control</button>
    <div role="tab" tabIndex={0}>Tab</div>
    <details><summary><span>Summary</span></summary></details>
    <video controls>Video</video>
    <audio controls>Audio</audio>
    <div tabIndex={0}>Plain</div>
  </>;
}
it.each(['Control', 'Tab', 'Summary', 'Video', 'Audio'])('leaves Space to %s and does not remember that press', async (name) => {
  const handler = vi.fn(); render(<HotkeyProvider><Search handler={handler} /></HotkeyProvider>);
  const control = screen.getByText(name);
  fireEvent.keyDown(control, { key: ' ' }); fireEvent.keyDown(control, { key: ' ' });
  fireEvent.keyDown(control, { key: ' ' }); fireEvent.keyDown(screen.getByText('Plain'), { key: ' ' });
  expect(handler).not.toHaveBeenCalled();
});
it('lets two Spaces press a focused button twice and opens nothing', async () => {
  const user = userEvent.setup(); const handler = vi.fn(); const click = vi.fn();
  render(<HotkeyProvider><Search handler={handler} /></HotkeyProvider>);
  screen.getByText('Control').addEventListener('click', click);
  screen.getByText('Control').focus();
  await user.keyboard('  ');
  expect(click).toHaveBeenCalledTimes(2); expect(handler).not.toHaveBeenCalled();
});
it('keeps a modifier shortcut working on a button', () => {
  const handler = vi.fn(); render(<HotkeyProvider><Search handler={handler} keys="Ctrl+K" /></HotkeyProvider>);
  fireEvent.click(screen.getByText('Control'));
  fireEvent.keyDown(screen.getByText('Control'), { key: 'k', ctrlKey: true });
  expect(handler).toHaveBeenCalledOnce();
});
it('does not close an overlay on an Escape that only cancels an IME composition', async () => {
  const close = vi.fn(); render(<HotkeyProvider><Layer handler={close} /></HotkeyProvider>);
  fireEvent.keyDown(document.body, { key: 'Escape', keyCode: 229 });
  fireEvent.keyDown(document.body, { key: 'Escape', isComposing: true });
  await new Promise(resolve => setTimeout(resolve));
  expect(close).not.toHaveBeenCalled();
});

const tapShift = (target: Element) => { fireEvent.keyDown(target, { key: 'Shift', shiftKey: true }); fireEvent.keyUp(target, { key: 'Shift' }); };
it('opens on two Shift taps by default, also from an input', () => {
  localStorage.clear(); const handler = vi.fn(); render(<HotkeyProvider><Global handler={handler} /></HotkeyProvider>);
  tapShift(document.body); expect(handler).not.toHaveBeenCalled(); tapShift(document.body); expect(handler).toHaveBeenCalledOnce();
  tapShift(screen.getByLabelText('input')); tapShift(screen.getByLabelText('input')); expect(handler).toHaveBeenCalledTimes(2);
});
it('does not take capitals, Shift+clicks or a key between the taps for two Shift taps', () => {
  localStorage.clear(); const handler = vi.fn(); render(<HotkeyProvider><Global handler={handler} /></HotkeyProvider>); const input = screen.getByLabelText('input');
  for (const key of ['A', 'B']) { fireEvent.keyDown(input, { key: 'Shift', shiftKey: true }); fireEvent.keyDown(input, { key, shiftKey: true }); fireEvent.keyUp(input, { key: 'Shift' }); }
  for (let i = 0; i < 2; i++) { fireEvent.keyDown(input, { key: 'Shift', shiftKey: true }); fireEvent.pointerDown(input, { shiftKey: true }); fireEvent.keyUp(input, { key: 'Shift' }); }
  tapShift(input); fireEvent.keyDown(input, { key: 'a' }); tapShift(input);
  expect(handler).not.toHaveBeenCalled();
});
