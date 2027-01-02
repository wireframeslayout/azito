// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../../../i18n';
import RunSteps from '../RunSteps';
import { countAtWork, countItems, groupItems, type BatchItem } from './batchModel';

const mocks = vi.hoisted(() => ({ openThread: vi.fn(), openItem: vi.fn(), toast: vi.fn() }));
vi.mock('../../../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.openThread }));
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));

const item = (threadId: number, state: BatchItem['state'], more: Partial<BatchItem> = {}): BatchItem => ({
  threadId, title: `sub ${threadId}`, state, archived: false, reason: null, after: [], attempt: null, run: null, mergedCommit: null,
  current: null, unstopped: false, waitingItem: null, left: null, ...more,
});

const steps = (items: BatchItem[]) => [{
  id: 'items', label: 'items', kind: 'threads' as const, after: [], status: 'running' as const, attempt: 1, waitingItem: null, partners: [], items,
}];

const tree = (items: BatchItem[], active = true) => (
  <MemoryRouter>
    <RunSteps steps={steps(items)} active={active} onOpenChat={() => {}} onOpenItem={mocks.openItem} />
  </MemoryRouter>
);

const rows = () => screen.getAllByRole('listitem').filter((row) => row.classList.contains('batch-run-item'));
const numbers = () => rows().map((row) => row.querySelector('.batch-run-item-number')!.textContent);

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('puts first those that ask, then those at work, those that wait and those that are over', () => {
  const items = [
    item(1, 'done'), item(2, 'waiting'), item(3, 'merging'), item(4, 'confirm'), item(5, 'running', { current: { label: 'plan', status: 'confirm' } }),
    item(6, 'skipped'), item(7, 'carried'), item(8, 'deleted'),
  ];
  expect(groupItems(items, true).map(({ group, items: grouped }) => [group, grouped.map((each) => each.threadId)])).toEqual([
    ['confirm', [4, 5]], ['running', [3]], ['waiting', [2]], ['done', [1, 6, 7, 8]],
  ]);
  expect(countItems(items, true)).toEqual({ done: 2, running: 1, waiting: 1, confirm: 2, skipped: 1 });
  // What asks from within its run is at work all the same, and a stop takes it too.
  expect(countAtWork(items)).toBe(2);
  // Of a run that is over, nothing is at work and nobody is asked; what may not have stopped stays in sight.
  expect(countItems(items, false)).toMatchObject({ running: 0, confirm: 0, waiting: 4 });
  expect(groupItems([item(1, 'skipped', { unstopped: true })], false)[0].group).toBe('running');
});

it('says what each waits for and why, and asks for answers of the two kinds in their own words', () => {
  render(tree([
    item(1, 'running', { current: { label: 'plan', status: 'confirm' }, waitingItem: { source: 'run_step', id: '3' } }),
    item(2, 'confirm', { reason: 'merge_check: sub_uncommitted: a.txt', waitingItem: { source: 'run_item', id: '8' } }),
    item(3, 'waiting', { after: [1, 4], run: { id: 31, number: 2 } }),
    item(4, 'carried'),
    item(5, 'waiting'),
    item(6, 'confirm', { reason: 'something_new: as written' as never }),
  ]));
  expect(screen.getByText('After #1')).toBeInTheDocument();
  expect(screen.getByText('Waiting for a free place')).toBeInTheDocument();
  expect(screen.getByText('Done before')).toBeInTheDocument();
  expect(screen.getByText('The sub-thread has uncommitted changes.', { exact: false })).toBeInTheDocument();
  expect(screen.getByText('In the sub-thread’s folder, add those files to .gitignore, delete them or commit them, then choose “Merge again”.')).toBeInTheDocument();
  // The names of the files in the way are read without opening anything.
  expect(screen.getByText('a.txt').closest('details')).toBeNull();
  expect(screen.getByText('something_new: as written')).toBeInTheDocument();
  // Which of the two asks is said in words; the button is the same.
  expect(screen.getByText('The sub-thread’s run asks something')).toBeInTheDocument();
  expect(screen.getByText('The batch asks about it')).toBeInTheDocument();
  const [sub_, batch] = screen.getAllByRole('button', { name: 'Answer' });
  fireEvent.click(sub_);
  expect(mocks.openItem).toHaveBeenCalledWith({ source: 'run_step', id: '3' });
  fireEvent.click(batch);
  expect(mocks.openItem).toHaveBeenCalledWith({ source: 'run_item', id: '8' });
  fireEvent.click(screen.getByRole('button', { name: /#3/ }));
  // With the run the row is about in front.
  expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 3, title: 'sub 3', showRun: 31, focus: true });
});

it('names on the row what a sub-thread left out, carried over or not, with what to do about it', () => {
  render(tree([item(1, 'carried', { left: { total: 7, names: ['new_source.py'] } }), item(2, 'done')]));
  expect(screen.getByText('Files not committed when the sub-thread pushed (7)')).toBeInTheDocument();
  expect(screen.getByText('new_source.py').closest('details')).toBeNull();
  expect(screen.getByText('and 6 more')).toBeInTheDocument();
  expect(screen.getByText(/copy it into the parent’s folder/)).toBeInTheDocument();
});

it('says nothing of copying a file into the parent where the file stands in the way of the fix', () => {
  render(tree([item(1, 'confirm', {
    reason: 'child_failed: fix_blocked_by_untracked: cache.log', left: { total: 14, names: ['src.py'], folders: [{ path: '__pycache__/', count: 13 }] },
  })]));
  expect(screen.getByText('__pycache__/ (13 files)')).toBeInTheDocument();
  expect(screen.queryByText(/copy it into the parent/)).not.toBeInTheDocument();
  expect(screen.queryByText(/and \d+ more/)).not.toBeInTheDocument();
  expect(screen.getByText(/The conflict fix is run again/)).toBeInTheDocument();
});

it('folds many finished ones away, and keeps them unfolded when read again', () => {
  const finished = [1, 2, 3, 4, 5, 6].map((id) => item(id, 'done'));
  const view = render(tree(finished));
  expect(rows()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: '6 finished' }));
  expect(rows()).toHaveLength(6);
  view.rerender(tree([...finished, item(7, 'done')]));
  expect(screen.getByRole('button', { name: '7 finished' })).toHaveAttribute('aria-expanded', 'true');
  expect(rows()).toHaveLength(7);
});

it('keeps the rows where they are while one is pressed, and opens nothing else', async () => {
  const view = render(tree([item(1, 'running'), item(2, 'waiting')]));
  const first = screen.getByRole('button', { name: /#1/ });
  fireEvent.pointerDown(first, { pointerId: 1, isPrimary: true });
  view.rerender(tree([item(1, 'running'), item(2, 'confirm')]));
  expect(numbers()).toEqual(['#1', '#2']);
  fireEvent.pointerUp(first, { pointerId: 1, isPrimary: true });
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  expect(numbers()).toEqual(['#2', '#1']);
  // A click that comes to another row than the one pressed is refused.
  fireEvent.pointerDown(screen.getByRole('button', { name: /#1/ }), { pointerId: 2, isPrimary: true });
  fireEvent.click(within(rows()[0]).getByRole('button', { name: /#2/ }));
  expect(mocks.openThread).not.toHaveBeenCalled();
});
