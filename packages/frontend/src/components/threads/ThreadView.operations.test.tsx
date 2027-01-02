import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { callApiWithStatus } from '../../api/contractClient';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import type { ActiveConversation } from '../../lib/taskMutationResult';
import { READ_TIMEOUT_MS, STOP_TIMEOUT_MS } from './useThreadArchive';
import ThreadView from './ThreadView';
import type { ThreadConversation, ThreadDetail } from './threadTypes';

const mocks = vi.hoisted(() => ({
  readOnly: false,
  confirms: [] as { title: string; message?: string }[],
  confirm: true,
  openThread: vi.fn(),
  chats: [] as unknown[],
  enqueue: vi.fn((_id: number, _text: string) => true),
}));

vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [], serversLoaded: false }) }));
vi.mock('../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../../hooks/useChatSessions', () => ({ useChatSessions: () => mocks.chats }));
vi.mock('../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ onOpenTask: vi.fn() }) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useConfirm', () => ({
  useConfirm: () => async (options: { title: string; message?: string; later?: Promise<string> }) => { mocks.confirms.push(options); return mocks.confirm; },
}));
vi.mock('../../hooks/useWorkspaceCatalog', () => ({
  useWorkspaceCatalog: () => ({ allProjects: [{ id: 1, name: 'one' }, { id: 2, name: 'two' }], projectsLoaded: true, error: null, refresh: vi.fn() }),
}));
vi.mock('../../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [] }) }));
vi.mock('../chat/useStartFolders', () => ({
  folderName: (cwd: string) => cwd,
  useStartFolders: () => ({
    servers: [{ serverName: 'local' }], serverName: 'local', folders: [{ cwd: '/w', branch: null, isProjectFolder: true }],
    refusal: null, loading: false, foldersLoading: false, error: null, refresh: vi.fn(),
  }),
}));
vi.mock('../../lib/chatOutbox', () => ({ enqueue: mocks.enqueue, sendQueued: () => {} }));
vi.mock('../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.openThread }));
vi.mock('../frame/next/useOpenActions', () => ({ useOpenActions: () => vi.fn() }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: vi.fn() }) }));
vi.mock('../chat/ChatSessionView', () => ({
  default: (props: { sessionId: number; inPlaceOfInput?: React.ReactNode }) => <div>conversation {props.sessionId}{props.inPlaceOfInput}</div>,
}));

const chat = (id: number, more: Partial<ThreadConversation> = {}): ThreadConversation => ({
  id, number: id + 30, title: `Talk ${id}`, projectId: 1, activity: 'idle', archivedAt: null, updatedAt: `2026-01-0${id} 00:00:00`, ...more,
});
const thread = (more: Partial<ThreadDetail> = {}) => ({
  id: 612, title: 'Plan', projectId: 1, parentId: null, mainSessionId: 1, archivedAt: null, run: null, parent: null, subthreads: [],
  openActions: { confirm: 2, todo: 1 }, conversationList: [chat(1), chat(2)], hasAutomation: false, doneFireSubthreads: 0, ...more,
}) as unknown as ThreadDetail;
const atWork = (number: number): ActiveConversation => ({ number, title: `Talk ${number}`, running: ['responding'] });
const refused = (conversations: ActiveConversation[]) => ({ status: 409, body: { error: 'at work', code: 'conversations_active', conversations } });

let current: ThreadDetail;
/** Answers of the requests other than reading the thread, by route, in order. */
let answers: Record<string, ({ status: number; body: unknown } | Error | 'never')[]>;
const sent = (route: string) => vi.mocked(callApiWithStatus).mock.calls.filter(([called]) => called === route)
  .map(([, args]) => (args as unknown as { params: { id: string }; body?: unknown }));

function Tab() {
  const [sessionId, setSessionId] = useState<number>();
  return (
    <MemoryRouter>
      <HotkeyProvider>
        <ThreadView open={() => {}} setDirty={() => {}} setWatched={() => {}} setHidesRow={() => {}} closeThrough={() => {}} threadId={612} sessionId={sessionId} isVisible onTitle={() => {}} onClose={() => {}} onSelectSession={setSessionId} />
      </HotkeyProvider>
    </MemoryRouter>
  );
}
const mount = async () => {
  render(<Tab />);
  await act(async () => {});
};
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const choose = async (item: string) => {
  await click(screen.getByRole('button', { name: 'Thread menu' }));
  await click(screen.getByRole('menuitem', { name: item }));
};
const addSubchat = async () => {
  await click(screen.getByRole('button', { name: 'Add a tab' }));
  await click(screen.getByRole('menuitem', { name: 'Side chat' }));
};
const innerTab = (name: string) => screen.getByRole('tab', { name });
const written = () => screen.getByRole('textbox', { name: 'First message' });
const write = (text: string) => act(async () => { fireEvent.change(written(), { target: { value: text } }); });
const start = () => click(screen.getByRole('button', { name: 'Start' }));

