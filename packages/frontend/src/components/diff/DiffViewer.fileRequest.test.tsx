// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { callApiAt } from '../../api/contractClient';
import DiffViewer from './DiffViewer';

vi.mock('../../api/contractClient', () => ({ callApiAt: vi.fn() }));

const scrolled = vi.fn();

beforeEach(() => {
  Object.assign(window, { matchMedia: () => ({ matches: false }) });
  Element.prototype.scrollIntoView = scrolled;
  vi.mocked(callApiAt).mockResolvedValue({
    baseBranch: 'HEAD', headBranch: 'x', truncated: false,
    files: [{ file: 'a.ts', status: 'M', additions: 1, deletions: 0, hunks: [], isBinary: false }],
  } as never);
});

describe('asking for the same file again', () => {
  it('goes to it again with a new request, and only then', async () => {
    const view = render(<DiffViewer serverName="local" path="/work" initialFile="a.ts" fileRequest={1} />);
    await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(1));
    view.rerender(<DiffViewer serverName="local" path="/work" initialFile="a.ts" fileRequest={1} />);
    expect(callApiAt).toHaveBeenCalledTimes(1);
    view.rerender(<DiffViewer serverName="local" path="/work" initialFile="a.ts" fileRequest={2} />);
    await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(2));
    expect(callApiAt).toHaveBeenCalledTimes(2);
  });
});

const answerOf = (files: string[], truncated = false) => ({
  baseBranch: 'main', headBranch: 'x', truncated,
  files: files.map((file) => ({ file, status: 'M', additions: 1, deletions: 0, hunks: [], isBinary: false })),
});
const lastUrl = () => new URL(vi.mocked(callApiAt).mock.lastCall![1] as string, 'http://hub').searchParams;

describe('a diff inside a thread', () => {
  beforeEach(() => vi.mocked(callApiAt).mockClear());

  it('goes back to the range it was given when a file is asked for', async () => {
    const view = render(<DiffViewer serverName="local" path="/work" baseBranch="main" untracked worktree initialFile="a.ts" fileRequest={1} />);
    await waitFor(() => expect(callApiAt).toHaveBeenCalledTimes(1));
    expect([lastUrl().get('scope'), lastUrl().get('untracked'), lastUrl().get('worktree')]).toEqual(['base', '1', '1']);
    fireEvent.click(screen.getAllByRole('tab')[0]);
    await waitFor(() => expect(lastUrl().get('scope')).toBe('uncommitted'));
    view.rerender(<DiffViewer serverName="local" path="/work" baseBranch="main" untracked worktree initialFile="a.ts" fileRequest={2} />);
    await waitFor(() => expect(lastUrl().get('scope')).toBe('base'));
    expect(callApiAt).toHaveBeenCalledTimes(3);
  });

  it('keeps the range when only read again, and drops a late answer of an earlier read', async () => {
    const view = render(<DiffViewer serverName="local" path="/work" baseBranch="main" reloadRequest={0} />);
    await waitFor(() => expect(callApiAt).toHaveBeenCalledTimes(1));
    let late: (value: unknown) => void = () => {};
    vi.mocked(callApiAt).mockImplementationOnce((() => new Promise((resolve) => { late = resolve; })) as never);
    view.rerender(<DiffViewer serverName="local" path="/work" baseBranch="main" reloadRequest={1} />);
    vi.mocked(callApiAt).mockResolvedValue(answerOf(['new.ts']) as never);
    view.rerender(<DiffViewer serverName="local" path="/work" baseBranch="main" reloadRequest={2} />);
    expect((await screen.findAllByText('new.ts')).length).toBeGreaterThan(0);
    await act(async () => late(answerOf(['old.ts'])));
    expect(screen.queryByText('old.ts')).toBeNull();
    expect(lastUrl().get('scope')).toBe('base');
  });

  it('tells a removed working tree, and does not say "no changes" of a cut diff', async () => {
    const gone = vi.fn();
    vi.mocked(callApiAt).mockResolvedValueOnce({ error: 'removed', code: 'worktree_gone' } as never);
    render(<DiffViewer serverName="local" path="/w" worktree onWorktreeProblem={gone} />);
    await waitFor(() => expect(gone).toHaveBeenCalled());
    vi.mocked(callApiAt).mockResolvedValue(answerOf([], true) as never);
    render(<DiffViewer serverName="local" path="/work" untracked />);
    await screen.findByText(i18n.t('git:diff.truncatedEmpty'));
    expect(screen.queryByText(i18n.t('git:diff.noChanges'))).toBeNull();
  });
});

describe('a removed and a new file of one path', () => {
  const entry = (status: 'D' | 'A', group: 'unstaged' | 'untracked') => ({ file: 'a.ts', status, additions: 0, deletions: 0, hunks: [], isBinary: false, group });
  const cards = () => [...document.querySelectorAll<HTMLElement>('[data-diff-file]')];
  const outlined = () => cards().map((card) => card.style.outline !== 'none' && card.style.outline !== '');

  beforeEach(() => {
    scrolled.mockClear();
    vi.mocked(callApiAt).mockReset();
    vi.mocked(callApiAt).mockResolvedValue({ baseBranch: 'main', headBranch: 'x', truncated: false, files: [entry('D', 'unstaged'), entry('A', 'untracked')] } as never);
  });

  it.each([[false, [true, false]], [true, [false, true]]])('goes to the one asked for (untracked: %s)', async (untracked, expected) => {
    render(<DiffViewer serverName="local" path="/work" initialFile="a.ts" initialUntracked={untracked} />);
    await waitFor(() => expect(scrolled).toHaveBeenCalled());
    expect(outlined()).toEqual(expected);
    expect(scrolled.mock.contexts.at(-1)).toBe(cards()[untracked ? 1 : 0]);
  });

  it('goes to the one whose row is pressed in the list', async () => {
    render(<DiffViewer serverName="local" path="/work" />);
    await waitFor(() => expect(cards()).toHaveLength(2));
    const rows = screen.getAllByRole('option');
    fireEvent.click(rows[0]);
    expect(outlined()).toEqual([true, false]);
    fireEvent.click(rows[1]);
    expect(outlined()).toEqual([false, true]);
    expect(scrolled.mock.contexts.at(-1)).toBe(cards()[1]);
  });
});
