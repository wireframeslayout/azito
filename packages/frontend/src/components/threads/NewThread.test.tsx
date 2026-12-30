// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectOutbox, outgoingOf, resetOutbox } from '../../lib/chatOutbox';
import { kindFor } from '../frame/next/tabs/tabKinds';
import NewThread from './NewThread';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
const mocks = vi.hoisted(() => ({
  catalog: {} as Record<string, unknown>,
  recentIds: [] as number[],
  toast: vi.fn(),
  openThread: vi.fn(),
  readOnly: false,
}));
const PROJECTS = [{ id: 1, name: 'one' }, { id: 2, name: 'two' }];
vi.mock('../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../hooks/useWorkspaceCatalog', () => ({ useWorkspaceCatalog: () => mocks.catalog }));
vi.mock('../../hooks/useProjectRail', () => ({ useProjectRail: () => ({ recentIds: mocks.recentIds }) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../frame/next/useOpenThread', () => ({ useOpenThread: () => mocks.openThread }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../chat/useStartFolders', () => ({
  useStartFolders: () => ({ loading: false, foldersLoading: false, refusal: null, error: null, refresh: () => {}, servers: [{ serverName: 'local' }], serverName: 'local', folders: [{ cwd: '/p', branch: 'main', isProjectFolder: true }] }),
  folderName: () => 'p',
}));
vi.mock('../../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [] }) }));

interface Sent { url: string; body: { projectId: number | null; conversation: { projectId: number; requestId: string }; title?: string; issueReference?: { provider?: 'github' | 'gitlab'; ref?: string; url?: string; title: string } } }
let sent: Sent[];
/** What was handed to the conversation, in order. */
let turns: { id: string; text: string }[];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
// Another conversation has been made the thread's first since.
const made = () => json(201, { id: 7, mainSessionId: 99, conversationId: 31, title: '' });
const lost = () => { throw new TypeError('Failed to fetch'); };
/** `POST /api/threads` is answered by `post`, a message to the conversation by `turn`; every read fails. */
function hub(post: () => Response | Promise<Response> = made, turn: () => Response = () => json(202, {})): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/api/threads') {
      sent.push({ url, body: JSON.parse(options!.body as string) });
      return post();
    }
    if (url === '/api/sessions/31/turns') {
      turns.push(JSON.parse(options!.body as string));
      return turn();
    }
    return json(500, {});
  }));
}
/** A hub that answers when told to. */
function slowHub(): (response: Response) => Promise<void> {
  let answer!: (response: Response) => void;
  hub(() => new Promise<Response>((resolve) => { answer = resolve; }));
  return (response) => act(async () => { answer(response); });
}

beforeEach(() => {
  sent = [];
  turns = [];
  mocks.catalog = { allProjects: PROJECTS, projectsLoaded: true, error: null, refresh: async () => {} };
  mocks.recentIds = [];
  mocks.readOnly = false;
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); localStorage.clear(); resetOutbox(); });

function show(props: Partial<Parameters<typeof NewThread>[0]> = {}) {
  const all = { isVisible: true, onPlaceTaken: vi.fn(), onMade: vi.fn(), onCancel: vi.fn(), ...props };
  const view = render(<MemoryRouter><NewThread {...all} /></MemoryRouter>);
  return { ...view, ...all, again: (next: Partial<typeof all>) => view.rerender(<MemoryRouter><NewThread {...all} {...next} /></MemoryRouter>) };
}
const box = () => screen.getByRole('textbox', { name: 'firstMessage' });
const project = () => screen.getByRole('combobox', { name: 'thread.project' }) as HTMLSelectElement;
const write = (value: string) => fireEvent.change(box(), { target: { value } });
const writeDraftBefore = (value: string) => localStorage.setItem('azito.transcript.draft.new-thread', value);
const start = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });

