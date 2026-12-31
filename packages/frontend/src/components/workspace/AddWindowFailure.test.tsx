// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import AddWindowFailure from './AddWindowFailure';

afterEach(cleanup);

it('is brought into view when it is told, and not again while the form above is being filled in', () => {
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  const view = render(<AddWindowFailure reason="refused" />);
  view.rerender(<AddWindowFailure reason="refused" />);
  expect(scrolled).toHaveBeenCalledTimes(1);
  view.rerender(<AddWindowFailure reason={null} />);
  view.rerender(<AddWindowFailure reason="refused" />);
  expect(scrolled).toHaveBeenCalledTimes(2);
});
