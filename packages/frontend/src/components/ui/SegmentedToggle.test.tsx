// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { SegmentedToggle } from './SegmentedToggle';

afterEach(cleanup);

const toggle = () => render(
  <SegmentedToggle options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} value="a" onChange={() => {}} ariaLabel="t" />,
);

// The unselected labels are --text-dim on the --bg-hover track, where only the floating dim text reads (global.css).
it('puts the dim label on a raised surface', () => {
  toggle();
  const unselected = screen.getByRole('tab', { name: 'B' });
  expect(unselected.style.color).toBe('var(--text-dim)');
  expect(unselected.closest('.raised-surface')).toBe(screen.getByRole('tablist'));
});

it('writes the selected label in the body color on its own raised segment', () => {
  toggle();
  const selected = screen.getByRole('tab', { name: 'A' });
  expect(selected.style.color).toBe('var(--text)');
  expect(selected.classList.contains('raised-surface')).toBe(true);
});
