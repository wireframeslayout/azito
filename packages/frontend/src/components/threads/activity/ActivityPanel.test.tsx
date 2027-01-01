// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { callApiWithStatus } from '../../../api/contractClient';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import { panelDomId } from '../../frame/next/tabs/domIds';
import type { NotificationHandlers } from '../../../hooks/useNotificationChannel';
import { REST_MS } from '../../../hooks/useRestingHold';
import { aThread } from '../testThreads';
import type { ThreadDetail } from '../threadTypes';
import ActivityButton from './ActivityButton';
import ActivityPanel from './ActivityPanel';
import { LOADING_DELAY_MS } from './ActivitySection';
import { SLOW_CHANGES_MS } from './ChangesSection';
import { COLLAPSED_KEY } from './collapsedStorage';
import { CHANGES_GAP_MS, MIN_READ_GAP_MS } from './useThreadActivity';
import type { ActivityHost } from './threadActivityContext';

const mocks = vi.hoisted(() => ({
  notify: {} as NotificationHandlers,
  mobile: false,
  openThread: vi.fn(),
  openActions: vi.fn(),
  openTask: vi.fn(),
}));

vi.mock('../../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../../hooks/useNotificationChannel', async () => {
  const { useEffect, useId } = await import('react');
  const listeners = new Map<string, NotificationHandlers>();
  const each = (name: keyof NotificationHandlers) => (...args: unknown[]) => {
    for (const handlers of listeners.values()) (handlers[name] as ((...given: unknown[]) => void) | undefined)?.(...args);
  };
  return {
    useNotificationChannel: (handlers: NotificationHandlers) => {
      const id = useId();
      listeners.set(id, handlers);
      useEffect(() => () => { listeners.delete(id); }, [id]);
      mocks.notify = new Proxy({}, { get: (_, name) => each(name as keyof NotificationHandlers) }) as NotificationHandlers;
    },
  };
});
vi.mock('../../../hooks/useChatSessions', () => ({ useChatSessions: () => [] }));
vi.mock('../../../hooks/useAgentActivity', () => ({ useAgentActivity: () => ({ entries: new Map(), finishedEntries: [] }) }));
vi.mock('../../../hooks/useWorkspaceCatalog', () => ({ useWorkspaceCatalog: () => ({ allProjects: [{ id: 1, name: 'alpha' }], allTasks: [] }) }));
vi.mock('../../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openTerminal: vi.fn() }) }));
vi.mock('../../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ onOpenTask: mocks.openTask }) }));
vi.mock('../../../hooks/useServerPath', () => ({ useServerPathApi: () => () => null }));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => mocks.mobile }));
vi.mock('../../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.openThread }));
vi.mock('../../frame/next/useOpenActions', () => ({ useOpenActions: () => mocks.openActions }));

type Answer = { status: number; body: unknown };
const ROUTES = {
  artifacts: 'GET /api/threads/:id/artifacts',
  references: 'GET /api/threads/:id/references',
  note: 'GET /api/threads/:id/note',
  changes: 'GET /api/threads/:id/changes',
  activity: 'GET /api/threads/:id/activity',
  runs: 'GET /api/tasks/:id/runs',
} as const;
type Name = keyof typeof ROUTES;
const ok = (body: unknown): Answer => ({ status: 200, body });
const EMPTY: Record<Name, Answer> = {
  artifacts: ok({ artifacts: [], total: 0 }),
  references: ok([]),
  note: ok({ body: '', version: 0, updatedBy: null, updatedAt: null }),
  changes: ok({ places: [], omitted: 0 }),
  activity: ok({ events: [], next: null }),
  runs: ok([]),
};
let answers: Record<Name, Answer | Promise<Answer>>;
const nameOf = (route: string) => (Object.keys(ROUTES) as Name[]).find((name) => ROUTES[name] === route)!;
const requests = (name: Name) => vi.mocked(callApiWithStatus).mock.calls.filter(([route]) => route === ROUTES[name]).length;

const open = vi.fn();
const detail = {
  ...aThread(612), parent: null, subthreads: [], conversationList: [], hasAutomation: false, doneFireSubthreads: 0,
} as ThreadDetail;
const host = (threadId = 612): ActivityHost => ({
  threadId,
  detail: { data: detail, error: null, loading: false, dataSeq: 1, refresh: () => 2 },
  open: open as ActivityHost['open'],
  canOpen: () => true,
  panelId: (kind) => `panel-${kind}`,
  selectConversation: vi.fn(),
});

const panel = (props: { isVisible?: boolean; threadId?: number } = {}) => (
  <ActivityPanel key={props.threadId ?? 612} host={host(props.threadId)} isVisible={props.isVisible ?? true} variant="tab" onOpened={() => {}} />
);
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const later = (ms: number = MIN_READ_GAP_MS) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** A notice, and the time the read it asks for waits. */
const notified = async (notice: () => void) => {
  await act(async () => notice());
  await later();
};
const mount = async () => {
  const view = render(panel());
  await settle();
  return view;
};
const section = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) }).closest('section')!;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await i18n.changeLanguage('en');
  localStorage.clear();
  answers = { ...EMPTY };
  mocks.mobile = false;
  open.mockClear();
  mocks.openThread.mockClear();
  vi.mocked(callApiWithStatus).mockReset().mockImplementation(async (route) => answers[nameOf(route)] as never);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the activity panel', () => {
  it('lists the workflow runs, not the Unit ones, and opens the pressed one in its tab', async () => {
    const run = (id: number, engine: string) => ({ id, number: id, engine, startedAt: '2026-12-31 00:00:00' });
    answers.runs = ok([run(1, 'legacy'), run(2, 'steps'), run(3, 'steps')]);
    await mount();
    const rows = within(section('Workflow')).getAllByRole('button', { name: /^#/ });
    expect(rows.map((row) => row.textContent!.split(' ')[0])).toEqual(['#3', '#2']);
    await act(async () => { fireEvent.click(rows[1]); });
    expect(open).toHaveBeenCalledWith('workflow', { threadId: 612, runId: 2 });
  });

  it.each([
    ['a person stopped it', 'failed', true, 'Run ended: Stopped'],
    ['the hub ended it', 'failed', false, 'Run ended: Failed'],
    ['it finished', 'review', false, 'Run ended: Review'],
  ])('says in the history how a run ended: %s', async (_name, status, stoppedByPerson, said) => {
    answers.activity = ok({
      events: [{ id: 'run_ended:2', cursor: 'c', at: '2027-01-01T00:00:00.000Z', kind: 'run_ended', runId: 2, number: 2, status, endReason: null, stoppedByPerson }],
      next: null,
    });
    await mount();
    expect(section('History')).toHaveTextContent(said);
  });

  it('says what is said of each empty section', async () => {
    await mount();
    expect(section('Made')).toHaveTextContent('None');
    expect(section('References and note')).toHaveTextContent('URLs and files added to a chat appear here');
    expect(section('Changed files')).toHaveTextContent('No changes');
    expect(section('In progress')).toHaveTextContent('None');
    expect(section('History')).toHaveTextContent('None');
  });

  it('shows the newest five that were made, then all of them; a kind it does not know is skipped', async () => {
    const made = Array.from({ length: 7 }, (_, n) => ({
      kind: 'pull_request', threadId: 612, referenceId: n, url: `https://example.com/o/r/pull/${n}`, ref: `o/r#${n}`, title: `PR ${n}`, at: '2027-01-01T00:00:00Z',
    }));
    answers.artifacts = ok({ artifacts: [{ kind: 'hologram' }, ...made], total: 8 });
    await mount();
    expect(screen.getAllByRole('link')).toHaveLength(5);
    expect(screen.getByRole('link', { name: /PR 0/ })).toHaveAttribute('target', '_blank');
    fireEvent.click(within(section('Made')).getByRole('button', { name: 'Show all' }));
    expect(screen.getAllByRole('link')).toHaveLength(7);
  });

  it('makes no link of an address that is not on the web', async () => {
    answers.artifacts = ok({ artifacts: [{ kind: 'pull_request', threadId: 612, referenceId: 1, url: 'javascript:alert(1)', ref: 'o/r#1', title: 'bad', at: '2027-01-01T00:00:00Z' }], total: 1 });
    await mount();
    expect(screen.queryByRole('link')).toBeNull();
    expect(section('Made')).toHaveTextContent('There is no URL to open');
  });

  it('opens a storage file in the thread tabs and says why a note cannot be opened', async () => {
    answers.artifacts = ok({
      artifacts: [{
        kind: 'reference', threadId: 612, at: '2027-01-01T00:00:00Z',
        reference: { id: 3, threadId: 612, kind: 'storage', title: '', target: { projectId: 1, key: 'projects/1/docs/plan.md' }, createdAt: '2027-01-01 00:00:00' },
      }, { kind: 'note', threadId: 612, version: 2, at: '2027-01-01T00:00:00Z' }],
      total: 2,
    });
    await mount();
    fireEvent.click(screen.getByRole('button', { name: /plan\.md/ }));
    expect(open).toHaveBeenCalledWith('storage-file', { projectId: 1, filename: 'docs/plan.md', originalName: 'plan.md' }, 'plan.md');
    expect(section('Made')).toHaveTextContent('There is no screen to open a note yet');
  });

  it('keeps the other sections when one fails, and tries it again', async () => {
    answers.artifacts = { status: 500, body: { error: 'boom' } };
    await mount();
    expect(section('Made')).toHaveTextContent('boom');
    expect(section('Changed files')).toHaveTextContent('No changes');
    answers.artifacts = EMPTY.artifacts;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(section('Made')).not.toHaveTextContent('boom');
  });

  it('draws nothing while loading at first, and says after ten seconds that the changes are slow', async () => {
    answers.changes = new Promise<Answer>(() => {});
    await mount();
    expect(section('Changed files')).not.toHaveTextContent('Loading');
    await act(async () => { await vi.advanceTimersByTimeAsync(LOADING_DELAY_MS); });
    expect(section('Changed files')).toHaveTextContent('Loading');
    await act(async () => { await vi.advanceTimersByTimeAsync(SLOW_CHANGES_MS); });
    expect(section('Changed files')).toHaveTextContent('Counting is taking long');
    expect(section('Made')).toHaveTextContent('None');
  });

  it('shows each place, with only the count where the worktree is gone', async () => {
    const place = {
      threadId: 612, projectId: 1, serverName: 'local', path: '/work', branch: 'task/1', counted: 'uncommitted', baseBranch: null,
      files: 2, additions: 4, deletions: 1, untracked: 0, problem: null,
    };
    answers.changes = ok({
      places: [place, { ...place, path: '/gone', counted: 'recorded', files: 3, additions: null, deletions: null, problem: 'gone' }],
      omitted: 0,
    });
    await mount();
    expect(section('Changed files')).toHaveTextContent('Uncommitted');
    expect(section('Changed files')).toHaveTextContent('+4−1');
    expect(section('Changed files')).toHaveTextContent('3 files');
    fireEvent.click(screen.getByRole('button', { name: /task\/1/ }));
    expect(open).toHaveBeenCalledWith('diff', { serverName: 'local', path: '/work', projectId: 1 });
    expect(section('Changed files')).toHaveTextContent('The worktree was cleaned up');
  });

  it('reads each API once more for fifty notices during a read, and again when the notices are connected again', async () => {
    let release = () => {};
    await mount();
    const held = new Promise<Answer>((resolve) => { release = () => resolve(EMPTY.artifacts); });
    answers.artifacts = held;
    await later();
    vi.mocked(callApiWithStatus).mockClear();
    await notified(() => mocks.notify.onThreadReferencesUpdated!(612));
    await notified(() => { for (let i = 0; i < 50; i++) mocks.notify.onThreadReferencesUpdated!(612); });
    expect(requests('artifacts')).toBe(1);
    await act(async () => release());
    await later();
    expect(requests('artifacts')).toBe(2);
    vi.mocked(callApiWithStatus).mockClear();
    await notified(() => mocks.notify.onConnected!());
    expect(requests('artifacts')).toBe(1);
    expect(requests('activity')).toBe(1);
  });

  it('asks nothing while it is not seen, and once when it is', async () => {
    const view = render(panel({ isVisible: false }));
    await settle();
    expect(callApiWithStatus).not.toHaveBeenCalled();
    view.rerender(panel());
    await settle();
    expect(requests('artifacts')).toBe(1);
    view.rerender(panel({ isVisible: false }));
    await notified(() => mocks.notify.onThreadReferencesUpdated!(612));
    expect(requests('artifacts')).toBe(1);
    view.rerender(panel());
    await later();
    expect(requests('artifacts')).toBe(2);
  });

  it('drops the answers of the thread that was left', async () => {
    let release = () => {};
    answers.artifacts = new Promise<Answer>((resolve) => {
      release = () => resolve(ok({ artifacts: [{ kind: 'note', threadId: 612, version: 1, at: '2027-01-01T00:00:00Z' }], total: 9 }));
    });
    const view = await mount();
    answers.artifacts = EMPTY.artifacts;
    view.rerender(panel({ threadId: 700 }));
    await settle();
    await act(async () => release());
    expect(section('Made')).toHaveTextContent('None');
  });

  it('remembers the folded sections on this device', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: /^Made/ }));
    expect(screen.getByRole('button', { name: /^Made/ })).toHaveAttribute('aria-expanded', 'false');
    expect(JSON.parse(localStorage.getItem(COLLAPSED_KEY)!)).toEqual(['artifacts']);
    cleanup();
    await mount();
    expect(screen.getByRole('button', { name: /^Made/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it.each([false, true])('keeps the row being read in place when history is put in front (phone: %s)', async (mobile) => {
    mocks.mobile = mobile;
    const at = (n: number) => ({ id: `thread_archived:${n}`, at: `2027-01-0${n}T12:00:00.000Z`, kind: 'thread_archived', title: `event ${n}` });
    answers.activity = ok({ events: [at(3), at(2), at(1)], next: null });
    const view = render(<div className={mobile ? 'bottom-sheet' : undefined}>{panel()}</div>);
    await settle();
    const scroller = view.container.querySelector<HTMLElement>(mobile ? '.bottom-sheet' : '.activity-panel')!;
    // Each row is 50 high, the first at the top of what scrolls.
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const index = [...scroller.querySelectorAll('[data-row]')].indexOf(this);
      // The list starts where the content does; what scrolls stays where it is.
      return { top: this === scroller ? 0 : Math.max(index, 0) * 50 - scroller.scrollTop } as DOMRect;
    });
    scroller.scrollTop = 50;
    fireEvent.scroll(scroller);
    answers.activity = ok({ events: [at(4), at(3), at(2), at(1)], next: null });
    await notified(() => mocks.notify.onThreadUpdated!(612));
    expect(scroller.scrollTop).toBe(100);
    rect.mockRestore();
  });

  it('keeps the row being read in place when a section above it grows', async () => {
    answers.activity = ok({ events: [archived(3), archived(2), archived(1)], next: null });
    const view = await mount();
    const scroller = view.container.querySelector<HTMLElement>('.activity-panel')!;
    // What is above the history takes 50 for each thing made.
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const above = scroller.querySelectorAll('a').length * 50;
      const index = [...scroller.querySelectorAll('[data-row]')].indexOf(this);
      return { top: this === scroller ? 0 : above + Math.max(index, 0) * 50 - scroller.scrollTop } as DOMRect;
    });
    scroller.scrollTop = 50;
    fireEvent.scroll(scroller);
    answers.artifacts = made(2, 1);
    await notified(() => mocks.notify.onThreadReferencesUpdated!(612));
    expect(scroller.scrollTop).toBe(150);
    rect.mockRestore();
  });

  it('reads again what no notice says each time it comes back into view', async () => {
    const view = await mount();
    vi.mocked(callApiWithStatus).mockClear();
    view.rerender(panel({ isVisible: false }));
    view.rerender(panel());
    await later();
    expect([requests('artifacts'), requests('references'), requests('activity'), requests('changes')]).toEqual([1, 1, 1, 0]);
  });

  it('opens the tab of references from "Show all", also when there is none', async () => {
    await mount();
    fireEvent.click(within(section('References and note')).getByRole('button', { name: 'Show all' }));
    expect(open).toHaveBeenCalledWith('references', { threadId: 612 });
  });

  it('counts no note that was emptied', async () => {
    answers.note = ok({ body: '', version: 3, updatedBy: { kind: 'operator' }, updatedAt: '2027-01-01T00:00:00Z' });
    await mount();
    expect(section('References and note')).toHaveTextContent('URLs and files added to a chat appear here');
  });

  it('leads from a sub-thread of a batch in the history to that sub-thread', async () => {
    const event = { id: 'batch_item:3', at: '2027-01-01T00:00:01.000Z', kind: 'batch_item', runId: 1, threadId: 7, title: 'sub 7', outcome: 'conflict' };
    answers.activity = ok({ events: [event], next: null });
    await mount();
    fireEvent.click(screen.getByRole('button', { name: /sub 7/ }));
    expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 7, title: 'sub 7', focus: true });
  });

  it('reads older history on request', async () => {
    const at = (n: number) => ({ id: `thread_archived:${n}`, at: `2027-01-0${n}T12:00:00.000Z`, kind: 'thread_archived', title: `event ${n}` });
    answers.activity = ok({ events: [at(3), at(2)], next: 'cursor' });
    await mount();
    answers.activity = ok({ events: [at(1)], next: null });
    fireEvent.click(screen.getByRole('button', { name: 'Load older' }));
    await settle();
    expect(section('History')).toHaveTextContent('event 1');
    expect(screen.getAllByRole('heading', { level: 5 })).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Load older' })).toBeNull();
  });
});

