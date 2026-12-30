// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { callApiWithStatus } from '../../../api/contractClient';
import { ConfirmProvider } from '../../../hooks/useConfirm';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import type { NotificationHandlers } from '../../../hooks/useNotificationChannel';
import ReadScopeGate from '../../ReadScopeGate';
import { ThreadActivityContext, type ActivityHost } from '../activity/threadActivityContext';
import { MIN_READ_GAP_MS } from '../activity/useThreadActivity';
import { aThread } from '../testThreads';
import type { ThreadDetail } from '../threadTypes';
import { writeAddDraft } from './addDrafts';
import ReferencesTab from './ReferencesTab';

const mocks = vi.hoisted(() => ({
  notify: [] as { current: NotificationHandlers }[],
  readOnly: false,
  chats: [] as object[],
  openTerminal: vi.fn(),
  openThread: vi.fn(),
}));

vi.mock('../../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../../hooks/useNotificationChannel', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    useNotificationChannel: (handlers: NotificationHandlers) => {
      const ref = useRef(handlers);
      ref.current = handlers;
      useEffect(() => {
        mocks.notify.push(ref);
        return () => { mocks.notify.splice(mocks.notify.indexOf(ref), 1); };
      }, []);
    },
  };
});
vi.mock('../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../../hooks/useChatSessions', () => ({ useChatSessions: () => mocks.chats }));
vi.mock('../../../hooks/useWorkspaceCatalog', () => ({
  useWorkspaceCatalog: () => ({ allProjects: [{ id: 1, windows: [{ id: 26, serverName: 'local', tmuxTarget: 's:1' }] }], allTasks: [] }),
}));
vi.mock('../../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openTerminal: mocks.openTerminal }) }));
vi.mock('../../../hooks/useServerPath', () => ({ useServerPathApi: () => () => null }));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.openThread }));

interface Stored { id: number; kind: string; target: object; title: string; automatic: boolean; artifact: boolean }
const url = (id: number, more: Partial<Stored> = {}): Stored => ({
  id, kind: 'url', target: { url: `https://example.com/${id}` }, title: `page ${id}`, automatic: false, artifact: false, ...more,
});
const full = (row: Stored) => ({ ...row, threadId: 612, createdBy: { kind: 'operator', id: null }, createdAt: '2027-01-01 00:00:00' });

type Answer = { status: number; body: unknown };
let stored: Stored[];
let write: (route: string, input: { params: Record<string, string>; body?: unknown }) => Answer | Promise<Answer>;
let archivedChats: object[];
let listAnswer: (() => Promise<Answer>) | null;
const calls = (route: string) => vi.mocked(callApiWithStatus).mock.calls.filter(([called]) => called === route);
const LIST = 'GET /api/threads/:id/references';

const detail = (archivedAt: string | null) => ({ ...aThread(612), archivedAt, parent: null, subthreads: [], conversationList: [] }) as ThreadDetail;
const host = (archivedAt: string | null): ActivityHost => ({
  threadId: 612,
  detail: { data: detail(archivedAt), error: null, loading: false, dataSeq: 1, refresh: vi.fn(() => 2) },
  open: vi.fn() as unknown as ActivityHost['open'],
  canOpen: () => true,
  panelId: (kind) => `panel-${kind}`,
  selectConversation: vi.fn(),
});

