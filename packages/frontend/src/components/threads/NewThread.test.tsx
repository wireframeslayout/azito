// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { outgoingOf, resetOutbox } from '../../lib/chatOutbox';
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

interface Sent { url: string; body: { projectId: number | null; conversation: { projectId: number; requestId: string } } }
let sent: Sent[];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const made = () => json(201, { id: 7, mainSessionId: 31 });
const detail = () => json(200, { session: { id: 31, taskId: 7, title: null } });
/** `POST /api/threads` is answered by `post`, the read of its conversation by `read`. */
function hub(post: () => Response | Promise<Response> = made, read: () => Response = detail): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url !== '/api/threads') return read();
    sent.push({ url, body: JSON.parse(options!.body as string) });
    return post();
  }));
}

beforeEach(() => {
  sent = [];
  mocks.catalog = { allProjects: PROJECTS, projectsLoaded: true, error: null, refresh: async () => {} };
  mocks.recentIds = [];
  mocks.readOnly = false;
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); localStorage.clear(); resetOutbox(); });

function show(props: Partial<Parameters<typeof NewThread>[0]> = {}) {
  const all = { isVisible: true, onProjectTaken: vi.fn(), onMade: vi.fn(), onCancel: vi.fn(), ...props };
  const view = render(<MemoryRouter><NewThread {...all} /></MemoryRouter>);
  return { ...view, ...all, again: (next: Partial<typeof all>) => view.rerender(<MemoryRouter><NewThread {...all} {...next} /></MemoryRouter>) };
}
const box = () => screen.getByRole('textbox', { name: 'firstMessage' });
const project = () => screen.getByRole('combobox', { name: 'thread.project' }) as HTMLSelectElement;
const write = (value: string) => fireEvent.change(box(), { target: { value } });
const start = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });

describe('the form of a new thread', () => {
  it('is not drawn on a read device, though its tab is still there', () => {
    mocks.readOnly = true;
    const { Body } = kindFor({ kind: 'new-thread' });
    render(<MemoryRouter><Body data={{}} isVisible open={() => {}} replace={() => {}} close={() => {}} setData={() => {}} setTitle={() => {}} setDirty={() => {}} /></MemoryRouter>);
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
    expect(view.onProjectTaken).not.toHaveBeenCalled();
    mocks.catalog = { allProjects: PROJECTS, projectsLoaded: true, error: null };
    view.again({});
    expect(project().value).toBe('2');
    expect(view.onProjectTaken).toHaveBeenCalled();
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

  it.each([
    ['the connection is lost', () => hub(() => { throw new TypeError('Failed to fetch'); }), 'newThread.unknown'],
    ['what was made cannot be read', () => hub(made, () => json(500, {})), 'newThread.unread'],
  ])('keeps the text when %s, and sends the same request again', async (_what, answer, said) => {
    answer();
    const { onMade } = show();
    write('kept');
    await start();
    expect(screen.getByRole('alert')).toHaveTextContent(said);
    expect(box()).toHaveValue('kept');
    await start();
    expect(sent[1].body).toEqual(sent[0].body);
    expect(onMade).not.toHaveBeenCalled();
  });

  it('offers the thread from a toast when another tab is looked at', async () => {
    let answer!: (response: Response) => void;
    hub(() => new Promise<Response>((resolve) => { answer = resolve; }));
    const view = show();
    write('go');
    await start();
    view.again({ isVisible: false });
    await act(async () => { answer(made()); });
    expect(view.onMade).toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('newThread.made', { action: expect.objectContaining({ label: 'newThread.open' }) });
    mocks.toast.mock.calls[0][1].action.onClick();
    expect(mocks.openThread).toHaveBeenCalledWith({ threadId: 7, sessionId: 31, title: 'go' });
  });

  it('cannot send again while the send of a closed form is under way', async () => {
    let answer!: (response: Response) => void;
    hub(() => new Promise<Response>((resolve) => { answer = resolve; }));
    const closed = show();
    write('once');
    await start();
    closed.unmount();
    show();
    expect(screen.getByRole('status')).toHaveTextContent('newThread.sending');
    expect(screen.queryByRole('button', { name: 'start' })).not.toBeInTheDocument();
    await act(async () => { answer(made()); });
    expect(box()).toHaveValue('');
    expect(sent).toHaveLength(1);
    // The closed form leaves the tab that was opened anew alone.
    expect(closed.onMade).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledTimes(1);
  });
});
