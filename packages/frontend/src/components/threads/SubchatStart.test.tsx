// Another conversation started beside the thread's: the real tabs, form and outbox; the hub and the views are made up.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { callApiWithStatus } from '../../api/contractClient';
import { ConfirmProvider } from '../../hooks/useConfirm';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { connectOutbox, resetOutbox } from '../../lib/chatOutbox';
import TabPanes from '../frame/next/tabs/TabPanes';
import { TABS_KEY } from '../frame/next/tabs/tabsStorage';
import { useNextTabs, type NextTabs } from '../frame/next/tabs/useNextTabs';
import { threadTabsKey } from './threadTabsStorage';

const mocks = vi.hoisted(() => ({
  post: vi.fn(async (_sessionId: number, _message: { id: string; text: string }) => ({ accepted: true as const })),
  showToast: vi.fn(),
  openThread: vi.fn(),
  archived: false,
  conversations: 1,
  across: false,
  projects: [1, 2],
}));

vi.mock('../automations/useThreadAutomation', () => ({ useThreadAutomation: () => ({ automation: null, error: null }) }));
vi.mock('../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../chat/postTurn', () => ({ postTurn: (sessionId: number, message: { id: string; text: string }) => mocks.post(sessionId, message) }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => false }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [], serversLoaded: false }) }));
vi.mock('../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ setActiveTabId: () => {}, setWatchedThreadId: () => {} }) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.showToast }) }));
vi.mock('../../hooks/useChatSessions', () => ({ useChatSessions: () => [] }));
vi.mock('../../hooks/useWorkspaceCatalog', () => ({ useWorkspaceCatalog: () => ({ allProjects: mocks.projects.map((id) => ({ id, name: `p${id}` })), projectsLoaded: true, error: null, refresh: () => {} }) }));
vi.mock('../../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [] }) }));
vi.mock('../chat/useStartFolders', () => ({
  folderName: (cwd: string) => cwd,
  useStartFolders: () => ({
    servers: [{ serverName: 'local' }], serverName: 'local', folders: [{ cwd: '/w', branch: null, isProjectFolder: true }],
    refusal: null, loading: false, foldersLoading: false, error: null, refresh: () => {},
  }),
}));
vi.mock('../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.openThread }));
vi.mock('../frame/next/useOpenActions', () => ({ useOpenActions: () => vi.fn() }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: vi.fn() }) }));
// As the real view does: what waits for its conversation is sent once it is drawn.
function View({ sessionId }: { sessionId: number }) {
  useEffect(() => { void connectOutbox(sessionId, { post: (message) => mocks.post(sessionId, message), refused: () => {} }); }, [sessionId]);
  return <p>view of {sessionId}</p>;
}
vi.mock('../chat/ChatSessionView', () => ({ default: () => <p>conversation</p> }));
vi.mock('../chat/ChatTab', () => ({ default: ({ sessionId }: { sessionId: number }) => <View sessionId={sessionId} /> }));
vi.mock('../StorageFilePreview', () => ({ default: ({ originalName }: { originalName: string }) => <p>{originalName}</p> }));

const detail = () => ({
  id: 1, title: 'Plan', projectId: mocks.across ? null : 1, parentId: null, mainSessionId: 1, archivedAt: mocks.archived ? '2026-01-01' : null, run: null,
  parent: null, subthreads: [], openActions: { confirm: 0, todo: 0 },
  conversationList: Array.from({ length: mocks.conversations }, (_, i) => (
    { id: i + 1, number: i + 1, title: 'Talk', projectId: 1, activity: 'idle', archivedAt: null, updatedAt: '2026-01-01 00:00:00' }
  )),
});
const made = { status: 201, body: { id: 9, title: null } };

let answer: () => Promise<unknown>;
const asked = () => vi.mocked(callApiWithStatus).mock.calls.filter(([route]) => route === 'POST /api/threads/:id/conversations');

let screenTabs: NextTabs;
function Screen() {
  screenTabs = useNextTabs(false);
  return <TabPanes tabs={screenTabs} />;
}
async function mount(inner: unknown[] = []) {
  localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, activeId: 'thread:1', tabs: [{ id: 'thread:1', kind: 'thread', title: 'Plan', openerId: null, data: { threadId: 1 } }] }));
  if (inner.length > 0) localStorage.setItem(threadTabsKey(1), JSON.stringify({ v: 1, activeId: null, tabs: inner }));
  render(<MemoryRouter><HotkeyProvider><ConfirmProvider><Screen /></ConfirmProvider></HotkeyProvider></MemoryRouter>);
  await act(async () => {});
}

