// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationFireView } from '@azito/contract';
import i18n from '../../../i18n';
import { callApiWithStatus } from '../../../api/contractClient';
import { aFire, automation } from '../testAutomations';
import { AUTOMATION_RELOAD_MS } from '../useSeenReload';
import FireList from './FireList';
import { MAX_REREAD_PAGES, PAGE } from './useAutomationFires';

const mocks = vi.hoisted(() => ({
  openThread: vi.fn(), openActions: vi.fn(), requestOpen: vi.fn(), toast: vi.fn(), confirm: vi.fn(async (_asked: object) => true),
  updated: (_id: number): void => {},
}));
vi.mock('../../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../../hooks/useNotificationChannel', () => ({
  useNotificationChannel: (handlers: { onThreadUpdated?: (id: number) => void }) => { mocks.updated = handlers.onThreadUpdated!; },
}));
vi.mock('../../../hooks/useConfirm', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../../actions/useWaitingItems', () => ({ useActionStore: () => ({ requestOpen: mocks.requestOpen }) }));
vi.mock('../../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.openThread }));
vi.mock('../../frame/next/useOpenActions', () => ({ useOpenActions: () => mocks.openActions }));
vi.mock('../useGoToFix', () => ({ useGoToFix: () => vi.fn() }));
vi.mock('../trial/TrialDialog', () => ({
  default: ({ rerun, onClose }: { rerun: AutomationFireView; onClose: (started: AutomationFireView) => void }) => (
    <button type="button" onClick={() => onClose(aFire(9))}>again of {rerun.number}</button>
  ),
}));

/** The hub's fires, newest first; a read gives the page asked for. */
let fires: AutomationFireView[] = [];
let worktreesLeft = 0;
const calls = () => vi.mocked(callApiWithStatus).mock.calls as unknown as [string, { params: { fireId?: string }; query?: { limit: string; before?: string } }][];
const reads = () => calls().filter(([route]) => route === 'GET /api/automations/:id/fires').map(([, input]) => input.query!);

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.mocked(callApiWithStatus).mockImplementation(((route: string, input: { query: { limit: string; before?: string } }) => {
    if (route !== 'GET /api/automations/:id/fires') return Promise.resolve({ status: 200, body: {} });
    const { limit, before } = input.query;
    const older = fires.filter((fire) => before === undefined || fire.id < Number(before));
    const page = older.slice(0, Number(limit));
    return Promise.resolve({ status: 200, body: { fires: page, nextBefore: older.length > page.length ? page[page.length - 1].id : null, worktreesLeft } });
  }) as never);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); worktreesLeft = 0; });

async function mount(target = automation()) {
  const view = render(<FireList automation={target} isVisible open={vi.fn()} />);
  await act(async () => {});
  return view;
}
const click = (element: Element) => act(async () => { fireEvent.click(element); });
/** What a notice of the hub leads to. */
const notice = async (threadId = 7) => {
  act(() => mocks.updated(threadId));
  await act(() => vi.advanceTimersByTimeAsync(AUTOMATION_RELOAD_MS));
};
const row = (number: number) => screen.getByText(`#${number}`).closest('.fire-row') as HTMLElement;

