// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { SegmentedToggle } from './SegmentedToggle';

afterEach(cleanup);

// Its track is --bg-hover, where only the floating dim text reads (global.css).
it('marks its track as a raised surface', () => {
  render(<SegmentedToggle options={[{ value: 'a', label: 'A' }]} value="a" onChange={() => {}} ariaLabel="t" />);
  expect(screen.getByRole('tablist').classList.contains('raised-surface')).toBe(true);
});
