// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import i18n from '../../../i18n';
import ChangeList from './ChangeList';

beforeEach(async () => { await i18n.changeLanguage('en'); });
afterEach(cleanup);

const text = (count: number, word: string) => Array.from({ length: count }, (_, i) => `${word} ${i}`).join('\n');
const change = (before: string, after: string) => [{ id: 'skill:s', kind: 'skill' as const, name: 's', before, after }];

it('draws the head of a very long difference and the rest as it is asked for', () => {
  render(<ChangeList changes={change('', text(20_000, 'line'))} />);
  const details = screen.getByText('Skill s').closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  expect(document.querySelectorAll('.wiki-diff-line')).toHaveLength(200);
  fireEvent.click(screen.getByRole('button', { name: 'Show more (19800 lines left)' }));
  expect(document.querySelectorAll('.wiki-diff-line')).toHaveLength(400);
});

it('gives up matching two long texts and shows the one there is now', () => {
  render(<ChangeList changes={change(text(2000, 'old'), text(2000, 'new'))} />);
  const details = screen.getByText('Skill s').closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  expect(screen.getByText('The difference is too large: only the text as it is now is shown.')).toBeTruthy();
  expect(screen.getByLabelText('Skill s').textContent).toContain('new 0');
  expect(screen.getByLabelText('Skill s').textContent).not.toContain('old 0');
  expect(screen.getByRole('button', { name: 'Show more (1800 lines left)' })).toBeTruthy();
});
