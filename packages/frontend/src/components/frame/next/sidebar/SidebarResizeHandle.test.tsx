import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import SidebarResizeHandle from './SidebarResizeHandle';

const onResize = vi.fn();
const onCommit = vi.fn();

function mount(drawn = { width: 320, limit: 600 }) {
  render(<SidebarResizeHandle label="width" width={320} minWidth={200} maxWidth={600} defaultWidth={320}
    measure={() => drawn} onResize={onResize} onCommit={onCommit} />);
  return screen.getByRole('separator', { name: 'width' });
}
// jsdom has no PointerEvent: the fields are put on the event by hand.
function pointer(element: Element, type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel' | 'lostPointerCapture', fields: object = {}) {
  const event = createEvent[type](element);
  for (const [name, value] of Object.entries({ pointerId: 1, button: 0, buttons: 1, clientX: 320, ...fields })) {
    Object.defineProperty(event, name, { value });
  }
  fireEvent(element, event);
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.setPointerCapture = () => {};
});

it('moves with the arrows from the drawn width, within what can be drawn', () => {
  const handle = mount({ width: 448, limit: 450 });
  fireEvent.keyDown(handle, { key: 'ArrowLeft' });
  expect(onCommit).toHaveBeenLastCalledWith(432);
  fireEvent.keyDown(handle, { key: 'ArrowRight' });
  expect(onCommit).toHaveBeenLastCalledWith(450);
});

it('goes back to the default on a double click', () => {
  fireEvent.doubleClick(mount({ width: 500, limit: 600 }));
  expect(onCommit).toHaveBeenCalledWith(320);
});

it.each(['pointerUp', 'pointerCancel', 'lostPointerCapture'] as const)('ends a drag on %s, saving once', (ending) => {
  const handle = mount();
  pointer(handle, 'pointerDown');
  pointer(handle, 'pointerMove', { clientX: 420 });
  pointer(handle, ending);
  pointer(handle, 'lostPointerCapture');
  pointer(handle, 'pointerMove', { clientX: 500 });
  expect(onResize.mock.calls).toEqual([[420]]);
  expect(onCommit.mock.calls).toEqual([[420]]);
});

it('ends a drag whose button was released unseen, and saves nothing for a mere press', () => {
  const handle = mount();
  pointer(handle, 'pointerDown');
  pointer(handle, 'pointerMove', { buttons: 0, clientX: 420 });
  pointer(handle, 'pointerMove', { clientX: 420 });
  expect(onResize).not.toHaveBeenCalled();
  expect(onCommit).not.toHaveBeenCalled();
});

it('stops at the narrowest and widest', () => {
  const handle = mount();
  pointer(handle, 'pointerDown');
  pointer(handle, 'pointerMove', { clientX: 0 });
  pointer(handle, 'pointerMove', { clientX: 2000 });
  expect(onResize.mock.calls).toEqual([[200], [600]]);
});

it('keeps the saved width when nothing wider can be drawn', () => {
  const handle = mount({ width: 250, limit: 250 });
  fireEvent.keyDown(handle, { key: 'ArrowRight' });
  pointer(handle, 'pointerDown');
  pointer(handle, 'pointerMove', { clientX: 500 });
  pointer(handle, 'pointerUp');
  expect(onCommit).not.toHaveBeenCalled();
  expect(onResize.mock.calls).toEqual([[320]]);
});
