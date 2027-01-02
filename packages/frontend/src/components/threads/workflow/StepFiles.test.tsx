// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import i18n from '../../../i18n';
import StepFiles from './StepFiles';

beforeEach(async () => { await i18n.changeLanguage('en'); });
afterEach(cleanup);

const names = (count: number): string[] => Array.from({ length: count }, (_, i) => `f${i}.ts`);

it('names what changed with what to do about it, without opening anything, and keeps the rest behind a disclosure', () => {
  render(<StepFiles files={{ changed: { total: 12, names: names(12), branch: { from: 'main', to: null }, head: null, newFiles: 0, remembered: true } }} />);
  expect(screen.getByText('Changed files (12)')).toBeInTheDocument();
  expect(screen.getByText('f0.ts').closest('details')).toBeNull();
  expect(screen.getByText('f11.ts').closest('details')).not.toBeNull();
  expect(screen.getByText('Show 2 more')).toBeInTheDocument();
  expect(screen.getByText('For an untracked file, add it to .gitignore or delete it. To keep it, commit it.')).toBeInTheDocument();
  expect(screen.getByText('Branch: main → none')).toBeInTheDocument();
  expect(screen.queryByText(/Not all of them can be remembered/)).not.toBeInTheDocument();
});

it('counts the names that did not come, and says when not all can be remembered', () => {
  render(<StepFiles files={{ changed: { total: 5000, names: names(10), branch: null, head: null, newFiles: 10, remembered: false } }} />);
  expect(screen.getByText('and 4990 more')).toBeInTheDocument();
  expect(screen.getByText(/Not all of them can be remembered/)).toBeInTheDocument();
});

it('shows what a push step added before what it left out', () => {
  render(<StepFiles files={{ left: { total: 1, names: ['a.pyc'] }, added: { total: 1, names: ['src.py'] } }} />);
  const titles = screen.getAllByText(/\((files: )?1\)/).map((element) => element.textContent);
  expect(titles).toEqual(['Changes added during this step (files: 1)', 'Files left out (1)']);
});

it('writes out what would turn a name around, and shows nothing where nothing is known', () => {
  const { container, rerender } = render(<StepFiles files={{ changedAgain: { total: 1, names: ['a\u202egpj.exe'] } }} />);
  expect(container.textContent).not.toContain('\u202e');
  rerender(<StepFiles files={null} />);
  expect(container.textContent).toBe('');
});

it('says that approving keeps new files from stopping the run again, and asks nothing once approved', () => {
  const changed = { total: 1, names: ['a.log'], branch: null, head: null, newFiles: 1, remembered: true };
  const { rerender } = render(<StepFiles files={{ changed }} />);
  expect(screen.getByText(/approve: these untracked files will not stop the run again/)).toBeInTheDocument();
  rerender(<StepFiles files={{ changed: { ...changed, approved: true } }} />);
  expect(screen.queryByText(/delete it/)).not.toBeInTheDocument();
});

it('says how a file that was needed is still got in', () => {
  render(<StepFiles files={{ left: { total: 1, names: ['src.py'] } }} />);
  expect(screen.getByText(/git add -- <file>/)).toBeInTheDocument();
});