const archived = (n: number) => ({ id: `thread_archived:${n}`, at: `2027-01-01T00:00:0${n}.000Z`, kind: 'thread_archived', title: `event ${n}` });
const subthread = (n: number) => ({ id: `subthread_created:${n}`, at: `2027-01-01T00:00:0${n}.000Z`, kind: 'subthread_created', threadId: n, title: `sub ${n}` });
const pull = (n: number) => ({
  kind: 'pull_request', threadId: 612, referenceId: n, url: `https://example.com/o/r/pull/${n}`, ref: `o/r#${n}`, title: `PR ${n}`, at: '2027-01-01T00:00:00Z',
});
const made = (...numbers: number[]) => ok({ artifacts: numbers.map(pull), total: numbers.length });
const row = (name: RegExp) => screen.getByRole('button', { name });
/** jsdom has no `PointerEvent`: a `MouseEvent` carries where the press was. */
const pointer = (element: Element, type: string, fields: { pointerType?: string; pointerId?: number; isPrimary?: boolean }) =>
  fireEvent(element, Object.assign(new MouseEvent(type, { bubbles: true, clientX: 10, clientY: 10 }), fields));
/** A press on one row, and the click the browser gives to what is under the pointer by then. */
const pressAndClickElsewhere = async (pressed: Element, grow: () => void, clicked: () => Element) => {
  pointer(pressed, 'pointerdown', { pointerId: 1, isPrimary: true });
  await notified(grow);
  pointer(clicked(), 'pointerup', { pointerId: 1 });
  fireEvent.click(clicked(), { clientX: 10, clientY: 10 });
};