describe('the fires of an automation', () => {
  it('says each fire with its issue, its reason and why no approval was needed', async () => {
    fires = [
      aFire(2, { state: 'failed', trigger: 'issue', reason: 'resources_timeout', childThread: 'archived', issue: { number: 8, title: 'Broken link', author: 'ann' }, unattendedAuthor: 'ann' }),
      aFire(1, { childThread: 'gone' }),
    ];
    await mount();
    for (const words of ['#8 Broken link', 'By ann', 'Failed', 'Issue', 'There was no room on the server', 'No approval: written by ann', 'The subthread is archived']) {
      expect(row(2)).toHaveTextContent(words);
    }
    expect(row(1)).toHaveTextContent('The subthread was deleted');
    expect(row(1).querySelector('button')).toBeNull();
  });

  it('says what became of the folder of a run that ended done, and how many folders are left', async () => {
    fires = [
      aFire(3, { worktree: { state: 'removed' } }),
      aFire(2, { worktree: { state: 'kept', code: 'partly_removed', detail: '/p/.worktrees/g2-9' } }),
      aFire(1, { outcome: 'stopped' }),
    ];
    worktreesLeft = 2;
    await mount();
    expect(row(3)).toHaveTextContent('The working folder was cleared away (no changes)');
    expect(row(2)).toHaveTextContent('delete the folder by hand, then run git worktree prune in the repository (/p/.worktrees/g2-9).');
    expect(row(1)).not.toHaveTextContent('folder');
    expect(screen.getByText(/Working folders left: 2/)).toBeInTheDocument();
  });

  it('says nothing of folders when none is left', async () => {
    fires = [aFire(1)];
    await mount();
    expect(screen.queryByText(/Working folders left/)).toBeNull();
  });

  it('adds no line to a row or above the rows while one is pressed', async () => {
    vi.useFakeTimers();
    fires = [aFire(2), aFire(1)];
    await mount();
    fireEvent.pointerDown(row(1).querySelector('button')!, { pointerType: 'touch' });
    fires = [aFire(2, { worktree: { state: 'removed' } }), aFire(1)];
    worktreesLeft = 1;
    await notice();
    expect(row(2)).not.toHaveTextContent('cleared away');
    expect(screen.queryByText(/Working folders left/)).toBeNull();
    fireEvent.pointerUp(window);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(row(2)).toHaveTextContent('cleared away');
    expect(screen.getByText(/Working folders left: 1/)).toBeInTheDocument();
  });

  it('reads one page of a thousand, and more when asked', async () => {
    fires = Array.from({ length: 1000 }, (_, index) => aFire(1000 - index));
    await mount();
    expect(screen.getAllByRole('listitem')).toHaveLength(PAGE);
    await click(screen.getByRole('button', { name: 'Load older runs' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(PAGE * 2);
    expect(reads()).toEqual([{ limit: '50' }, { limit: '50', before: '951' }]);
  });

  it('reads again no further than a few pages, and an older fire that has not ended by itself', async () => {
    fires = Array.from({ length: 250 }, (_, index) => aFire(250 - index, index === 249 ? { state: 'waiting_approval' } : {}));
    await mount();
    for (let page = 1; page < 5; page += 1) await click(screen.getByRole('button', { name: 'Load older runs' }));
    vi.useFakeTimers();
    vi.mocked(callApiWithStatus).mockClear();
    fires = fires.map((fire) => (fire.id === 1 ? { ...fire, state: 'cancelled' } : fire));
    await notice();
    expect(reads()).toEqual([
      { limit: '50' }, { limit: '50', before: '201' }, { limit: '50', before: '151' }, { limit: '1', before: '2' },
    ]);
    expect(reads()).toHaveLength(MAX_REREAD_PAGES + 1);
    expect(row(1)).toHaveTextContent('Cancelled');
  }, 30_000);

  it('reads again on a notice of its thread or of a subthread, once for many, and not for another thread', async () => {
    fires = [aFire(1, { state: 'started', childThreadId: 40 })];
    await mount();
    vi.useFakeTimers();
    vi.mocked(callApiWithStatus).mockClear();
    await notice(99);
    expect(reads()).toHaveLength(0);
    act(() => { mocks.updated(7); mocks.updated(40); });
    await notice(40);
    expect(reads()).toHaveLength(1);
  });

  it('refuses a click that lands on another row than the one pressed', async () => {
    fires = [aFire(2), aFire(1)];
    await mount();
    vi.useFakeTimers();
    const pressed = row(2).querySelector('button')!;
    fireEvent.pointerDown(pressed, { pointerId: 1, isPrimary: true });
    fires = [aFire(3), ...fires];
    await notice();
    // Nothing is added while it is pressed: that there is something new is said over the list.
    expect(screen.getAllByRole('listitem').map((item) => item.getAttribute('data-fire'))).toEqual(['2', '1']);
    expect(screen.getByRole('button', { name: 'There are new runs' })).toBeTruthy();
    await click(row(1).querySelector('button')!);
    expect(mocks.openThread).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalled();
  });

  it('opens the action of a fire that still waits, and its subthread where it started meanwhile', async () => {
    fires = [aFire(1, { state: 'waiting_approval', childThreadId: null, childThread: null })];
    await mount();
    await click(row(1).querySelector('button')!);
    expect(mocks.requestOpen).toHaveBeenCalledWith({ source: 'automation_fire', id: '1' }, 7);
    expect(mocks.openActions).toHaveBeenCalledWith({ threadId: 7 });

    mocks.openActions.mockClear();
    fires = [aFire(1, { state: 'started', childThreadId: 55 })];
    await click(row(1).querySelector('button')!);
    expect(mocks.openActions).not.toHaveBeenCalled();
    expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 55, focus: true, showRun: 201 });
  });

  it('says the state changed where a fire that waited is over and has nowhere to go', async () => {
    fires = [aFire(1, { state: 'waiting_approval', childThreadId: null, childThread: null })];
    await mount();
    fires = [aFire(1, { state: 'cancelled', childThreadId: null, childThread: null })];
    await click(row(1).querySelector('button')!);
    expect(mocks.toast).toHaveBeenCalledWith('The state changed. Press again', { error: true });
    expect(row(1)).toHaveTextContent('Cancelled');
  });

  it('folds skipped fires in a row, and calls off one with no run or stops one at work only when confirmed', async () => {
    const skip = { state: 'skipped', childThreadId: null, childThread: null } as const;
    fires = [aFire(4, { state: 'started' }), aFire(3, skip), aFire(2, skip), aFire(1, { state: 'reserved' })];
    await mount();
    await click(screen.getByRole('button', { name: /Skipped 2 runs/ }));
    expect(row(3)).toHaveTextContent('Skipped');
    mocks.confirm.mockResolvedValueOnce(false);
    await click(screen.getByRole('button', { name: 'Stop' }));
    expect(calls().some(([route]) => route.endsWith('/cancel'))).toBe(false);
    await click(screen.getByRole('button', { name: 'Cancel run' }));
    expect(calls().find(([route]) => route.endsWith('/cancel'))![1].params.fireId).toBe('1');
  });

  it('folds nothing anew while pressed, and shows what came at the top when asked', async () => {
    const skip = { state: 'skipped', childThreadId: null, childThread: null } as const;
    fires = [aFire(2, { state: 'reserved' }), aFire(1, skip)];
    await mount();
    vi.useFakeTimers();
    fireEvent.pointerDown(row(1), { pointerId: 1, isPrimary: true });
    fires = [aFire(3), aFire(2, skip), aFire(1, skip)];
    await notice();
    expect(screen.queryByRole('button', { name: /Skipped 2 runs/ })).toBeNull();
    expect(row(2)).toHaveTextContent('Skipped');
    const arrived = screen.getByRole('button', { name: 'There are new runs' });
    fireEvent.pointerDown(arrived, { pointerId: 2, isPrimary: true });
    await click(arrived);
    expect(screen.getAllByRole('listitem')[0].getAttribute('data-fire')).toBe('3');
  });

  it('lets go of what it held where so much came that none of it is read any more', async () => {
    fires = [aFire(2), aFire(1)];
    await mount();
    vi.useFakeTimers();
    fireEvent.pointerDown(row(2), { pointerId: 1, isPrimary: true });
    fires = Array.from({ length: 202 }, (_, index) => aFire(202 - index));
    await notice();
    expect(screen.queryByText('No runs yet')).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(PAGE * MAX_REREAD_PAGES);
    expect(screen.queryByRole('button', { name: 'There are new runs' })).toBeNull();
  }, 30_000);

  it('asks again where the fire started while the person was asked to cancel it', async () => {
    fires = [aFire(1, { state: 'reserved' })];
    await mount();
    const started = aFire(1, { state: 'started' });
    vi.mocked(callApiWithStatus).mockImplementation((async (route: string, input: { query: { state?: string } }) => {
      if (!route.endsWith('/cancel')) return { status: 200, body: { fires: [started], nextBefore: null } };
      return input.query.state === 'started'
        ? { status: 200, body: { fire: started } }
        : { status: 409, body: { error: 'x', code: 'fire_changed', fire: started } };
    }) as never);
    await click(screen.getByRole('button', { name: 'Cancel run' }));
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
    expect(mocks.confirm.mock.calls[1]).toMatchObject([{ title: 'Stop #1?', message: expect.stringContaining('The state changed') }]);
    const sent = calls().filter(([route]) => route.endsWith('/cancel')).map(([, input]) => (input as { query?: unknown }).query);
    expect(sent).toEqual([{ state: 'reserved' }, { state: 'started' }]);
  });

  it('reads an old ended fire again when its subthread changes, many at once', async () => {
    fires = Array.from({ length: 250 }, (_, index) => aFire(250 - index));
    await mount();
    for (let page = 1; page < 5; page += 1) await click(screen.getByRole('button', { name: 'Load older runs' }));
    vi.useFakeTimers();
    vi.mocked(callApiWithStatus).mockClear();
    fires = fires.map((fire) => (fire.id <= 2 ? { ...fire, childThread: 'archived' } : fire));
    act(() => { mocks.updated(101); mocks.updated(102); });
    await notice(101);
    expect(reads()).toEqual([{ limit: '50' }, { limit: '100', before: '3' }]);
    expect(row(1)).toHaveTextContent('The subthread is archived');
    expect(row(2)).toHaveTextContent('The subthread is archived');
  }, 30_000);

  it('opens a finished run on its run, and offers no way where no run was made', async () => {
    fires = [aFire(2), aFire(1, { state: 'failed', runId: null })];
    await mount();
    await click(row(2).querySelector('button')!);
    expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 102, focus: true, showRun: 202 });
    expect(row(1).querySelector('button.fire-row-main')).toBeNull();
  });

  it('shows the run the person started from the list, though the keyboard holds it', async () => {
    fires = [aFire(1, { state: 'failed', issue: { number: 8, title: 'x', author: null } })];
    await mount(automation({ target: { kind: 'issues', repositoryId: 2, labels: [], allowedAuthors: [] } }));
    const again = screen.getByRole('button', { name: 'Run again' });
    await click(again);
    const done = screen.getByRole('button', { name: 'again of 1' });
    // The dialog has the keyboard, and the list is let go; it is held again once the dialog is closed, before the new
    // fire has been read.
    await click(done);
    act(() => screen.getByRole('button', { name: 'Run again' }).focus());
    fires = [aFire(9), ...fires];
    vi.useFakeTimers();
    await notice();
    expect(screen.getAllByRole('listitem').map((item) => item.getAttribute('data-fire'))).toEqual(['9', '1']);
    expect(screen.queryByRole('button', { name: 'There are new runs' })).toBeNull();
  });

  it('runs an ended fire of an issue again through the trial', async () => {
    fires = [aFire(1, { state: 'failed', trigger: 'issue', issue: { number: 8, title: 'x', author: null } })];
    await mount(automation({ target: { kind: 'issues', repositoryId: 2, labels: [], allowedAuthors: [] } }));
    await click(screen.getByRole('button', { name: 'Run again' }));
    expect(screen.getByText('again of 1')).toBeTruthy();
  });
});
