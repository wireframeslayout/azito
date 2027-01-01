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
import { ARCHIVE_RETRY_MS } from './useReferenceTargets';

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
let archiveAnswer: (() => Answer | Promise<Answer>) | null;
let listAnswer: (() => Promise<Answer>) | null;
const calls = (route: string) => vi.mocked(callApiWithStatus).mock.calls.filter(([called]) => called === route);
const LIST = 'GET /api/threads/:id/references';

const detail = (archivedAt: string | null) => ({ ...aThread(612), archivedAt, parent: null, subthreads: [], conversationList: [], hasAutomation: false, doneFireSubthreads: 0 }) as ThreadDetail;
const host = (archivedAt: string | null): ActivityHost => ({
  threadId: 612,
  detail: { data: detail(archivedAt), error: null, loading: false, dataSeq: 1, refresh: vi.fn(() => 2) },
  open: vi.fn() as unknown as ActivityHost['open'],
  canOpen: () => true,
  panelId: (kind) => `panel-${kind}`,
  selectConversation: vi.fn(),
});

const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const tree = (archivedAt: string | null, isVisible = true) => (
  <HotkeyProvider>
    <ConfirmProvider>
      <ThreadActivityContext.Provider value={host(archivedAt)}>
        <ReadScopeGate><ReferencesTab isVisible={isVisible} setDirty={() => {}} /></ReadScopeGate>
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
/** jsdom has no `PointerEvent`: the pointer type is put on the event by hand. */
const movePointer = (on: Element, pointerType: 'mouse' | 'touch') => {
  fireEvent(on, Object.assign(new MouseEvent('pointermove', { bubbles: true }), { pointerType }));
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
  archiveAnswer = null;
  write = () => ({ status: 500, body: {} });
  mocks.readOnly = false;
  mocks.chats = [];
  mocks.openTerminal.mockClear();
  writeAddDraft(612, '');
  vi.mocked(callApiWithStatus).mockReset().mockImplementation((async (route: string, input: never) => {
    if (route === LIST) return listAnswer ? listAnswer() : { status: 200, body: stored.map(full) };
    if (route === 'GET /api/threads/:id/note') return { status: 200, body: { body: '', version: 0, updatedBy: null, updatedAt: null } };
    if (route === 'GET /api/sessions') return archiveAnswer ? archiveAnswer() : { status: 200, body: archivedChats };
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
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Open', 'Rename']);
    expect(within(menu).getByRole('menuitem', { name: 'Open' })).toBeDisabled();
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
    for (const item of within(menu).getAllByRole('menuitem')) expect(item).toBeDisabled();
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

  it('holds still for a mouse that moves over a list it was not seen to enter', async () => {
    await mount();
    movePointer(screen.getByRole('link', { name: /page 2/ }), 'mouse');
    stored = [url(2)];
    await notified();
    expect(titles()).toEqual(['page 1', 'page 2']);
  });

  it('is not held by a finger that moves over it', async () => {
    await mount();
    movePointer(screen.getByRole('link', { name: /page 2/ }), 'touch');
    stored = [url(2)];
    await notified();
    expect(titles()).toEqual(['page 2']);
  });

  /** A write whose reply is given when the test says. */
  const slowWrite = () => {
    const answers: ((value: Answer) => void)[] = [];
    write = () => new Promise((resolve) => { answers.push(resolve); });
    return (value: Answer) => act(async () => { answers.shift()!(value); await vi.advanceTimersByTimeAsync(50); });
  };
  const addedOk = { status: 201, body: { reference: full(url(3)), created: true } };
  const refused = { status: 400, body: { error: 'no', code: 'invalid_target' } };
  const field = () => within(screen.getByRole('dialog')).getByRole('textbox');

  it.each([['made', addedOk], ['refused', refused]])('takes no typing while the addition is %s', async (_, reply) => {
    const answer = slowWrite();
    await mount();
    await addFrom('https://example.com/3');
    expect(field()).toHaveAttribute('readonly');
    await answer(reply);
    if (reply === refused) {
      expect(field()).not.toHaveAttribute('readonly');
      expect(field()).toHaveValue('https://example.com/3');
    } else {
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  });

  it.each([['made', addedOk], ['refused', refused]])('leaves a dialog opened again and its text alone when the first addition is %s', async (_, reply) => {
    const answer = slowWrite();
    await mount();
    await addFrom('https://example.com/3');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add reference' }));
    fireEvent.change(field(), { target: { value: 'https://example.com/4' } });
    await answer(reply);
    expect(field()).toHaveValue('https://example.com/4');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add reference' }));
    expect(field()).toHaveValue('https://example.com/4');
  });

  it.each([['saved', { status: 200, body: full(url(1)) }], ['refused', { status: 500, body: {} }]])(
    'takes no typing while a title is being %s', async (name, reply) => {
      const answer = slowWrite();
      await mount();
      fireEvent.click(within(await menuOf('page 1')).getByRole('menuitem', { name: 'Rename' }));
      await settle();
      fireEvent.change(field(), { target: { value: 'first words' } });
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
      expect(field()).toHaveAttribute('readonly');
      await answer(reply);
      if (name === 'refused') {
        expect(field()).not.toHaveAttribute('readonly');
        expect(field()).toHaveValue('first words');
      } else {
        expect(screen.queryByRole('dialog')).toBeNull();
      }
    },
  );

  it('keeps the items of an open menu where they are when what it opens is found', async () => {
    stored = [{ ...url(1), kind: 'window', target: { number: 30 } }];
    let found: (value: Answer) => void = () => {};
    archiveAnswer = () => new Promise((resolve) => { found = resolve; });
    await mount();
    const menu = await menuOf('page 1');
    const items = () => within(menu).getAllByRole('menuitem');
    const before = items();
    expect(before[0]).toBeDisabled();
    await act(async () => found({ status: 200, body: [{ id: 7, number: 30, projectId: 1, title: 'old', formerNumbers: [] }] }));
    expect(items()).toEqual(before);
    expect(before[0]).not.toBeDisabled();
    expect(new Set(before.map((item) => item.getAttribute('data-press'))).size).toBe(before.length);
  });

  it('reads the archive again after a failure, and not over and over', async () => {
    stored = [{ ...url(1), kind: 'window', target: { number: 30 } }];
    archiveAnswer = () => ({ status: 500, body: {} });
    await mount();
    await notified();
    await notified();
    expect(calls('GET /api/sessions')).toHaveLength(1);
    archiveAnswer = null;
    archivedChats = [{ id: 7, number: 30, projectId: 1, title: 'old', formerNumbers: [] }];
    await settle(ARCHIVE_RETRY_MS);
    await notified();
    expect(calls('GET /api/sessions')).toHaveLength(2);
    expect(screen.getByRole('button', { name: /page 1.*Window/ })).toBeTruthy();
  });

  it('reads the archive again as soon as the hub is reached again', async () => {
    stored = [{ ...url(1), kind: 'window', target: { number: 30 } }];
    archiveAnswer = () => Promise.reject(new Error('offline'));
    await mount();
    archiveAnswer = null;
    await act(async () => { for (const ref of mocks.notify) ref.current.onConnected?.(); });
    await settle(MIN_READ_GAP_MS);
    expect(calls('GET /api/sessions')).toHaveLength(2);
  });

  /** The mouse opens the menu of a row and is on it; where it goes afterwards is not over the list. */
  const pickInMenu = async (row: string, item: string) => {
    movePointer(screen.getByRole('link', { name: new RegExp(row) }), 'mouse');
    const menu = await menuOf(row);
    const picked = within(menu).getByRole('menuitem', { name: item });
    movePointer(picked, 'mouse');
    fireEvent.click(picked);
    await settle(600);
  };
  const removedElsewhere = async () => {
    movePointer(document.body, 'mouse');
    await settle();
    stored = stored.filter((row) => row.id !== 2);
    await notified();
  };

  it('is let go once the mouse is outside, after an item of the menu marked a reference', async () => {
    write = () => ({ status: 200, body: full(url(1, { artifact: true })) });
    await mount();
    await pickInMenu('page 1', 'Mark as made here');
    await removedElsewhere();
    expect(titles()).toEqual(['page 1']);
  });

  it('is let go once the mouse is outside, after a reference was renamed from the menu', async () => {
    write = () => ({ status: 200, body: full(url(1, { title: 'new name' })) });
    await mount();
    await pickInMenu('page 1', 'Rename');
    const dialog = screen.getByRole('dialog');
    movePointer(dialog, 'mouse');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'new name' } });
    stored = [url(1, { title: 'new name' }), url(2)];
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await settle(600);
    await removedElsewhere();
    expect(titles()).toEqual(['new name']);
  });

  it('is let go once the mouse is outside, after a reference was removed from the menu', async () => {
    stored = [url(1), url(2), url(3)];
    write = () => ({ status: 200, body: { ok: true } });
    await mount();
    await pickInMenu('page 1', 'Remove');
    const dialog = screen.getByRole('alertdialog');
    movePointer(dialog, 'mouse');
    stored = [url(2), url(3)];
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await settle(600);
    await removedElsewhere();
    expect(titles()).toEqual(['page 3']);
  });

  it('asks for the archive again only once the tab and the page are looked at', async () => {
    stored = [{ ...url(1), kind: 'window', target: { number: 30 } }];
    archiveAnswer = () => ({ status: 500, body: {} });
    const view = await mount();
    const reached = () => act(async () => { for (const ref of mocks.notify) ref.current.onConnected?.(); });
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await settle(ARCHIVE_RETRY_MS);
    await reached();
    await settle(MIN_READ_GAP_MS);
    expect(calls('GET /api/sessions')).toHaveLength(1);
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(calls('GET /api/sessions')).toHaveLength(2);

    view.rerender(tree(null, false));
    await settle(ARCHIVE_RETRY_MS);
    await reached();
    expect(calls('GET /api/sessions')).toHaveLength(2);
    view.rerender(tree(null));
    await settle();
    expect(calls('GET /api/sessions')).toHaveLength(3);
    hidden.mockRestore();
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
