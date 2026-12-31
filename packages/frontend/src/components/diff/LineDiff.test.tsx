// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import i18n from '../../i18n';
import LineDiff from './LineDiff';

beforeEach(async () => { await i18n.changeLanguage('en'); });
afterEach(cleanup);

const added = (count: number) => Array.from({ length: count }, (_, i) => ({ type: 'add' as const, text: `line ${i}` }));
const drawn = () => document.querySelectorAll('.wiki-diff-line').length;

it('draws lines that come later, with no part held back, where no page size is given', () => {
  const view = render(<LineDiff label="d" lines={added(2)} />);
  view.rerender(<LineDiff label="d" lines={added(500)} />);
  expect(drawn()).toBe(500);
  expect(screen.queryByRole('button')).toBeNull();
});

it('counts what is left of the lines there are now, and keeps the difference when asked for more', () => {
  const view = render(<LineDiff label="d" lines={added(2)} pageSize={200} />);
  view.rerender(<LineDiff label="d" lines={added(500)} pageSize={200} />);
  expect(drawn()).toBe(200);
  fireEvent.click(screen.getByRole('button', { name: 'Show more (300 lines left)' }));
  expect(drawn()).toBe(400);
  fireEvent.click(screen.getByRole('button', { name: 'Show more (100 lines left)' }));
  expect(drawn()).toBe(500);
});
