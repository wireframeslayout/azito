// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkflowRunProgress } from '@azito/contract';
import i18n from '../../../../i18n';
import { callApiWithStatus } from '../../../../api/contractClient';
import type { ActivityHost } from '../../activity/threadActivityContext';
import BatchRunEnd from './BatchRunEnd';

vi.mock('../../../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../../../../hooks/useChatSessions', () => ({ useChatSessions: () => [] }));
vi.mock('../../../../hooks/useAuthSelf', () => ({ useIsReadOnly: () => false }));
vi.mock('../WorkflowStartDialog', () => ({ default: ({ initial }: { initial: object }) => <p>{JSON.stringify(initial)}</p> }));

const host = { threadId: 5, detail: { data: { id: 5, archivedAt: null, subthreads: [] } } } as unknown as ActivityHost;
const run = (more: Partial<WorkflowRunProgress> = {}) => ({
  runId: 2, status: 'review', active: false, workflowName: 'batch', steps: [{ items: [], partners: [{ sessionId: 41 }] }], ...more,
}) as unknown as WorkflowRunProgress;
const reference = (id: number, createdBy: { kind: string; id: number | null }) => ({
  id, kind: 'pull_request', createdBy, target: { url: `https://example.test/pull/${id}`, ref: `#${id}` },
});

let references: object[];
beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.mocked(callApiWithStatus).mockImplementation((async () => ({ status: 200, body: references })) as never);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const mount = async (shown: WorkflowRunProgress) => {
  render(<BatchRunEnd host={host} run={shown} isVisible />);
  await act(async () => {});
};

it('links the pull request a conversation of this run made, and no other', async () => {
  references = [
    reference(1, { kind: 'session', id: 41 }), reference(2, { kind: 'session', id: 7 }), reference(3, { kind: 'operator', id: null }),
  ];
  await mount(run());
  expect(screen.getByRole('link', { name: 'Open the PR' })).toHaveAttribute('href', 'https://example.test/pull/1');
  expect(screen.queryByRole('button', { name: 'Go on from here' })).toBeNull();
});

it('offers to go on from a run that did not finish, with its workflow and worktree chosen', async () => {
  references = [];
  await mount(run({ status: 'failed' }));
  expect(screen.queryByRole('link')).toBeNull();
  await act(async () => { screen.getByRole('button', { name: 'Go on from here' }).click(); });
  expect(screen.getByText('{"workflow":"batch","workspace":"continue"}')).toBeInTheDocument();
});