const click = (element: Element) => act(async () => { fireEvent.click(element); });
const addButtons = () => screen.queryAllByRole('button', { name: 'Add a tab' });
const addSubchat = async (place?: 'Right' | 'Below') => {
  await click(addButtons()[0]);
  if (place) await click(screen.getByRole('menuitemradio', { name: place }));
  await click(screen.getByRole('menuitem', { name: 'Side chat' }));
};
// The screen has a row of its own: the thread's is the last of a name.
const tabNames = (row: string) => Array.from(screen.getAllByRole('tablist', { name: row }).at(-1)!.querySelectorAll('[role="tab"]'), (tab) => tab.textContent);
const selected = () => screen.getAllByRole('tab', { selected: true }).map((tab) => tab.textContent);
const written = () => screen.getByRole('textbox', { name: 'First message', hidden: true });
const send = async (text: string) => {
  await act(async () => { fireEvent.change(written(), { target: { value: text } }); });
  await click(screen.getByRole('button', { name: 'Start' }));
};
/** A send whose answer comes when the returned function is called. */
function held(): () => Promise<void> {
  let release!: (value: unknown) => void;
  const waiting = new Promise((resolve) => { release = resolve; });
  answer = () => waiting;
  return () => act(async () => { release(made); });
}

beforeEach(async () => {
  localStorage.clear();
  resetOutbox();
  mocks.archived = false;
  mocks.conversations = 1;
  mocks.across = false;
  mocks.projects = [1, 2];
  mocks.post.mockClear();
  mocks.showToast.mockClear();
  mocks.openThread.mockClear();
  answer = async () => made;
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width: 1400, height: 800, right: 1400, bottom: 800 } as DOMRect);
  vi.mocked(callApiWithStatus).mockReset().mockImplementation((async (route: string) => (
    route === 'POST /api/threads/:id/conversations' ? answer() : { status: 200, body: detail() }
  )) as never);
  await i18n.changeLanguage('en');
});

describe('where it opens', () => {
  it('is one button at the end of the conversations when they are alone, then one per row', async () => {
    await mount();
    expect(addButtons()).toHaveLength(1);
    await addSubchat();
    expect(addButtons()).toHaveLength(1);
    expect(tabNames('Open tabs')).toEqual(['Chat', 'Side chat']);
    expect(selected()).toContain('Side chat');
  });

  it('keeps the tab looked at when it opens to the right, and has one start tab only', async () => {
    await mount();
    await addSubchat('Right');
    expect(tabNames('Left tabs')).toEqual(['Chat']);
    expect(tabNames('Right tabs')).toEqual(['Side chat']);
    expect(addButtons()).toHaveLength(2);
    await addSubchat();
    expect(screen.getAllByRole('tab', { name: 'Side chat' })).toHaveLength(1);
    expect(tabNames('Right tabs')).toEqual(['Side chat']);
  });

  it('opens under', async () => {
    await mount();
    await addSubchat('Below');
    expect(tabNames('Tabs in pane 1')).toEqual(['Chat']);
    expect(tabNames('Tabs in pane 2')).toEqual(['Side chat']);
  });

  it('goes to the pane whose button was pressed', async () => {
    const file = { id: 'storage-file:1:a.md', kind: 'storage-file', title: 'a.md', openerId: null, data: { projectId: 1, filename: 'a.md', originalName: 'a.md' } };
    await mount([file]);
    await click(addButtons()[0]);
    await click(screen.getByRole('menuitemradio', { name: 'Right' }));
    await click(screen.getByRole('menuitem', { name: 'Side chat' }));
    await click(screen.getByRole('button', { name: 'Close Side chat' }));
    await addSubchat();
    expect(tabNames('Open tabs')).toEqual(['Chat', 'a.md', 'Side chat']);
  });
});

