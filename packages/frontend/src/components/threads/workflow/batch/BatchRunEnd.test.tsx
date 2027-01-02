// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkflowRunProgress } from '@azito/contract';
import i18n from '../../../../i18n';
import type { ActivityHost } from '../../activity/threadActivityContext';
import BatchRunEnd from './BatchRunEnd';

vi.mock('../../../../hooks/useAuthSelf', () => ({ useIsReadOnly: () => false }));
vi.mock('../WorkflowStartDialog', () => ({ default: ({ initial }: { initial: object }) => <p>{JSON.stringify(initial)}</p> }));

const host = { threadId: 5, detail: { data: { id: 5, archivedAt: null, subthreads: [] } } } as unknown as ActivityHost;
const run = (more: Partial<WorkflowRunProgress> = {}) => ({
  runId: 2, status: 'review', active: false, workflowName: 'batch', prUrl: null, steps: [{ items: [], partners: [{ sessionId: 41 }] }], ...more,
}) as unknown as WorkflowRunProgress;
const selectRun = vi.fn();

beforeEach(async () => { await i18n.changeLanguage('en'); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const mount = (shown: WorkflowRunProgress, resumedBy: number | null = null) => {
  render(<BatchRunEnd host={host} run={shown} resumedBy={resumedBy} onSelectRun={selectRun} />);
};

it('links the pull request recorded on the run, and none where the hub found none', () => {
  mount(run({ prUrl: 'https://example.test/pull/1' }));
  expect(screen.getByRole('link', { name: 'Open the PR' })).toHaveAttribute('href', 'https://example.test/pull/1');
  expect(screen.queryByRole('button', { name: 'Go on from here' })).toBeNull();
  cleanup();
  mount(run());
  expect(screen.queryByRole('link')).toBeNull();
});

it('offers to go on from a run that did not finish, with its workflow and worktree chosen', async () => {
  const items = [{ state: 'skipped', threadId: 2, after: [1] }];
  mount(run({ status: 'failed', request: 'Carry them out', defaultProfile: 'std', steps: [{ items, partners: [] }] } as never));
  await act(async () => { screen.getByRole('button', { name: 'Go on from here' }).click(); });
  expect(JSON.parse(screen.getByText(/"workflow":"batch"/).textContent!))
    .toEqual({ workflow: 'batch', workspace: 'continue', request: 'Carry them out', profile: 'std', items });
});

it('leads to the run that already went on, instead of going on again', () => {
  mount(run({ status: 'failed' }), 3);
  expect(screen.queryByRole('button', { name: 'Go on from here' })).toBeNull();
  screen.getByRole('button', { name: 'Open the run that went on' }).click();
  expect(selectRun).toHaveBeenCalledWith(3);
});

it('says of a run that took nothing in why it went no further, and offers to go on from it', () => {
  mount(run({ nothingMerged: true }));
  expect(screen.getByText(/nothing to take in/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Go on from here' })).toBeInTheDocument();
});

it('offers to go on from a finished run that skipped a sub-thread, and none from one that took all in', () => {
  const ran = (state: string) => run({ steps: [{ items: [{ state: 'done', threadId: 1, after: [] }, { state, threadId: 2, after: [] }], partners: [] }] } as never);
  mount(ran('skipped'));
  expect(screen.getByRole('button', { name: 'Go on from here' })).toBeInTheDocument();
  cleanup();
  mount(ran('done'));
  expect(screen.queryByRole('button', { name: 'Go on from here' })).toBeNull();
});