describe('the form of a new thread', () => {
  it('is not drawn on a read device, though its tab is still there', () => {
    mocks.readOnly = true;
    const { Body } = kindFor({ kind: 'new-thread' });
    render(<MemoryRouter><Body data={{}} isVisible open={() => {}} replace={() => {}} close={() => {}} setData={() => {}} setTitle={() => {}} setDirty={() => {}} setWatched={() => {}} /></MemoryRouter>);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByText('readOnly.hidden')).toBeInTheDocument();
  });

  it('makes the thread with the text as its first message, and remembers the project', async () => {
    hub();
    const { onMade } = show();
    write('do it');
    await start();
    expect(sent[0].body).toMatchObject({ projectId: 1, conversation: { projectId: 1 } });
    expect(onMade).toHaveBeenCalledWith({ threadId: 7, sessionId: 31 }, 'do it');
    expect(outgoingOf(31).map((message) => message.text)).toEqual(['do it']);
    expect(localStorage.getItem('azito.transcript.draft.new-thread')).toBeNull();
    expect(JSON.parse(localStorage.getItem('azito.frame.next.newThread')!)).toEqual({ v: 1, projectId: 1, cross: false });
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('shows the issue reference, removes its title with it, and never sends issue content as the first message', async () => {
    hub();
    show({ issueReference: { provider: 'github', ref: 'acme/repo#12', title: 'Issue title' } });
    expect(screen.getByText(/acme\/repo#12.*Issue title/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'common:actions.remove' }));
    expect(screen.queryByText(/acme\/repo#12.*Issue title/)).not.toBeInTheDocument();
    write('my own message');
    await start();
    expect(sent[0].body).not.toHaveProperty('title');
    expect(sent[0].body).not.toHaveProperty('issueReference');
    expect(outgoingOf(31).map((message) => message.text)).toEqual(['my own message']);
  });

  it('replaces a live issue request while keeping the unsent text', async () => {
    hub();
    const view = show({ issueReference: { provider: 'github', ref: 'acme/one#1', title: 'First' } });
    write('keep this text');
    view.again({ issueReference: { provider: 'github', ref: 'acme/two#2', title: 'Second' } });
    expect(screen.getByText(/acme\/two#2.*Second/)).toBeInTheDocument();
    expect(box()).toHaveValue('keep this text');
    await start();
    expect(sent[0].body).toMatchObject({ title: 'Second', issueReference: { ref: 'acme/two#2', title: 'Second' } });
  });

  it('restores the issue choice with a draft after reload and sends that same issue', async () => {
    hub();
    const view = show({ issueReference: { provider: 'github', ref: 'acme/repo#12', title: 'Long issue' } });
    writeDraftBefore('restore this answer');
    view.unmount();
    show();
    expect(screen.getByText(/acme\/repo#12.*Long issue/)).toBeInTheDocument();
    await start();
    expect(sent[0].body).toMatchObject({ issueReference: { provider: 'github', ref: 'acme/repo#12', title: 'Long issue' } });
  });

  it('bounds an issue title by code point and makes invisible characters visible before sending', async () => {
    hub();
    const title = `\u200b${'😀'.repeat(205)}`;
    show({ issueReference: { provider: 'github', ref: 'acme/repo#12', title } });
    write('start from this issue');
    await start();
    const sentTitle = sent[0].body.title ?? '';
    expect(sentTitle.length).toBeLessThanOrEqual(200);
    expect(sentTitle).not.toContain('\u200b');
    expect(sentTitle).toContain('⟨U+200B⟩');
  });

  it('keeps the issue reference with the written text when the form closes and opens again', async () => {
    hub();
    const reference = { provider: 'github' as const, ref: 'acme/repo#23', url: 'https://github.com/acme/repo/issues/23', title: 'Keep me linked' };
    const first = show({ issueReference: reference });
    write('draft that belongs to this issue');
    first.unmount();

    show();
    expect(box()).toHaveValue('draft that belongs to this issue');
    expect(screen.getByText(/acme\/repo#23/)).toBeInTheDocument();
    await start();
    expect(sent[0].body.issueReference).toEqual(reference);
  });

  it('clears a saved issue target for a new targetless request while keeping its message', async () => {
    hub();
    localStorage.setItem('azito.transcript.draftChoices.new-thread', JSON.stringify({
      projectId: 1, serverName: 'local', cwd: '/p', message: 'keep my message',
      issueReference: { provider: 'github', ref: 'acme/repo#26', title: 'Old issue' }, title: 'Old issue',
    }));
    show({ requestNonce: 3, clearIssueReference: true });
    expect(box()).toHaveValue('keep my message');
    expect(screen.queryByText(/acme\/repo#26/)).not.toBeInTheDocument();
    await start();
    expect(sent[0].body.issueReference).toBeUndefined();
  });

  it('keeps a removed issue reference removed through a lost answer, reload, and retry', async () => {
    hub(lost);
    const first = show({ issueReference: { provider: 'github', ref: 'acme/repo#24', title: 'Remove me' } });
    fireEvent.click(screen.getByRole('button', { name: 'common:actions.remove' }));
    write('no issue reference now');
    await start();
    expect(sent[0].body.issueReference).toBeUndefined();
    first.unmount();

    hub();
    show();
    expect(box()).toHaveValue('no issue reference now');
    expect(screen.queryByText(/acme\/repo#24/)).not.toBeInTheDocument();
    await start();
    expect(sent[1].body.issueReference).toBeUndefined();
    expect(sent[1].body.conversation.requestId).toBe(sent[0].body.conversation.requestId);
  });

  it('keeps an emoji title within the contract UTF-16 limit', async () => {
    hub();
    const title = '😀'.repeat(140);
    const reference = { provider: 'github' as const, ref: 'acme/repo#25', title };
    show({ issueReference: reference });
    write('start');
    await start();
    expect(sent[0].body.issueReference?.title.length).toBeLessThanOrEqual(200);
    const { issueReferenceSchema } = await import('../../../../contract/src/routes/threads');
    expect(issueReferenceSchema.safeParse(sent[0].body.issueReference).success).toBe(true);
  });

  it.each([
    ['the saved one', { v: 1, projectId: 2, cross: false }, [], '2'],
    ['the one last used when the saved one is gone', { v: 1, projectId: 9, cross: false }, [8, 2], '2'],
    ['the first when nothing that is there was used', null, [8], '1'],
  ])('begins with %s', (_what, saved, recent, chosen) => {
    if (saved) localStorage.setItem('azito.frame.next.newThread', JSON.stringify(saved));
    mocks.recentIds = recent;
    show();
    expect(project().value).toBe(chosen);
  });

  it('decides nothing until the projects are read, and takes the project it was asked for from', () => {
    mocks.catalog = { allProjects: [], projectsLoaded: false, error: null };
    const view = show({ projectId: 2 });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(view.onPlaceTaken).not.toHaveBeenCalled();
    mocks.catalog = { allProjects: PROJECTS, projectsLoaded: true, error: null };
    view.again({});
    expect(project().value).toBe('2');
    expect(view.onPlaceTaken).toHaveBeenCalled();
  });

  it('says why nothing can be started without a project', () => {
    mocks.catalog = { allProjects: [], projectsLoaded: true, error: null };
    show();
    expect(screen.getByText('newThread.noProjects')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'newThread.createProject' })).toBeInTheDocument();
  });

  it('keeps the text across projects and back, and asks anew for another kind of thread', async () => {
    hub(() => json(404, { error: 'no such project', code: 'project_not_found' }));
    show();
    write('kept');
    await start();
    expect(screen.getByRole('alert')).toHaveTextContent('no such project');
    fireEvent.change(project(), { target: { value: 'cross' } });
    expect(screen.getByRole('combobox', { name: 'newThread.runProject' })).toBeInTheDocument();
    expect(box()).toHaveValue('kept');
    await start();
    expect(sent[1].body).toMatchObject({ projectId: null, conversation: { projectId: 1 } });
    expect(sent[1].body.conversation.requestId).not.toBe(sent[0].body.conversation.requestId);
    fireEvent.change(project(), { target: { value: '2' } });
    expect(screen.queryByRole('combobox', { name: 'newThread.runProject' })).not.toBeInTheDocument();
    expect(box()).toHaveValue('kept');
  });

  it('takes no change while it is being sent, keeps the focus, and can be written in again after a failure', async () => {
    const answer = slowHub();
    show();
    write('sent');
    box().focus();
    await start();
    expect(box()).toHaveAttribute('readonly');
    expect(box()).not.toBeDisabled();
    expect(box()).toHaveFocus();
    await userEvent.type(box(), ' and more');
    expect(box()).toHaveValue('sent');
    for (const name of ['thread.project', 'permission.label', 'folder']) expect(screen.getByRole('combobox', { name })).not.toBeDisabled();
    fireEvent.change(project(), { target: { value: '2' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'permission.label' }), { target: { value: 'default' } });
    expect(project().value).toBe('1');
    expect(screen.getByRole('combobox', { name: 'permission.label' })).toHaveValue('bypassPermissions');
    await answer(json(404, { error: 'gone' }));
    expect(box()).not.toHaveAttribute('readonly');
    fireEvent.change(project(), { target: { value: '2' } });
    write('written again');
    expect(project().value).toBe('2');
    expect(box()).toHaveValue('written again');
  });

  it('sends what an input method is still composing when the button is pressed, and not on its Enter', async () => {
    const answer = slowHub();
    const { onMade } = show();
    fireEvent.compositionStart(box());
    write('かな');
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(sent).toHaveLength(0);
    await start();
    expect(box()).toHaveAttribute('readonly');
    await answer(made());
    expect(onMade).toHaveBeenCalledWith(expect.anything(), 'かな');
    expect(outgoingOf(31).map((message) => message.text)).toEqual(['かな']);
  });

  it('asks with the same ID for the same content, also from a form opened anew, and with another for other content', async () => {
    hub(lost);
    const first = show();
    write('kept');
    await start();
    expect(screen.getByRole('alert')).toHaveTextContent('newThread.unknown');
    first.unmount();
    // As after a reload: nothing is left but what the browser keeps.
    resetOutbox();
    const second = show();
    expect(box()).toHaveValue('kept');
    await start();
    expect(sent[1].body).toEqual(sent[0].body);
    write('changed');
    await start();
    expect(sent[2].body.conversation.requestId).not.toBe(sent[0].body.conversation.requestId);
    second.unmount();
    hub();
    show();
    await start();
    expect(sent[3].body.conversation.requestId).toBe(sent[2].body.conversation.requestId);
    expect(localStorage.getItem('azito.transcript.newRequest.new-thread')).toBeNull();
  });

  /** The first send makes the thread and cannot keep its message. */
  async function madeButNotKept() {
    const set = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.includes('outbox')) throw new Error('quota');
      set.call(this, key, value);
    });
    const first = show();
    write('later');
    await start();
    expect(screen.getByRole('alert')).toHaveTextContent('errors.cannot_keep');
    first.unmount();
    full.mockRestore();
  }

  it('asks the hub again for a thread it has made, with the settings chosen now', async () => {
    hub();
    await madeButNotKept();
    const second = show();
    fireEvent.change(screen.getByRole('combobox', { name: 'permission.label' }), { target: { value: 'default' } });
    await start();
    expect(sent[1].body.conversation).toMatchObject({ requestId: sent[0].body.conversation.requestId, permissionMode: 'default' });
    expect(second.onMade).toHaveBeenCalledWith({ threadId: 7, sessionId: 31 }, 'later');
    expect(outgoingOf(31).map((message) => message.text)).toEqual(['later']);
  });

  it('asks anew when the conversation it made has been archived since', async () => {
    hub();
    await madeButNotKept();
    let answered = 0;
    hub(() => (answered++ === 0 ? json(409, { error: 'archived', code: 'request_archived' }) : made()));
    const second = show();
    await start();
    expect(sent).toHaveLength(3);
    expect(sent[1].body.conversation.requestId).toBe(sent[0].body.conversation.requestId);
    expect(sent[2].body.conversation.requestId).not.toBe(sent[0].body.conversation.requestId);
    expect(outgoingOf(31).map((message) => message.id)).toEqual([sent[2].body.conversation.requestId]);
    expect(second.onMade).toHaveBeenCalled();
  });

  it.each([
    ['looked at', true],
    ['in the background', false],
  ])('sends one first message when two tabs of the browser send the same draft, %s', async (_what, isVisible) => {
    const answers: ((response: Response) => void)[] = [];
    hub(() => new Promise<Response>((resolve) => { answers.push(resolve); }));
    writeDraftBefore('same');
    const tabs = [show({ isVisible }), show({ isVisible })];
    for (const tab of tabs) await act(async () => { fireEvent.click(within(tab.container).getByRole('button', { name: 'start' })); });
    for (const answer of answers) await act(async () => { answer(made()); });
    const { requestId } = sent[0].body.conversation;
    expect(sent[1].body.conversation.requestId).toBe(requestId);
    expect(outgoingOf(31).map((message) => message.id)).toEqual([requestId]);
    expect(new Set(turns.map((turn) => turn.id))).toEqual(new Set(isVisible ? [] : [requestId]));
  });

  it('forgets the request it kept once the text box is emptied', async () => {
    hub(lost);
    show();
    write('kept');
    await start();
    expect(localStorage.getItem('azito.transcript.newRequest.new-thread')).toContain('kept');
    write('');
    expect(localStorage.getItem('azito.transcript.newRequest.new-thread')).toBeNull();
  });

  it.each([
    ['another tab is looked at', (view: ReturnType<typeof show>) => view.again({ isVisible: false })],
    ['its tab has been closed', (view: ReturnType<typeof show>) => view.unmount()],
  ])('sends the first message once when %s, and a view opened later does not send it again', async (_what, leave) => {
    const answer = slowHub();
    const view = show();
    write('go');
    await start();
    leave(view);
    await answer(made());
    expect(turns.map((turn) => turn.text)).toEqual(['go']);
    expect(mocks.toast).toHaveBeenCalledWith('newThread.made', expect.objectContaining({ error: false }));
    mocks.toast.mock.calls[0][1].action.onClick();
    expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 7, sessionId: 31, title: 'go', focus: true });
    const again = vi.fn(async () => ({ accepted: true as const }));
    await act(async () => { await connectOutbox(31, { post: again, refused: () => {} }); });
    expect(again).not.toHaveBeenCalled();
  });

  it.each([
    ['refused', 409],
    ['not known to have arrived', 500],
  ])('says so when the first message of a thread made in the background is %s', async (_what, status) => {
    let answer!: (response: Response) => void;
    hub(() => new Promise<Response>((resolve) => { answer = resolve; }), () => json(status, { error: 'no' }));
    const view = show();
    write('go');
    await start();
    view.again({ isVisible: false });
    await act(async () => { answer(made()); });
    expect(mocks.toast).toHaveBeenCalledWith('newThread.notSent', expect.objectContaining({ error: true, action: expect.anything() }));
    expect(mocks.toast).not.toHaveBeenCalledWith('newThread.made', expect.anything());
  });

  it('leaves the first message to the view when the form is looked at', async () => {
    hub();
    const { onMade } = show();
    write('go');
    await start();
    expect(onMade).toHaveBeenCalled();
    expect(turns).toEqual([]);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('cannot send again while the send of a closed form is under way', async () => {
    const answer = slowHub();
    const closed = show();
    write('once');
    await start();
    closed.unmount();
    show();
    expect(screen.getByRole('status')).toHaveTextContent('newThread.sending');
    expect(screen.queryByRole('button', { name: 'start' })).not.toBeInTheDocument();
    await answer(made());
    expect(box()).toHaveValue('');
    expect(sent).toHaveLength(1);
    // The closed form leaves the tab that was opened anew alone.
    expect(closed.onMade).not.toHaveBeenCalled();
  });

  it('gives the reason of a send that failed to the form opened while it was under way', async () => {
    const answer = slowHub();
    const closed = show();
    write('once');
    await start();
    closed.unmount();
    show();
    await answer(json(404, { error: 'no such project' }));
    expect(screen.getByRole('alert')).toHaveTextContent('no such project');
    expect(box()).toHaveValue('once');
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('says in a toast that a send failed when no form is up', async () => {
    const answer = slowHub();
    const closed = show();
    write('once');
    await start();
    closed.unmount();
    await answer(json(404, { error: 'no such project' }));
    expect(mocks.toast).toHaveBeenCalledWith('newThread.failed', { error: true });
  });

  it('asks for a project anew when the one the text was written for is gone', () => {
    writeDraftBefore('for nine');
    localStorage.setItem('azito.frame.next.newThread', JSON.stringify({ v: 1, projectId: 9, cross: false }));
    mocks.recentIds = [2];
    show();
    expect(screen.queryByRole('button', { name: 'start' })).not.toBeInTheDocument();
    expect(screen.getByText('newThread.chooseAgain')).toBeInTheDocument();
    expect(project().value).toBe('');
    fireEvent.change(project(), { target: { value: '2' } });
    expect(box()).toHaveValue('for nine');
    expect(project().value).toBe('2');
  });

  it('keeps the chosen server and folder where only the kind of thread changes', () => {
    writeDraftBefore('for one');
    const chosen = { projectId: 1, serverName: 'local', cwd: '/p' };
    localStorage.setItem('azito.frame.next.newThread', JSON.stringify({ v: 1, projectId: 1, cross: false }));
    localStorage.setItem('azito.transcript.draftChoices.new-thread', JSON.stringify(chosen));
    show();
    fireEvent.change(project(), { target: { value: 'cross' } });
    expect(JSON.parse(localStorage.getItem('azito.transcript.draftChoices.new-thread')!)).toMatchObject(chosen);
    fireEvent.change(project(), { target: { value: '2' } });
    expect(JSON.parse(localStorage.getItem('azito.transcript.draftChoices.new-thread')!)).toMatchObject({ projectId: 2 });
  });

  it('takes what was written since, with its project, once the send of a closed form is over', async () => {
    const answer = slowHub();
    const closed = show();
    write('for one');
    await start();
    closed.unmount();
    show();
    // Another tab of the browser writes the next one meanwhile.
    writeDraftBefore('for two');
    localStorage.setItem('azito.frame.next.newThread', JSON.stringify({ v: 1, projectId: 2, cross: false }));
    localStorage.setItem('azito.transcript.draftChoices.new-thread', JSON.stringify({ projectId: 2, serverName: 'local', cwd: '/p' }));
    await answer(made());
    expect(box()).toHaveValue('for two');
    expect(project().value).toBe('2');
    expect(JSON.parse(localStorage.getItem('azito.frame.next.newThread')!).projectId).toBe(2);
  });
});

describe('a form asked for from a folder', () => {
  const choices = () => JSON.parse(localStorage.getItem('azito.transcript.draftChoices.new-thread')!);

  it('takes the folder and leaves what is written, also when the form is already there', () => {
    const view = show();
    write('kept');
    view.again({ projectId: 2, serverName: 'local', cwd: '/p' });
    expect(box()).toHaveValue('kept');
    expect(project().value).toBe('2');
    expect(choices()).toMatchObject({ projectId: 2, serverName: 'local', cwd: '/p' });
    expect(view.onPlaceTaken).toHaveBeenCalled();
    expect(screen.queryByText('askedFolderMissing')).not.toBeInTheDocument();
  });

  it('says so when a conversation cannot start in that folder, until a folder is chosen', () => {
    show({ projectId: 1, serverName: 'local', cwd: '/elsewhere' });
    expect(screen.getByText('askedFolderMissing')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'folder' }), { target: { value: '/p' } });
    expect(screen.queryByText('askedFolderMissing')).not.toBeInTheDocument();
  });

  it('says nothing of that folder once another project is chosen', () => {
    show({ projectId: 1, serverName: 'local', cwd: '/elsewhere' });
    fireEvent.change(project(), { target: { value: '2' } });
    expect(screen.queryByText('askedFolderMissing')).not.toBeInTheDocument();
  });
});