describe('a press while the activity changes', () => {
  it('opens the pressed row of the history, not the one that is under the click', async () => {
    answers.activity = ok({ events: [subthread(2), subthread(1)], next: null });
    await mount();
    await pressAndClickElsewhere(row(/sub 2/), () => {
      answers.activity = ok({ events: [subthread(3), subthread(2), subthread(1)], next: null });
      mocks.notify.onThreadUpdated!(612);
    }, () => row(/sub 1/));
    expect(mocks.openThread.mock.calls.map(([request]) => request.threadId)).toEqual([2]);
  });

  it('follows the pressed link to a pull request, not the one that is under the click', async () => {
    answers.artifacts = made(2, 1);
    await mount();
    const followed: string[] = [];
    const listen = (event: Event) => {
      const link = (event.target as Element).closest('a')!;
      if (!event.defaultPrevented) followed.push(link.href);
      event.preventDefault();
    };
    window.addEventListener('click', listen);
    await pressAndClickElsewhere(screen.getByRole('link', { name: /PR 2/ }), () => {
      answers.artifacts = made(3, 2, 1);
      mocks.notify.onThreadReferencesUpdated!(612);
    }, () => screen.getByRole('link', { name: /PR 1/ }));
    window.removeEventListener('click', listen);
    expect(followed).toEqual(['https://example.com/o/r/pull/2']);
  });

  it('opens the pressed row when a section above grew', async () => {
    answers.activity = ok({ events: [subthread(2), subthread(1)], next: null });
    await mount();
    await pressAndClickElsewhere(row(/sub 2/), () => {
      answers.artifacts = made(3, 2, 1);
      mocks.notify.onThreadReferencesUpdated!(612);
    }, () => row(/sub 1/));
    expect(mocks.openThread.mock.calls.map(([request]) => request.threadId)).toEqual([2]);
  });

  it('keeps the rows still under a mouse, and lets them in once it rests', async () => {
    answers.artifacts = made(1);
    const view = await mount();
    // React makes `pointerenter` of `pointerover`.
    pointer(view.container.querySelector('.activity-panel')!, 'pointerover', { pointerType: 'mouse' });
    answers.artifacts = made(2, 1);
    await notified(() => mocks.notify.onThreadReferencesUpdated!(612));
    expect(screen.queryByRole('link', { name: /PR 2/ })).toBeNull();
    await later(REST_MS);
    expect(screen.getByRole('link', { name: /PR 2/ })).toBeTruthy();
  });
});