describe('the conversation it makes', () => {
  it('takes the place of the start tab, is made once and told once', async () => {
    await mount();
    await addSubchat('Right');
    const release = held();
    await send('go');
    await click(screen.getByRole('button', { name: 'Start' }));
    await release();
    expect(asked()).toHaveLength(1);
    expect(tabNames('Right tabs')).toHaveLength(1);
    expect(screen.getByText('view of 9')).toBeInTheDocument();
    expect(mocks.post.mock.calls).toEqual([[9, { id: expect.any(String), text: 'go' }]]);
    // Under the ID the conversation was asked for with.
    expect(mocks.post.mock.calls[0][1].id).toBe((asked()[0][1] as unknown as { body: { requestId: string } }).body.requestId);
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it('replaces the start tab without taking the tab moved to, and its message is sent', async () => {
    await mount();
    await addSubchat();
    const release = held();
    await send('go');
    await click(screen.getByRole('tab', { name: 'Chat' }));
    await release();
    expect(selected()).toContain('Chat');
    expect(screen.queryByRole('tab', { name: 'Side chat' })).toBeNull();
    expect(tabNames('Open tabs')).toEqual(['Chat', 'go']);
    expect(screen.queryByText('view of 9')).toBeNull();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('opens no tab once the start tab is closed: the message is sent, and a toast opens it', async () => {
    await mount();
    await addSubchat();
    const release = held();
    await send('go');
    await click(screen.getByRole('button', { name: 'Close Side chat' }));
    await release();
    expect(screen.queryByText('view of 9')).toBeNull();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.showToast).toHaveBeenCalledWith('Conversation started', expect.objectContaining({ error: false }));
    mocks.showToast.mock.calls[0][1].action.onClick();
    expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 1, sessionId: 9, title: 'Plan', focus: true });
  });

  it('keeps what was written when the hub refuses, also in a form opened anew', async () => {
    answer = async () => ({ status: 409, body: { error: 'too many', code: 'too_many_chats' } });
    await mount();
    await addSubchat();
    await send('go');
    expect(written()).toHaveValue('go');
    await click(screen.getByRole('button', { name: 'Close Side chat' }));
    await addSubchat();
    expect(written()).toHaveValue('go');
  });
});

it('gives the keyboard back to "+" when the form is cancelled', async () => {
  await mount();
  await addSubchat();
  await click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('tab', { name: 'Side chat' })).toBeNull();
  await vi.waitFor(() => expect(addButtons()[0]).toHaveFocus());
});

// Which of the two is out of sight is the style sheet's (e2e/specs/thread-plus.spec.ts); what it goes by is here.
it.each([[1, true], [2, false]])('with %i conversations, lets a narrow screen leave their row out: %s', async (count, leftOut) => {
  mocks.conversations = count;
  await mount();
  const row = () => document.querySelector('.thread-conversations')!;
  expect(row()).not.toHaveClass('is-hidden-when-narrow');
  await addSubchat();
  expect(row().classList.contains('is-hidden-when-narrow')).toBe(leftOut);
});

it('has a "+" above the form of a thread with no conversation, and no empty list of tabs', async () => {
  mocks.conversations = 0;
  await mount();
  expect(addButtons()).toHaveLength(1);
  expect(screen.queryByRole('tablist', { name: 'Conversations' })).toBeNull();
  await addSubchat();
  expect(selected()).toContain('Side chat');
});

it('has no "+" in an archived thread, and no form in a start tab left there', async () => {
  mocks.archived = true;
  await mount([{ id: 'new-chat:1', kind: 'new-chat', title: null, openerId: null, data: { threadId: 1 } }]);
  expect(addButtons()).toHaveLength(0);
  await click(screen.getByRole('tab', { name: 'Side chat' }));
  expect(screen.queryByRole('textbox', { name: 'First message' })).toBeNull();
  expect(screen.getAllByText('This thread is archived').length).toBeGreaterThan(0);
});

const closeSubchat = () => click(screen.getByRole('button', { name: 'Close Side chat' }));
const draft = (key: string) => localStorage.getItem(`azito.transcript.draft.${key}`);
/** As after a reload of the page: nothing is left but what the browser keeps. */
async function reload(): Promise<void> {
  cleanup();
  resetOutbox();
  await mount();
}

