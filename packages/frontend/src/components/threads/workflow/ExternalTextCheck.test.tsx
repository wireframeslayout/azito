// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { usePressedTarget } from '../../../hooks/usePressedTarget';
import ExternalTextCheck from './ExternalTextCheck';

beforeEach(async () => { await i18n.changeLanguage('en'); });
afterEach(cleanup);

// jsdom has no `PointerEvent`: a mouse event of the name carries where it was.
const point = (element: Element, type: 'pointerdown' | 'pointerup') => (
  fireEvent(element, new MouseEvent(type, { bubbles: true, clientX: 0, clientY: 0 }))
);
const onChange = vi.fn();
const check = (description: string) => (
  <ExternalTextCheck text={{ title: 'T', description }} checked={false} onChange={onChange} headRef={null} />
);
const box = () => screen.getByRole('checkbox');

beforeEach(() => onChange.mockClear());

it('takes the word that the text was read', () => {
  render(check('as it was'));
  point(box(), 'pointerdown');
  point(box(), 'pointerup');
  fireEvent.click(box());
  expect(onChange).toHaveBeenCalledWith(true);
});

it('does not take it for a text that changed while it was pressed', () => {
  const view = render(check('as it was'));
  point(box(), 'pointerdown');
  view.rerender(check('written anew'));
  point(box(), 'pointerup');
  fireEvent.click(box());
  expect(onChange).not.toHaveBeenCalled();
  expect((box() as HTMLInputElement).checked).toBe(false);
});

it('is not pressed for the person by the guard of a surface it is drawn outside of', () => {
  function Surface() {
    const pressed = usePressedTarget();
    return (
      <div {...pressed}>
        {createPortal(<div><p>elsewhere in the dialog</p>{check('as it was')}</div>, document.body)}
      </div>
    );
  }
  render(<Surface />);
  point(box(), 'pointerdown');
  point(box(), 'pointerup');
  // The box went from under the finger, and the click comes to where nothing is.
  box().getBoundingClientRect = () => ({ top: 60, left: 0 }) as DOMRect;
  fireEvent.click(screen.getByText('elsewhere in the dialog'));
  expect(onChange).not.toHaveBeenCalled();
});
