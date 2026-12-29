import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { callApiWithStatus } from '../../api/contractClient';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import type { ActiveConversation } from '../../lib/taskMutationResult';
import ThreadView from './ThreadView';
import type { ThreadConversation, ThreadDetail } from './threadTypes';

const mocks = vi.hoisted(() => ({
  readOnly: false,
  confirms: [] as { title: string; message?: string }[],
  confirm: true,
  openThread: vi.fn(),
  enqueue: vi.fn((_id: number, _text: string) => true),
}));

vi.mock('../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../../hooks/useChatSessions', () => ({ useChatSessions: () => [] }));
vi.mock('../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ onOpenTask: vi.fn() }) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }), useToastClearance: () => {} }));
vi.mock('../../hooks/useConfirm', () => ({
  useConfirm: () => async (options: { title: string; message?: string }) => { mocks.confirms.push(options); return mocks.confirm; },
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
vi.mock('../../lib/chatOutbox', () => ({ enqueue: mocks.enqueue }));
vi.mock('../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.openThread }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: vi.fn() }) }));
vi.mock('../chat/ChatSessionView', () => ({
  default: (props: { sessionId: number; inPlaceOfInput?: React.ReactNode }) => <div>conversation {props.sessionId}{props.inPlaceOfInput}</div>,
}));

const chat = (id: number, more: Partial<ThreadConversation> = {}): ThreadConversation => ({
  id, number: id + 30, title: `Talk ${id}`, projectId: 1, activity: 'idle', archivedAt: null, updatedAt: `2026-01-0${id} 00:00:00`, ...more,
});
const thread = (more: Partial<ThreadDetail> = {}) => ({
  id: 612, title: 'Plan', projectId: 1, parentId: null, mainSessionId: 1, archivedAt: null, run: null, parent: null, subthreads: [],
  openActions: { confirm: 2, todo: 1 }, conversationList: [chat(1), chat(2)], ...more,
}) as unknown as ThreadDetail;
const atWork = (number: number): ActiveConversation => ({ number, title: `Talk ${number}`, running: ['responding'] });
const refused = (conversations: ActiveConversation[]) => ({ status: 409, body: { error: 'at work', code: 'conversations_active', conversations } });

let current: ThreadDetail;
/** Answers of the requests other than reading the thread, by route, in order. */
let answers: Record<string, ({ status: number; body: unknown } | Error)[]>;
const sent = (route: string) => vi.mocked(callApiWithStatus).mock.calls.filter(([called]) => called === route)
  .map(([, args]) => (args as unknown as { params: { id: string }; body?: unknown }));

function Tab() {
  const [sessionId, setSessionId] = useState<number>();
  return (
    <HotkeyProvider>
      <ThreadView threadId={612} sessionId={sessionId} isVisible onTitle={() => {}} onClose={() => {}} onSelectSession={setSessionId} />
    </HotkeyProvider>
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
const written = () => screen.getByRole('textbox', { name: 'First message' });
const write = (text: string) => act(async () => { fireEvent.change(written(), { target: { value: text } }); });
const start = () => click(screen.getByRole('button', { name: 'Start' }));

beforeEach(async () => {
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  localStorage.clear();
  await i18n.changeLanguage('en');
  current = thread();
  answers = {};
  mocks.readOnly = false;
  mocks.confirm = true;
  mocks.confirms.length = 0;
  mocks.openThread.mockClear();
  mocks.enqueue.mockReset().mockReturnValue(true);
  vi.mocked(callApiWithStatus).mockReset().mockImplementation((async (route: string) => {
    if (route === 'GET /api/threads/:id') return { status: 200, body: current };
    const next = answers[route]?.shift() ?? { status: 200, body: current };
    if (next instanceof Error) throw next;
    return next;
  }) as never);
});
afterEach(cleanup);

it('asks before archiving, also when nothing is at work, with what is left', async () => {
  await mount();
  await choose('Archive');
  expect(mocks.confirms).toHaveLength(1);
  expect(mocks.confirms[0].message).toContain('Unanswered confirmations: 2  To-dos: 1');
  expect(mocks.confirms[0].message).toContain('Conversations at work: none');
  expect(sent('POST /api/threads/:id/archive')).toEqual([{ params: { id: '612' }, body: {} }]);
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
  expect(screen.queryByRole('button', { name: 'Add a conversation' })).toBeNull();
  expect(screen.getByText('This thread is archived')).toBeInTheDocument();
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
  render(<><ThreadMenu thread={thread()} shown={2} archive={archive} onChanged={() => {}} /><Bar shown busy={false} onRestore={() => {}} />
    <Tabs conversations={[chat(1)]} selected={1} onSelect={() => {}} idPrefix="t" /></>);
  expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
  await click(screen.getByRole('button', { name: 'Thread menu' }));
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Copy link']);
});

it('keeps what was written in the form across a visit to another conversation', async () => {
  await mount();
  await click(screen.getByRole('button', { name: 'Add a conversation' }));
  await write('half');
  expect(screen.getByRole('tab', { name: /Talk 1/ })).toHaveAttribute('aria-selected', 'false');
  await click(screen.getByRole('tab', { name: /Talk 1/ }));
  await click(screen.getByRole('button', { name: 'Add a conversation' }));
  expect(written()).toHaveValue('half');
});

it('makes one conversation, and uses it again when its first message could not be kept', async () => {
  answers['POST /api/threads/:id/conversations'] = [{ status: 201, body: { id: 9, title: null } }];
  mocks.enqueue.mockReturnValueOnce(false);
  await mount();
  await click(screen.getByRole('button', { name: 'Add a conversation' }));
  await write('go');
  await start();
  await click(screen.getByRole('tab', { name: /Talk 2/ }));
  await click(screen.getByRole('button', { name: 'Add a conversation' }));
  await start();
  expect(sent('POST /api/threads/:id/conversations')).toHaveLength(1);
  expect(mocks.enqueue.mock.calls).toEqual([[9, 'go'], [9, 'go']]);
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