describe('a start tab closed while its conversation is being made, and opened again', () => {
  const reopened = async () => {
    await mount();
    await addSubchat();
    const release = held();
    await send('go');
    await closeSubchat();
    await addSubchat();
    return release;
  };

  it('waits for the send instead of offering it again, and starts empty', async () => {
    const release = await reopened();
    expect(screen.getByRole('status')).toHaveTextContent('Sending');
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    await release();
    expect(written()).toHaveValue('');
    expect(asked()).toHaveLength(1);
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('keeps a text written for the draft since', async () => {
    const release = await reopened();
    // As another tab of the browser writes it.
    localStorage.setItem('azito.transcript.draft.subchat-1', 'another');
    await release();
    expect(written()).toHaveValue('another');
  });

  it('says why the send failed, with what was written', async () => {
    let fail!: (value: unknown) => void;
    const waiting = new Promise((resolve) => { fail = resolve; });
    answer = () => waiting;
    await mount();
    await addSubchat();
    await send('go');
    await closeSubchat();
    await addSubchat();
    await act(async () => { fail({ status: 409, body: { error: 'no room' } }); });
    expect(screen.getByRole('alert')).toHaveTextContent('no room');
    expect(written()).toHaveValue('go');
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it('says in a toast that the send failed when no form is up', async () => {
    let fail!: (value: unknown) => void;
    const waiting = new Promise((resolve) => { fail = resolve; });
    answer = () => waiting;
    await mount();
    await addSubchat();
    await send('go');
    await closeSubchat();
    await act(async () => { fail({ status: 409, body: { error: 'no room' } }); });
    expect(mocks.showToast).toHaveBeenCalledWith('The conversation could not be started: no room', { error: true });
  });
});

describe('what was written in the first form of a thread', () => {
  const writeFirst = async () => {
    mocks.conversations = 0;
    await mount();
    await act(async () => { fireEvent.change(written(), { target: { value: 'left behind' } }); });
  };

  it('stays there while that form is the thread\'s', async () => {
    await writeFirst();
    await addSubchat();
    // The one behind has no name to be found by.
    expect([...document.querySelectorAll('textarea')].map((box) => box.value)).toEqual(['left behind', '']);
    expect(draft('new-thread-1')).toBe('left behind');
  });

  it('comes into the side chat once the thread has a conversation, also after a reload', async () => {
    await writeFirst();
    mocks.conversations = 1;
    await reload();
    await addSubchat();
    expect(written()).toHaveValue('left behind');
    expect(draft('new-thread-1')).toBeNull();
    expect(draft('subchat-1')).toBe('left behind');
  });

  it('does not take the place of what the side chat already has', async () => {
    localStorage.setItem('azito.transcript.draft.new-thread-1', 'older');
    localStorage.setItem('azito.transcript.draft.subchat-1', 'newer');
    await mount();
    await addSubchat();
    expect(written()).toHaveValue('newer');
    expect(draft('new-thread-1')).toBe('older');
  });
});

describe('the project of a side chat of a thread across projects', () => {
  const project = () => screen.getByRole('combobox', { name: 'Project', hidden: true }) as HTMLSelectElement;
  const chooseAndWrite = async () => {
    mocks.across = true;
    await mount();
    await addSubchat();
    await act(async () => { fireEvent.change(project(), { target: { value: '2' } }); });
    await act(async () => { fireEvent.change(written(), { target: { value: 'for two' } }); });
  };

  it('is the one chosen, when the form is closed and opened again and after a reload', async () => {
    await chooseAndWrite();
    await closeSubchat();
    await addSubchat();
    expect(project().value).toBe('2');
    await reload();
    expect(project().value).toBe('2');
    expect(written()).toHaveValue('for two');
  });

  it('is asked for when the chosen one is gone', async () => {
    await chooseAndWrite();
    mocks.projects = [1];
    await reload();
    expect(project().value).toBe('');
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  });

  it('is asked for when a text is there and its project is not known', async () => {
    mocks.across = true;
    localStorage.setItem('azito.transcript.draft.subchat-1', 'whose');
    await mount();
    await addSubchat();
    expect(project().value).toBe('');
  });
});

describe('the thread\'s tab closed while the first form is making its conversation', () => {
  const closedWhileSending = async () => {
    mocks.conversations = 0;
    await mount();
    const release = held();
    await send('go');
    await act(async () => { screenTabs.close('thread:1'); });
    return release;
  };

  it('sends the first message once, and a toast opens the conversation', async () => {
    const release = await closedWhileSending();
    await release();
    expect(mocks.post.mock.calls).toEqual([[9, { id: expect.any(String), text: 'go' }]]);
    expect(mocks.showToast).toHaveBeenCalledWith('Conversation started', expect.objectContaining({ error: false }));
    mocks.showToast.mock.calls[0][1].action.onClick();
    expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 1, sessionId: 9, title: 'Plan', focus: true });
  });

  it('sends it once also when the thread is opened again before the answer', async () => {
    const release = await closedWhileSending();
    await act(async () => { screenTabs.open('thread', { threadId: 1 }); });
    expect(screen.getByRole('status')).toHaveTextContent('Sending');
    await release();
    expect(asked()).toHaveLength(1);
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(written()).toHaveValue('');
  });
});

it('reads the text and the project together once an earlier send is over, and leaves what was chosen since', async () => {
  mocks.across = true;
  await mount();
  await addSubchat();
  const project = () => screen.getByRole('combobox', { name: 'Project', hidden: true }) as HTMLSelectElement;
  await act(async () => { fireEvent.change(project(), { target: { value: '1' } }); });
  const release = held();
  await send('for one');
  await closeSubchat();
  await addSubchat();
  // Another tab of the browser writes the next one meanwhile, for another project.
  localStorage.setItem('azito.transcript.draft.subchat-1', 'for two');
  localStorage.setItem('azito.transcript.draftChoices.subchat-1', JSON.stringify({ projectId: 2, serverName: 'local', cwd: '/w' }));
  await release();
  expect(written()).toHaveValue('for two');
  expect(project().value).toBe('2');
  expect(JSON.parse(localStorage.getItem('azito.transcript.draftChoices.subchat-1')!).projectId).toBe(2);
});