beforeEach(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  localStorage.clear();
  await i18n.changeLanguage('en');
  current = thread();
  answers = {};
  mocks.readOnly = false;
  mocks.confirm = true;
  mocks.confirms.length = 0;
  mocks.chats = [];
  mocks.openThread.mockClear();
  mocks.enqueue.mockReset().mockReturnValue(true);
  vi.mocked(callApiWithStatus).mockReset().mockImplementation((async (route: string) => {
    if (route === 'GET /api/threads/:id') return { status: 200, body: current };
    const next = answers[route]?.shift() ?? { status: 200, body: current };
    if (next instanceof Error) throw next;
    if (next === 'never') return new Promise(() => {});
    return next;
  }) as never);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it('asks before archiving, also when nothing is at work, with what is left', async () => {
  await mount();
  await choose('Archive');
  expect(mocks.confirms).toHaveLength(1);
  expect(mocks.confirms[0].message).toContain('Unanswered confirmations: 2  To-dos: 1');
  expect(mocks.confirms[0].message).toContain('Conversations at work: none');
  expect(sent('POST /api/threads/:id/archive')).toEqual([{ params: { id: '612' }, body: {} }]);
});

it('says which automation archiving would turn off', async () => {
  answers['GET /api/automations'] = [{ status: 200, body: { automations: [{ name: 'Nightly' }] } }];
  await mount();
  await choose('Archive');
  await expect((mocks.confirms[0] as { later?: Promise<string> }).later).resolves.toContain('Its automation will be turned off:\nNightly');
  expect(vi.mocked(callApiWithStatus).mock.calls).toContainEqual(['GET /api/automations', { query: { threadId: '612' } }, expect.anything()]);
});

it('names the workflow run and its conversation that archiving would stop', async () => {
  current = thread({ run: { id: 9, status: 'running', engine: 'steps', stoppedByPerson: false, nothingMerged: false } });
  answers['GET /api/threads/:id/workflow-runs/:runId'] = [{
    status: 200,
    body: {
      number: 2, workflowLabel: 'Flow', active: true, unstopped: false, stopping: false,
      steps: [{ label: 'Plan it', partners: [{ state: 'running', sessionNumber: 6 }] }],
    },
  }];
  mocks.confirm = false;
  await mount();
  await choose('Archive');
  expect(mocks.confirms[0].message).toContain('#612 Flow (Run #2)');
  expect(mocks.confirms[0].message).toContain('W-6 — workflow step “Plan it”');
  expect(mocks.confirms[0].message).not.toContain('Conversations at work: none');
});

it('archives nothing when the person says no', async () => {
  mocks.confirm = false;
  await mount();
  await choose('Archive');
  expect(sent('POST /api/threads/:id/archive')).toEqual([]);
});

it('stops conversations only after showing them, asking the hub once more first', async () => {
  answers['POST /api/threads/:id/archive'] = [refused([atWork(31)]), refused([atWork(31)]), { status: 200, body: {} }];
  await mount();
  await choose('Archive');
  expect(mocks.confirms).toHaveLength(2);
  expect(mocks.confirms[1].message).toContain('W-31 Talk 31 — responding');
  expect(sent('POST /api/threads/:id/archive').map((call) => call.body)).toEqual([{}, {}, { endConversations: true }]);
});

it('shows the list again when another conversation began meanwhile', async () => {
  answers['POST /api/threads/:id/archive'] = [
    refused([atWork(31)]), refused([atWork(31), atWork(32)]), refused([atWork(31), atWork(32)]), { status: 200, body: {} },
  ];
  await mount();
  await choose('Archive');
  expect(mocks.confirms).toHaveLength(3);
  expect(mocks.confirms[2].message).toContain('W-32');
  expect(sent('POST /api/threads/:id/archive').map((call) => call.body)).toEqual([{}, {}, {}, { endConversations: true }]);
});

it('says why a thread could not be archived', async () => {
  answers['POST /api/threads/:id/archive'] = [{ status: 409, body: { error: 'the hub says so', code: 'terminal_occupied' } }];
  await mount();
  await choose('Archive');
  expect(screen.getByRole('alert')).toBeInTheDocument();
});

it('does not take a request without an answer to be done, and reads again', async () => {
  answers['POST /api/threads/:id/archive'] = [new TypeError('offline')];
  await mount();
  await choose('Archive');
  expect(screen.getByText(/not finished when read again/)).toBeInTheDocument();
  await click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByText(/not finished when read again/)).toBeNull();
});

