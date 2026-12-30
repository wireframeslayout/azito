// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { callApiWithStatus } from '../../../api/contractClient';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import { panelDomId } from '../../frame/next/tabs/domIds';
import type { NotificationHandlers } from '../../../hooks/useNotificationChannel';
import { aThread } from '../testThreads';
import type { ThreadDetail } from '../threadTypes';
import ActivityButton from './ActivityButton';
import ActivityPanel from './ActivityPanel';
import { LOADING_DELAY_MS } from './ActivitySection';
import { SLOW_CHANGES_MS } from './ChangesSection';
import { COLLAPSED_KEY } from './collapsedStorage';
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
vi.mock('../../../hooks/useWorkspaceCatalog', () => ({ useWorkspaceCatalog: () => ({ allProjects: [{ id: 1, name: 'alpha' }] }) }));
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
} as const;
type Name = keyof typeof ROUTES;
const ok = (body: unknown): Answer => ({ status: 200, body });
const EMPTY: Record<Name, Answer> = {
  artifacts: ok({ artifacts: [], total: 0 }),
  references: ok([]),
  note: ok({ body: '', version: 0, updatedBy: null, updatedAt: null }),
  changes: ok({ places: [], omitted: 0 }),
  activity: ok({ events: [], next: null }),
};
let answers: Record<Name, Answer | Promise<Answer>>;
const nameOf = (route: string) => (Object.keys(ROUTES) as Name[]).find((name) => ROUTES[name] === route)!;
const requests = (name: Name) => vi.mocked(callApiWithStatus).mock.calls.filter(([route]) => route === ROUTES[name]).length;

const open = vi.fn();
const detail = {
  ...aThread(612), parent: null, subthreads: [], conversationList: [],
} as ThreadDetail;
const host = (threadId = 612): ActivityHost => ({
  threadId,
  detail: { data: detail, error: null, loading: false, dataSeq: 1, refresh: () => 2 },
  open: open as ActivityHost['open'],
  canOpen: () => true,
  selectConversation: vi.fn(),
});

const panel = (props: { isVisible?: boolean; threadId?: number } = {}) => (
  <ActivityPanel key={props.threadId ?? 612} host={host(props.threadId)} isVisible={props.isVisible ?? true} variant="tab" onOpened={() => {}} />
);
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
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
  vi.mocked(callApiWithStatus).mockReset().mockImplementation(async (route) => answers[nameOf(route)] as never);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the activity panel', () => {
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
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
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
        reference: { id: 3, threadId: 612, kind: 'storage', title: '', target: { projectId: 1, key: 'docs/plan.md' }, createdAt: '2027-01-01 00:00:00' },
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

  it('reads each API at most twice for fifty notices, and again when the notices are connected again', async () => {
    let release = () => {};
    await mount();
    const held = new Promise<Answer>((resolve) => { release = () => resolve(EMPTY.artifacts); });
    answers.artifacts = held;
    vi.mocked(callApiWithStatus).mockClear();
    await act(async () => { for (let i = 0; i < 50; i++) mocks.notify.onThreadReferencesUpdated!(612); });
    expect(requests('artifacts')).toBe(1);
    await act(async () => release());
    await settle();
    expect(requests('artifacts')).toBe(2);
    vi.mocked(callApiWithStatus).mockClear();
    await act(async () => mocks.notify.onConnected!());
    await settle();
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
    await act(async () => mocks.notify.onThreadReferencesUpdated!(612));
    expect(requests('artifacts')).toBe(1);
    view.rerender(panel());
    await settle();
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
    await act(async () => mocks.notify.onThreadUpdated!(612));
    await settle();
    expect(scroller.scrollTop).toBe(100);
    rect.mockRestore();
  });

  it('reads again what no notice says each time it comes back into view', async () => {
    const view = await mount();
    vi.mocked(callApiWithStatus).mockClear();
    view.rerender(panel({ isVisible: false }));
    view.rerender(panel());
    await settle();
    expect([requests('artifacts'), requests('references'), requests('activity'), requests('changes')]).toEqual([1, 1, 1, 0]);
  });

  it('counts no note that was emptied', async () => {
    answers.note = ok({ body: '', version: 3, updatedBy: { kind: 'operator' }, updatedAt: '2027-01-01T00:00:00Z' });
    await mount();
    expect(section('References and note')).toHaveTextContent('URLs and files added to a chat appear here');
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
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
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