const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const tree = (archivedAt: string | null) => (
  <HotkeyProvider>
    <ConfirmProvider>
      <ThreadActivityContext.Provider value={host(archivedAt)}>
        <ReadScopeGate><ReferencesTab isVisible setDirty={() => {}} /></ReadScopeGate>
      </ThreadActivityContext.Provider>
    </ConfirmProvider>
  </HotkeyProvider>
);
const mount = async (archivedAt: string | null = null) => {
  const view = render(tree(archivedAt));
  await settle();
  return view;
};
const notified = async () => {
  await act(async () => { for (const ref of mocks.notify) ref.current.onThreadReferencesUpdated?.(612); });
  await settle(MIN_READ_GAP_MS);
};
const titles = () => [...document.querySelectorAll('.reference-row .reference-title')].map((element) => element.textContent);
const menuOf = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: `Actions for ${name}` }));
  await settle();
  return screen.getByRole('menu');
};
const addFrom = async (text: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Add reference' }));
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: text } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
  await settle(50);
};

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await i18n.changeLanguage('en');
  stored = [url(1), url(2)];
  listAnswer = null;
  archivedChats = [];
  write = () => ({ status: 500, body: {} });
  mocks.readOnly = false;
  mocks.chats = [];
  mocks.openTerminal.mockClear();
  writeAddDraft(612, '');
  vi.mocked(callApiWithStatus).mockReset().mockImplementation((async (route: string, input: never) => {
    if (route === LIST) return listAnswer ? listAnswer() : { status: 200, body: stored.map(full) };
    if (route === 'GET /api/threads/:id/note') return { status: 200, body: { body: '', version: 0, updatedBy: null, updatedAt: null } };
    if (route === 'GET /api/sessions') return { status: 200, body: archivedChats };
    return write(route, input);
  }) as never);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the references of a thread', () => {
  it('lists them in the order they were added, and says there is no note', async () => {
    await mount();
    expect(titles()).toEqual(['page 1', 'page 2']);
    expect(screen.getByRole('link', { name: /page 1/ })).toHaveAttribute('href', 'https://example.com/1');
    expect(screen.getByText('No note yet')).toBeTruthy();
  });

  it('asks for nothing on a read-only device', async () => {
    mocks.readOnly = true;
    await mount();
    expect(callApiWithStatus).not.toHaveBeenCalled();
  });

  it('can only be read in an archived thread', async () => {
    await mount('2027-01-02 00:00:00');
    expect(screen.queryByRole('button', { name: 'Add reference' })).toBeNull();
    const menu = await menuOf('page 1');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Open']);
  });

  it('offers no removal of an automatic one and no mark for a pull request', async () => {
    stored = [{ ...url(1, { automatic: true }), kind: 'pull_request', target: { url: null, ref: 'o/r#1' } }];
    await mount();
    expect(screen.getByText(/Added automatically/)).toBeTruthy();
    expect(screen.getByText('There is no URL to open')).toBeTruthy();
    const menu = await menuOf('page 1');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Rename']);
  });

  it('opens a terminal window by its number', async () => {
    stored = [{ ...url(1), kind: 'window', target: { number: 26 } }];
    await mount();
    fireEvent.click(screen.getByRole('button', { name: /page 1.*Window/ }));
    expect(mocks.openTerminal).toHaveBeenCalledWith({ serverName: 'local', target: 's:1', windowId: 26 }, 1);
  });

  it('opens an archived conversation by its number', async () => {
    stored = [{ ...url(1), kind: 'window', target: { number: 30 } }];
    archivedChats = [{ id: 7, number: 30, projectId: 1, title: 'old', formerNumbers: [] }];
    await mount();
    expect(screen.getByRole('button', { name: /page 1.*Window/ })).toBeTruthy();
    expect(calls('GET /api/sessions')).toHaveLength(1);
  });

  it('shows the row of a target that was already added', async () => {
    write = () => ({ status: 200, body: { reference: full(url(2)), created: false } });
    await mount();
    await addFrom('https://example.com/2');
    expect(screen.getByText('Already added')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(titles()).toEqual(['page 1', 'page 2']);
    await settle(600);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Actions for page 2' }));
  });

  it.each([
    ['invalid_target', 'Enter an http or https URL'],
    ['target_not_found', 'There is nothing with that number'],
    ['self_reference', 'A thread cannot refer to itself'],
    ['reference_limit', 'at most 500'],
    ['thread_archived', 'The thread is archived'],
  ])('keeps what was typed when refused with %s, without the text of the hub', async (code, words) => {
    write = () => ({ status: 400, body: { error: 'https://user:secret@example.com refused', code } });
    await mount();
    await addFrom('https://user:secret@example.com');
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(words);
    expect(dialog).not.toHaveTextContent('secret');
    expect(within(dialog).getByRole('textbox')).toHaveValue('https://user:secret@example.com');
  });

  it('keeps what was typed when the reply is lost, through closing the dialog', async () => {
    write = () => Promise.reject(new Error('offline'));
    await mount();
    await addFrom('https://example.com/3');
    expect(screen.getByRole('dialog')).toHaveTextContent('It is not known whether this reached the hub');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add reference' }));
    expect(within(screen.getByRole('dialog')).getByRole('textbox')).toHaveValue('https://example.com/3');
  });

  it('is not undone by an older answer that comes after what was written here', async () => {
    write = () => ({ status: 201, body: { reference: full(url(3)), created: true } });
    await mount();
    let answer: (value: Answer) => void = () => {};
    listAnswer = () => new Promise((resolve) => { answer = resolve; });
    await notified();
    await addFrom('https://example.com/3');
    listAnswer = () => new Promise(() => {});
    await act(async () => answer({ status: 200, body: stored.map(full) }));
    expect(titles()).toEqual(['page 1', 'page 2', 'page 3']);
  });

  it('removes after asking, at once, and one already gone is no failure', async () => {
    write = () => ({ status: 404, body: { error: 'gone', code: 'reference_not_found' } });
    await mount();
    fireEvent.click(within(await menuOf('page 1')).getByRole('menuitem', { name: 'Remove' }));
    await settle(50);
    stored = [url(2)];
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await settle(600);
    expect(titles()).toEqual(['page 2']);
    expect(screen.getByText('Reference removed')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Actions for page 2' }));
  });

  it('keeps the title being written when the reference is taken out elsewhere', async () => {
    await mount();
    fireEvent.click(within(await menuOf('page 1')).getByRole('menuitem', { name: 'Rename' }));
    await settle();
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox'), { target: { value: 'my words' } });
    stored = [url(2)];
    await notified();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('This reference has been removed');
    expect(within(dialog).getByRole('textbox')).toHaveValue('my words');
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Copy' })).toBeTruthy();
  });

  it('keeps the place of a row taken away while pressed, and opens nothing else', async () => {
    await mount();
    const second = () => screen.getByRole('link', { name: /page 2/ });
    fireEvent.pointerDown(screen.getByRole('link', { name: /page 1/ }), { pointerId: 1, isPrimary: true });
    stored = [url(2), url(3)];
    await notified();
    expect(titles()).toEqual(['page 1', 'page 2', 'page 3']);
    expect(screen.queryByRole('link', { name: /page 1/ })).toBeNull();
    // The click that lands on another row than the pressed one is refused.
    expect(fireEvent.click(second())).toBe(false);
  });

  it('holds still while a menu is open', async () => {
    await mount();
    await menuOf('page 2');
    stored = [url(2)];
    await notified();
    expect(titles()).toEqual(['page 1', 'page 2']);
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('keeps the menu of a row that is taken out elsewhere while it is open', async () => {
    await mount();
    const menu = await menuOf('page 2');
    stored = [url(1)];
    await notified();
    expect(screen.getByRole('menu')).toBe(menu);
    expect(within(menu).getByRole('menuitem', { name: 'Removed' })).toBeDisabled();
  });

  it('adds the wiki page that was picked, also when an older search answers late', async () => {
    const hit = (pageId: string) => ({ scope: { type: 'global' }, pageId, title: `title ${pageId}` });
    let late: (value: Answer) => void = () => {};
    const sent: unknown[] = [];
    write = (route, input) => {
      if (route !== 'GET /api/wiki/search') {
        sent.push(input.body);
        return { status: 201, body: { reference: full(url(3)), created: true } };
      }
      const { q } = (input as unknown as { query: { q: string } }).query;
      return q === 'old' ? new Promise((resolve) => { late = resolve; }) : { status: 200, body: [hit('new-page')] };
    };
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Add reference' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('tab', { name: 'Wiki' }));
    const search = within(screen.getByRole('dialog')).getByRole('textbox');
    fireEvent.change(search, { target: { value: 'old' } });
    await settle(400);
    fireEvent.change(search, { target: { value: 'new' } });
    await settle(400);
    await act(async () => late({ status: 200, body: [hit('old-page')] }));
    fireEvent.click(screen.getByRole('button', { name: /title new-page/ }));
    await settle(50);
    expect(sent).toEqual([{ kind: 'wiki', target: { projectId: null, pageId: 'new-page' }, title: 'title new-page' }]);
  });

  it('reads the archive once however the list is filtered', async () => {
    stored = [{ ...url(1), kind: 'window', target: { number: 30 } }, { ...url(2), kind: 'window', target: { number: 31 } }];
    await mount();
    const filter = screen.getByRole('textbox', { name: 'Filter references' });
    for (const value of ['page 1', '', 'page 2', '']) {
      fireEvent.change(filter, { target: { value } });
      await settle();
    }
    expect(calls('GET /api/sessions')).toHaveLength(1);
  });

  it('filters 500 by title and target', async () => {
    stored = Array.from({ length: 500 }, (_, index) => url(index + 1));
    await mount();
    expect(titles()).toHaveLength(500);
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter references' }), { target: { value: 'page 499' } });
    expect(titles()).toEqual(['page 499']);
    expect(calls(LIST)).toHaveLength(1);
  }, 20_000);
});