it('asks to restore and archive again when a conversation was left after the thread was archived', async () => {
  answers['POST /api/threads/:id/archive'] = [{ status: 409, body: { error: 'no runner', code: 'conversations_left' } }];
  await mount();
  await choose('Archive');
  expect(screen.getByRole('alert')).toHaveTextContent('Restore it and archive it again to finish (no runner)');
});

it('offers the parent when it has to be restored first', async () => {
  current = thread({ archivedAt: 'x', parentId: 600, parent: { id: 600, title: 'Above' } });
  answers['POST /api/threads/:id/unarchive'] = [{ status: 409, body: { error: 'parent', code: 'parent_archived' } }];
  await mount();
  await click(screen.getByRole('button', { name: 'Restore' }));
  const alert = screen.getByRole('alert');
  expect(alert).toHaveTextContent('Restore the parent thread first');
  await click(within(alert).getByRole('button', { name: 'Open parent thread' }));
  expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 600, title: 'Above' });
});

it('adds nothing and renames nothing in an archived thread', async () => {
  current = thread({ archivedAt: 'x' });
  await mount();
  expect(screen.queryByRole('button', { name: 'Add a tab' })).toBeNull();
  expect(screen.getByText('This thread is archived. Restore it to continue.')).toBeInTheDocument();
  await click(screen.getByRole('button', { name: 'Thread menu' }));
  expect(screen.queryByRole('menuitem', { name: 'Rename' })).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Restore' })).toBeInTheDocument();
});

it('offers a read-only device nothing that changes the thread', async () => {
  mocks.readOnly = true;
  const { default: ThreadMenu } = await import('./ThreadMenu');
  const { default: Bar } = await import('./ThreadArchivedBar');
  const { default: Tabs } = await import('./ConversationTabs');
  const archive = { busy: null } as never;
  render(<MemoryRouter><ThreadMenu thread={thread()} shown={2} archive={archive} onChanged={() => {}} conversationItems={null} openRight={null} open={() => {}} closeThrough={() => {}} /><Bar shown busy={false} onRestore={() => {}} />
    <Tabs openRight={{ open: () => {}, isPossible: () => true }} conversations={[chat(1)]} selected={1} onSelect={() => {}} idPrefix="t" /></MemoryRouter>);
  expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
  await click(screen.getByRole('button', { name: 'Thread menu' }));
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Copy link']);
});

it('keeps what was written in the form across a visit to another conversation', async () => {
  await mount();
  await addSubchat();
  await write('half');
  await click(innerTab('Chat'));
  await click(screen.getByRole('tab', { name: /Talk 2/ }));
  await click(innerTab('Side chat'));
  expect(written()).toHaveValue('half');
  // Also once the tab has been closed.
  await click(screen.getByRole('button', { name: 'Close Side chat' }));
  await addSubchat();
  expect(written()).toHaveValue('half');
});

it('makes one conversation, and uses it again when its first message could not be kept', async () => {
  const conversation = { status: 201, body: { id: 9, title: null } };
  answers['POST /api/threads/:id/conversations'] = [conversation, conversation];
  mocks.enqueue.mockReturnValueOnce(false);
  await mount();
  await addSubchat();
  await write('go');
  await start();
  await click(innerTab('Chat'));
  await click(screen.getByRole('tab', { name: /Talk 2/ }));
  await click(innerTab('Side chat'));
  await start();
  // Asked again with the same ID, for which the hub gives the same conversation; the message keeps that ID too.
  const asked = sent('POST /api/threads/:id/conversations').map((args) => (args.body as { requestId: string }).requestId);
  expect(asked).toEqual([asked[0], asked[0]]);
  expect(mocks.enqueue.mock.calls).toEqual([[9, 'go', asked[0]], [9, 'go', asked[0]]]);
});

it('starts a side chat of a thread across projects in the project of the conversation made last', async () => {
  current = thread({ projectId: null, conversationList: [chat(1), chat(2, { projectId: 2 })] });
  await mount();
  await addSubchat();
  expect(screen.getByRole('combobox', { name: 'Project' })).toHaveValue('2');
});

it('asks a thread across projects for the project before anything is written', async () => {
  current = thread({ projectId: null, conversationList: [] });
  await mount();
  expect(screen.queryByRole('textbox')).toBeNull();
  await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: '2' } }); });
  await write('hello');
  await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: '1' } }); });
  expect(written()).toHaveValue('hello');
});

it('keeps the name that was written when renaming fails', async () => {
  answers['PATCH /api/threads/:id'] = [{ status: 500, body: { error: 'broken' } }];
  await mount();
  await choose('Rename');
  const input = screen.getByRole('textbox', { name: 'Title' });
  await act(async () => { fireEvent.change(input, { target: { value: 'Next' } }); });
  await click(screen.getByRole('button', { name: 'Save' }));
  expect(input).toHaveValue('Next');
  expect(screen.getByRole('alert')).toHaveTextContent('broken');
});

