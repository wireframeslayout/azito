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
  openThread: vi.fn(), openActions: vi.fn(), requestOpen: vi.fn(), toast: vi.fn(), confirm: vi.fn(async () => true),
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
vi.mock('../trial/TrialDialog', () => ({ default: ({ rerun }: { rerun: AutomationFireView }) => <p>again of {rerun.number}</p> }));

/** The hub's fires, newest first; a read gives the page asked for. */
let fires: AutomationFireView[] = [];
const calls = () => vi.mocked(callApiWithStatus).mock.calls as unknown as [string, { params: { fireId?: string }; query?: { limit: string; before?: string } }][];
const reads = () => calls().filter(([route]) => route === 'GET /api/automations/:id/fires').map(([, input]) => input.query!);

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.mocked(callApiWithStatus).mockImplementation(((route: string, input: { query: { limit: string; before?: string } }) => {
    if (route !== 'GET /api/automations/:id/fires') return Promise.resolve({ status: 200, body: {} });
    const { limit, before } = input.query;
    const older = fires.filter((fire) => before === undefined || fire.id < Number(before));
    const page = older.slice(0, Number(limit));
    return Promise.resolve({ status: 200, body: { fires: page, nextBefore: older.length > page.length ? page[page.length - 1].id : null } });
  }) as never);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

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
    // The pressed row has not moved: what is new waits below.
    expect(screen.getAllByRole('listitem').map((item) => item.getAttribute('data-fire'))).toEqual(['2', '1', '3']);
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
    expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 55, focus: true });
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

  it('runs an ended fire of an issue again through the trial', async () => {
    fires = [aFire(1, { state: 'failed', trigger: 'issue', issue: { number: 8, title: 'x', author: null } })];
    await mount(automation({ target: { kind: 'issues', repositoryId: 2, labels: [], allowedAuthors: [] } }));
    await click(screen.getByRole('button', { name: 'Run again' }));
    expect(screen.getByText('again of 1')).toBeTruthy();
  });
});