describe('a mouse that only moves over the panel', () => {
  it('keeps the rows still, without having been seen to enter', async () => {
    answers.artifacts = made(1);
    const view = await mount();
    pointer(view.container.querySelector('.activity-panel')!, 'pointermove', { pointerType: 'mouse' });
    answers.artifacts = made(2, 1);
    await notified(() => mocks.notify.onThreadReferencesUpdated!(612));
    expect(screen.queryByRole('link', { name: /PR 2/ })).toBeNull();
  });
});

describe('reading again', () => {
  it('reads each section at most once a second for notices that keep coming, and once after the last', async () => {
    await mount();
    await later();
    vi.mocked(callApiWithStatus).mockClear();
    // 1.2 seconds of notices: the last one comes just after a read.
    for (let i = 0; i < 60; i++) {
      await act(async () => mocks.notify.onThreadReferencesUpdated!(612));
      await later(20);
    }
    const during = requests('artifacts');
    await later();
    expect(requests('artifacts')).toBeLessThanOrEqual(3);
    expect(requests('artifacts')).toBe(during + 1);
    expect(requests('references')).toBeLessThanOrEqual(3);
    expect(requests('activity')).toBeLessThanOrEqual(3);
  });

  it('reads what was asked for behind a read that is never answered', async () => {
    await mount();
    await later();
    answers.activity = new Promise<Answer>(() => {});
    await notified(() => mocks.notify.onThreadReferencesUpdated!(612));
    await act(async () => mocks.notify.onThreadReferencesUpdated!(612));
    const before = requests('activity');
    answers.activity = EMPTY.activity;
    // It was started a second ago, before `notified` waited.
    await later(8_900);
    expect(requests('activity')).toBe(before);
    await later(200);
    expect(requests('activity')).toBe(before + 1);
  });

  it('offers to try again when it takes long to read again that nothing was changed', async () => {
    await mount();
    expect(section('Changed files')).toHaveTextContent('No changes');
    answers.changes = new Promise<Answer>(() => {});
    await later(CHANGES_GAP_MS);
    await act(async () => mocks.notify.onConnected!());
    await later(SLOW_CHANGES_MS);
    expect(section('Changed files')).toHaveTextContent('Counting is taking long');
    expect(within(section('Changed files')).getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('does not start a read that was waiting once it is hidden', async () => {
    const view = await mount();
    vi.mocked(callApiWithStatus).mockClear();
    await act(async () => mocks.notify.onThreadReferencesUpdated!(612));
    view.rerender(panel({ isVisible: false }));
    await later();
    expect(callApiWithStatus).not.toHaveBeenCalled();
  });

  it('says that the changes shown are being read again, and offers to try again when that takes long', async () => {
    const place = {
      threadId: 612, projectId: 1, serverName: 'local', path: '/work', branch: 'task/1', counted: 'uncommitted', baseBranch: null,
      files: 2, additions: 4, deletions: 1, untracked: 0, problem: null,
    };
    answers.changes = ok({ places: [place], omitted: 0 });
    await mount();
    answers.changes = new Promise<Answer>(() => {});
    await later(CHANGES_GAP_MS);
    await act(async () => mocks.notify.onConnected!());
    await settle();
    expect(section('Changed files')).toHaveTextContent('Reading again');
    await later(SLOW_CHANGES_MS);
    expect(section('Changed files')).toHaveTextContent('+4−1');
    expect(section('Changed files')).toHaveTextContent('Counting is taking long');
    expect(within(section('Changed files')).getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('the focus after opening', () => {
  const stored = { kind: 'storage', id: 3, threadId: 612, title: 'plan', target: { projectId: 1, key: 'projects/1/plan.md' }, createdAt: '2027-01-01 00:00:00' };

  it('goes to the content of the tab that was opened', async () => {
    answers.artifacts = ok({ artifacts: [{ kind: 'reference', threadId: 612, at: '2027-01-01T00:00:00Z', reference: stored }], total: 1 });
    await mount();
    const tab = document.createElement('div');
    tab.id = 'panel-storage-file';
    tab.tabIndex = -1;
    document.body.append(tab);
    row(/plan/).focus();
    fireEvent.click(row(/plan/));
    await later(100);
    expect(document.activeElement).toBe(tab);
    tab.remove();
  });
});

it('counts in the history only what it shows', async () => {
  answers.activity = ok({ events: [archived(2), { ...archived(1), kind: 'hologram' }], next: null });
  await mount();
  expect(screen.getByRole('button', { name: /^History/ })).toHaveTextContent('History1');
});

function Button({ isVisible = true }: { isVisible?: boolean }) {
  const made = useRef(host());
  return <HotkeyProvider><ActivityButton host={made.current} isVisible={isVisible} /></HotkeyProvider>;
}
const button = () => screen.getByRole('button', { name: 'Activity' });

describe('the activity button', () => {
  it('asks nothing while closed, opens under the button, and gives the focus back on Escape', async () => {
    render(<Button />);
    await settle();
    expect(callApiWithStatus).not.toHaveBeenCalled();
    fireEvent.click(button());
    await settle();
    expect(screen.getByRole('dialog', { name: 'Activity' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Made/ }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(button());
  });

  it('pins into the right pane and closes', async () => {
    render(<Button />);
    fireEvent.click(button());
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Pin to the right' }));
    expect(open).toHaveBeenCalledWith('activity', { threadId: 612 }, null, 'right');
    expect(screen.queryByRole('dialog')).toBeNull();
    // The search for the tab to focus runs out.
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  });

  it('goes on to the history of the pinned tab from "show all"', async () => {
    answers.activity = ok({
      events: Array.from({ length: 6 }, (_, n) => ({ id: `thread_archived:${n}`, at: '2027-01-01T12:00:00.000Z', kind: 'thread_archived', title: `event ${n}` })),
      next: null,
    });
    // The tab the pin makes, as far as the focus looks for it.
    const tab = document.createElement('div');
    tab.id = panelDomId('thread-612-', 'activity:612');
    tab.tabIndex = -1;
    tab.innerHTML = '<section data-section="history"><button type="button">pinned history</button></section>';
    open.mockImplementationOnce(() => document.body.append(tab));
    render(<Button />);
    fireEvent.click(button());
    await settle();
    fireEvent.click(within(section('History')).getByRole('button', { name: 'Show all' }));
    expect(document.activeElement).toHaveTextContent('pinned history');
    tab.remove();
  });

  it('closes with its thread tab, and has no pin on a phone', async () => {
    mocks.mobile = true;
    const view = render(<Button />);
    fireEvent.click(button());
    await settle();
    expect(screen.queryByRole('button', { name: 'Pin to the right' })).toBeNull();
    view.rerender(<Button isVisible={false} />);
    expect(button()).toHaveAttribute('aria-expanded', 'false');
  });
});