it('makes a subthread of the same project and opens it; a subthread offers none', async () => {
  answers['POST /api/threads/:id/subthreads'] = [{ status: 201, body: { id: 700, title: 'Below' } }];
  await mount();
  await choose('New subthread');
  await act(async () => { fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Below' } }); });
  await click(screen.getByRole('button', { name: 'Create' }));
  expect(sent('POST /api/threads/:id/subthreads')).toEqual([{ params: { id: '612' }, body: { title: 'Below', projectId: 1 } }]);
  expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 700, title: 'Below' });
});

it('makes the conversation on screen the first one only when it is not already', async () => {
  await mount();
  await click(screen.getByRole('button', { name: 'Thread menu' }));
  expect(screen.queryByRole('menuitem', { name: 'Open this conversation first' })).toBeNull();
  await click(screen.getByRole('button', { name: 'Thread menu' }));
  await click(screen.getByRole('tab', { name: /Talk 2/ }));
  await choose('Open this conversation first');
  expect(sent('PATCH /api/threads/:id')).toEqual([{ params: { id: '612' }, body: { mainSessionId: 2 } }]);
});

it('names the thread in both confirmations', async () => {
  answers['POST /api/threads/:id/archive'] = [refused([atWork(31)]), refused([atWork(31)]), { status: 200, body: {} }];
  await mount();
  await choose('Archive');
  expect(mocks.confirms.map((c) => c.message!.split('\n')[0])).toEqual(['#612 Plan', '#612 Plan']);
});

it('says in the first confirmation that a conversation is open in a terminal', async () => {
  current = thread({ subthreads: [{ id: 700, archivedAt: null, openActions: { confirm: 0, todo: 0 }, conversations: { open: 1, working: 0, waiting: 0 } }] as never });
  mocks.chats = [
    { id: 2, number: 32, title: 'Talk 2', taskId: 612, owner: 'cli' },
    { id: 9, number: 39, title: 'Below', taskId: 700, owner: 'cli' },
    { id: 10, number: 40, title: 'Elsewhere', taskId: 5, owner: 'cli' },
  ];
  await mount();
  await choose('Archive');
  const message = mocks.confirms[0].message!;
  expect(message).toContain('W-32 Talk 2 — open in a terminal');
  expect(message).toContain('W-39 Below — open in a terminal');
  expect(message).not.toContain('Elsewhere');
  expect(message).not.toContain('Conversations at work: none');
});

it('gives up reading the thread after a while, and can be asked again', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await mount();
  vi.mocked(callApiWithStatus).mockImplementationOnce((() => new Promise(() => {})) as never);
  await choose('Archive');
  expect(screen.getByText('Checking the thread…')).toBeInTheDocument();
  await wait(READ_TIMEOUT_MS);
  expect(screen.getByRole('alert')).toHaveTextContent('Nothing was changed');
  expect(screen.queryByText('Checking the thread…')).toBeNull();
  await choose('Archive');
  expect(sent('POST /api/threads/:id/archive')).toHaveLength(1);
});

it('waits longer than a minute for each thing to be stopped, then reads what became of it', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  answers['POST /api/threads/:id/archive'] = ['never'];
  await mount();
  await choose('Archive');
  // The thread and its two conversations.
  await wait(STOP_TIMEOUT_MS * 3 - 1000);
  expect(screen.getByText('Archiving…')).toBeInTheDocument();
  await wait(1000);
  expect(screen.getByText(/not finished when read again/)).toBeInTheDocument();
});

it('gives up waiting for a restore as well', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  current = thread({ archivedAt: 'x' });
  answers['POST /api/threads/:id/unarchive'] = ['never'];
  await mount();
  await click(screen.getByRole('button', { name: 'Restore' }));
  expect(screen.getByText('Restoring…')).toBeInTheDocument();
  await wait(STOP_TIMEOUT_MS);
  expect(screen.getByText(/not finished when read again/)).toBeInTheDocument();
});

it('does not take a thread for archived by its mark when conversations are left open', async () => {
  answers['POST /api/threads/:id/archive'] = [new TypeError('offline')];
  await mount();
  const marked = thread({ archivedAt: 'x' });
  vi.mocked(callApiWithStatus).mockImplementationOnce((async () => ({ status: 200, body: current })) as never)
    .mockImplementationOnce((async () => { current = marked; throw new TypeError('offline'); }) as never);
  await choose('Archive');
  expect(screen.getByRole('alert')).toHaveTextContent('Restore it and archive it again to finish (no answer came back)');
});
