// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { callApiWithStatus } from '../../../api/contractClient';
import { ThreadActivityContext, type ActivityHost } from '../activity/threadActivityContext';
import WorkflowRunTab from './WorkflowRunTab';

const mocks = vi.hoisted(() => ({ readOnly: false, toast: vi.fn(), openActions: vi.fn(), requestOpen: vi.fn(), notify: [] as Array<(id: number) => void> }));
vi.mock('../../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../../hooks/useNotificationChannel', () => ({
  useNotificationChannel: (handlers: { onThreadUpdated?: (id: number) => void }) => { if (handlers.onThreadUpdated) mocks.notify.push(handlers.onThreadUpdated); },
}));
vi.mock('../../../hooks/useChatSessions', () => ({ useChatSessions: () => [] }));
vi.mock('../../../hooks/useAuthSelf', () => ({ useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../../actions/useWaitingItems', () => ({ useActionStore: () => ({ requestOpen: mocks.requestOpen }) }));
vi.mock('../../frame/next/useOpenActions', () => ({ useOpenActions: () => mocks.openActions }));

/** A reason given here is the hub's own, unless its parts say otherwise. */
const partner = (rowId: number, more: { reason?: string; [field: string]: unknown } = {}) => ({
  rowId, name: null, state: 'running', reason: null, reasonParts: more.reason ? [{ hub: more.reason, agent: null }] : [], summary: null, choice: null,
  pushCheck: null, sessionId: 40 + rowId, sessionNumber: rowId, ...more,
});
const step = (id: string, more: object = {}) => ({ id, label: id, kind: 'agent', after: [], status: 'running', attempt: 1, waitingItem: null, partners: [partner(1)], ...more });
const progress = (steps: object[], more: object = {}) => ({
  runId: 9, number: 2, status: 'running', stoppedByPerson: false, nothingMerged: false, active: true, stopping: false, unstopped: false, held: false, workflowLabel: 'Flow', request: 'Do it',
  worktreePath: '/p/.worktrees/g2-612', branch: 'task/g2-612', startedAt: '2026-12-31 00:00:00', endedAt: null, steps, ...more,
});

let detail: object;
let stop: () => Promise<{ status: number; body: unknown }>;
const open = vi.fn();
const host = { threadId: 612, detail: { data: { projectId: 1, subthreads: [] } }, open } as unknown as ActivityHost;

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.useFakeTimers();
  mocks.readOnly = false;
  mocks.notify.length = 0;
  detail = progress([step('plan', { status: 'confirm', waitingItem: { source: 'run_step', id: '1' } })]);
  stop = async () => ({ status: 200, body: { ok: true } });
  vi.mocked(callApiWithStatus).mockImplementation((async (route: string) => {
    if (route === 'GET /api/tasks/:id/runs') return { status: 200, body: [{ id: 9, number: 2, engine: 'steps', startedAt: '2026-12-31 00:00:00' }] };
    if (route === 'GET /api/threads/:id/workflow-runs/:runId') return { status: 200, body: detail };
    return stop();
  }) as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function mount() {
  render(<ThreadActivityContext.Provider value={host}><WorkflowRunTab isVisible onSelectRun={() => {}} /></ThreadActivityContext.Provider>);
  for (let i = 0; i < 4; i++) await wait();
}
const click = async (name: string | RegExp) => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  await wait();
};

it('shows where the run stands and opens the item that waits', async () => {
  await mount();
  expect(screen.getByText('Needs you', { selector: 'span' })).toBeInTheDocument();
  await click('Open the confirmation');
  expect(mocks.requestOpen).toHaveBeenCalledWith({ source: 'run_step', id: '1' }, 612);
  expect(mocks.openActions).toHaveBeenCalledWith({ threadId: 612 });
  await click(/Conversation W-1/);
  expect(open).toHaveBeenCalledWith('chat', { projectId: 1, sessionId: 41 });
});

it.each([
  [true, 'Stopped'],
  [false, 'Ended (stopped or failed)'],
])('says of a run that is over whether a person stopped it (%s)', async (stoppedByPerson, said) => {
  detail = progress([step('plan', { status: 'stopped', partners: [partner(1, { state: 'cancelled' })] })], { active: false, status: 'failed', stoppedByPerson });
  await mount();
  expect(screen.getByRole('status').textContent).toBe(said);
});

it('says that it is stopping, and waits for the same stop when pressed again', async () => {
  let answer!: (value: { status: number; body: unknown }) => void;
  stop = () => new Promise((resolve) => { answer = resolve; });
  await mount();
  await click('Stop');
  await click('Stopping');
  const stops = vi.mocked(callApiWithStatus).mock.calls.filter(([route]) => route.endsWith('/stop'));
  expect(stops).toHaveLength(2);
  await act(async () => { answer({ status: 409, body: { error: 'plan W-1', code: 'steps_still_running' } }); });
  await wait();
  expect(screen.getByText(/not known to have stopped.*\(W-1\)/)).toBeInTheDocument();
  // Only what it is about: the hub's own sentence is not put under it.
  expect(screen.queryByText(/plan W-1/)).toBeNull();
});

it('does not say that a run is over while it is being stopped or not known to have stopped', async () => {
  detail = progress([step('plan', { status: 'stopped', partners: [partner(1, { state: 'cancelled', reason: 'stopped_by_user' })] })], { active: false, status: 'failed', stopping: true });
  await mount();
  expect(screen.getByRole('status')).toHaveTextContent('Stopping');
  expect(screen.queryByText(/Ended/)).toBeNull();
  expect(screen.getByText('Stopped by you.')).toBeInTheDocument();
  expect(screen.queryByText('stopped_by_user')).toBeNull();
});

it('offers a read-only device no stop', async () => {
  mocks.readOnly = true;
  await mount();
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
});

it('does not open another conversation when a step grows between the press and the click', async () => {
  await mount();
  const first = screen.getByRole('button', { name: /Conversation W-1/ });
  fireEvent.pointerDown(first, { pointerId: 1, isPrimary: true });
  detail = progress([step('plan', { partners: [partner(2), partner(1)] })]);
  await act(async () => { for (const notify of mocks.notify) notify(612); });
  await wait(1_000);
  await wait();
  // What is being pressed stays where it was.
  expect(screen.queryByRole('button', { name: /Conversation W-2/ })).toBeNull();
  fireEvent.pointerUp(first, { pointerId: 1, isPrimary: true });
  await wait(400);
  const second = screen.getByRole('button', { name: /Conversation W-2/ });
  // A click that comes to another button than the one pressed is refused.
  fireEvent.pointerDown(screen.getByRole('button', { name: /Conversation W-1/ }), { pointerId: 2, isPrimary: true });
  await act(async () => { fireEvent.click(second); });
  expect(open).not.toHaveBeenCalled();
});

it('says that a push is being checked only while the step runs, and what was left unchecked after it', async () => {
  detail = progress([step('push', { partners: [partner(1, { pushCheck: 'checking' })] })]);
  await mount();
  expect(screen.getByText('Checking the push')).toHaveAttribute('aria-live', 'polite');
  for (const [more, said] of [
    [{ state: 'done', pushCheck: 'pr_not_checked' }, 'The pull request was not checked'],
    [{ state: 'done', pushCheck: 'accepted_unchecked' }, 'Counted as done without a check'],
    [{ state: 'cancelled', pushCheck: 'checking' }, null],
  ] as const) {
    detail = progress([step('push', { partners: [partner(1, more)] })]);
    await act(async () => { for (const notify of mocks.notify) notify(612); });
    await wait(1_000);
    await wait();
    expect(screen.queryByText('Checking the push')).toBeNull();
    if (said) expect(screen.getByText(said)).toBeInTheDocument();
  }
});

it('says at the head that the PR that was there goes into another branch than was shown, and quotes no code for it', async () => {
  detail = progress([step('push', { status: 'done', partners: [partner(1, { state: 'done', reason: 'pr_other_base: 3 main release', pushCheck: 'verified' })] })], { status: 'review', active: false });
  await mount();
  expect(screen.getByText('PR #3 goes into main (the check showed release). Its target was not changed.')).toBeInTheDocument();
  expect(screen.queryByText(/pr_other_base/)).toBeNull();
});

it('tells of a newer run without turning to it', async () => {
  vi.mocked(callApiWithStatus).mockImplementation((async (route: string) => {
    if (route === 'GET /api/tasks/:id/runs') {
      return { status: 200, body: [9, 10].map((id) => ({ id, number: id - 7, engine: 'steps', startedAt: '2026-12-31 00:00:00' })) };
    }
    return { status: 200, body: detail };
  }) as never);
  const onSelectRun = vi.fn();
  render(<ThreadActivityContext.Provider value={host}><WorkflowRunTab runId={9} isVisible onSelectRun={onSelectRun} /></ThreadActivityContext.Provider>);
  for (let i = 0; i < 4; i++) await wait();
  expect(screen.getByRole('region', { name: 'Run #2' })).toBeInTheDocument();
  expect(screen.getByText('A newer run, #3, is there.')).toBeInTheDocument();
  expect(onSelectRun).not.toHaveBeenCalled();
  await click('Show it');
  expect(onSelectRun).toHaveBeenCalledWith(10);
});

it.each([
  ['a button that came to where another was pressed', 'plan'],
  ['where nothing is, what was pressed having moved', null],
])('does what was pressed when the click comes to %s', async (_what, landsOn) => {
  detail = progress([
    step('plan', { status: 'confirm', waitingItem: { source: 'run_step', id: '1' }, partners: [] }),
    step('work', { status: 'confirm', waitingItem: { source: 'run_step', id: '2' }, partners: [] }),
  ]);
  await mount();
  const [first, second] = screen.getAllByRole('button', { name: 'Open the confirmation' });
  await act(async () => {
    // jsdom has no `PointerEvent`: a mouse event of the name carries where it was.
    fireEvent(second, new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
    fireEvent(second, new MouseEvent('pointerup', { bubbles: true }));
    // What is above has grown: the pressed button is lower than it was.
    second.getBoundingClientRect = () => ({ top: 60, left: 0 }) as DOMRect;
    fireEvent.click(landsOn === null ? screen.getByRole('region') : first);
  });
  expect(mocks.requestOpen.mock.calls).toEqual([[{ source: 'run_step', id: '2' }, 612]]);
});

it('does not stop the run by a press that began elsewhere, and does nothing of one that became a scroll', async () => {
  await mount();
  const answer = screen.getByRole('button', { name: 'Open the confirmation' });
  await act(async () => {
    fireEvent(screen.getByRole('region'), new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
    // ("Stopping" where an earlier test's stop is still waited for.)
    fireEvent.click(screen.getByRole('button', { name: /^Stop/ }));
    // Taken over for scrolling: no click of it is to come, and a later one is not held to it.
    fireEvent(answer, new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
    fireEvent(answer, new MouseEvent('pointercancel', { bubbles: true }));
  });
  expect(vi.mocked(callApiWithStatus).mock.calls.filter(([route]) => route.endsWith('/stop'))).toEqual([]);
  expect(mocks.requestOpen).not.toHaveBeenCalled();
});

it('says an agent’s words are an agent’s, whatever they read as', async () => {
  const said = ['stopped_by_user', 'pr_other_base: 3 main release'];
  detail = progress([step('plan', { status: 'failed', partners: said.map((agent, at) => partner(at + 1, {
    state: 'failed', reason: agent, reasonParts: [{ hub: null, agent }],
  })) })]);
  await mount();
  expect(screen.getAllByText('Written by an agent. The hub has not checked it')).toHaveLength(2);
  for (const agent of said) expect(screen.getByText(agent)).toBeInTheDocument();
  // Nothing is said in the hub's words, at the head or on the step.
  expect(screen.queryByText(/goes into|Stopped by/)).toBeNull();
});

it('opens the run that was offered as the press began, not one that has started since', async () => {
  let ids = [9, 10];
  vi.mocked(callApiWithStatus).mockImplementation((async (route: string) => {
    if (route === 'GET /api/tasks/:id/runs') {
      return { status: 200, body: ids.map((id) => ({ id, number: id - 7, engine: 'steps', startedAt: '2026-12-31 00:00:00' })) };
    }
    return { status: 200, body: detail };
  }) as never);
  const onSelectRun = vi.fn();
  render(<ThreadActivityContext.Provider value={host}><WorkflowRunTab runId={9} isVisible onSelectRun={onSelectRun} /></ThreadActivityContext.Provider>);
  for (let i = 0; i < 4; i++) await wait();
  const offer = screen.getByRole('button', { name: 'Show it' });
  fireEvent(offer, new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
  ids = [9, 10, 11];
  await act(async () => { mocks.notify.forEach((notify) => notify(612)); });
  for (let i = 0; i < 4; i++) await wait(2_000);
  expect(screen.getByText('A newer run, #4, is there.')).toBeInTheDocument();
  fireEvent(offer, new MouseEvent('pointerup', { bubbles: true }));
  fireEvent.click(offer);
  expect(onSelectRun.mock.calls).toEqual([[10]]);
});
