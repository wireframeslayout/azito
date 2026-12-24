// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { SegmentedToggle } from './SegmentedToggle';

afterEach(cleanup);

const toggle = () => render(
  <SegmentedToggle options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} value="a" onChange={() => {}} ariaLabel="t" />,
);

// The unselected labels are --text-dim: the track under them has to be one they read on (global.css).
it('keeps the unselected label dim on the resting track', () => {
  toggle();
  const unselected = screen.getByRole('tab', { name: 'B' });
  expect(unselected.style.color).toBe('var(--text-dim)');
  expect(screen.getByRole('tablist').style.background).toBe('var(--segment-track)');
  expect(unselected.closest('.raised-surface')).toBeNull();
});

it('writes the selected label in the body color on its own raised segment', () => {
  toggle();
  const selected = screen.getByRole('tab', { name: 'A' });
  expect(selected.style.color).toBe('var(--text)');
  expect(selected.style.background).toBe('var(--segment-selected)');
  expect(selected.classList.contains('raised-surface')).toBe(true);
});
