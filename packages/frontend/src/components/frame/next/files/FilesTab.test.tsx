import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../../../i18n';
import { callApiAt, callApiWithStatusAt } from '../../../../api/contractClient';
import { ConfirmProvider } from '../../../../hooks/useConfirm';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import { FileUploadProvider } from '../../../files/upload/FileUploadProvider';
import { ThreadContext, type ThreadContextValue } from '../../../threads/threadChatContext';
import type { TabData } from '../tabs/tabTypes';
import FilesTab from './FilesTab';

const mocks = vi.hoisted(() => ({
  readOnly: false,
  chats: [] as { id: number; projectId: number; serverName: string; cwd: string }[],
  chatsRead: true,
  /** The width the body of the tab is drawn at. */
  width: 900,
  resized: new Set<() => void>(),
}));

vi.mock('../../../../api/contractClient', () => ({
  callApiWithStatusAt: vi.fn(),
  callApiWithStatus: vi.fn(),
  callApiAt: vi.fn(),
  contractPathAt: (_key: string, path: string) => path,
}));
vi.mock('../../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../../../hooks/useChatSessions', () => ({ useChatSessions: () => mocks.chats, useChatSessionsRead: () => mocks.chatsRead }));
vi.mock('../../../../hooks/useServerStatuses', () => {
  const servers = ['local', 'other'].map((name) => ({ name, type: 'local', hostProfile: { platform: 'linux', arch: 'x64' } }));
  const value = { servers, serversLoaded: true, serversError: null, refresh: () => {} };
  return { useServerStatuses: () => value };
});
vi.mock('../../../../hooks/useWorkspaceCatalog', () => {
  const value = { allProjects: [{ id: 1, name: 'alpha' }, { id: 2, name: 'beta' }], projectsLoaded: true, error: null, refresh: () => Promise.resolve() };
  return { useWorkspaceCatalog: () => value };
});
vi.mock('../../../../hooks/useToast', () => {
  const value = { showToast: () => {} };
  return { useToast: () => value };
});
vi.mock('../../../editor/CodeEditorView', () => ({
  default: ({ value, onChange }: { value: string; onChange: (next: string) => void }) => <textarea aria-label="editor" value={value} onChange={(e) => onChange(e.target.value)} />,
}));
vi.mock('../../../editor/EditorStatusBar', () => ({ default: () => null }));
// The list of the storage has its own tests; here, what it tells the tab.
vi.mock('../../../StoragePanel', () => ({
  default: ({ projectId, activeTabId, onFilePreview, onChange }: {
    projectId: number;
    activeTabId: string | null;
    onFilePreview: (file: { key: string; originalName: string }) => void;
    onChange: (change: { from: string; to: string | null; name?: string; isFolder: boolean }) => void;
  }) => (
    <>
      <p>storage of {projectId}, open {activeTabId ?? 'nothing'}</p>
      <button type="button" onClick={() => onFilePreview({ key: `projects/${projectId}/docs/1_a.md`, originalName: 'a.md' })}>pick</button>
      <button type="button" onClick={() => onChange({ from: 'docs/1_a.md', to: 'docs/1_a.md', name: 'b.md', isFolder: false })}>rename it</button>
      <button type="button" onClick={() => onChange({ from: 'docs/', to: null, isFolder: true })}>delete its folder</button>
    </>
  ),
}));
vi.mock('../../../StorageFilePreview', () => ({
  default: function Preview({ originalName, onDirtyChange }: { originalName: string; onDirtyChange: (dirty: boolean) => void }) {
    const [value, setValue] = useState('');
    return (
      <>
        <p>preview of {originalName}</p>
        <input aria-label="stored text" value={value} onChange={(e) => { setValue(e.target.value); onDirtyChange(e.target.value !== ''); }} />
      </>
    );
  },
}));

interface Answer { status: number; body: unknown }
interface Call { key: string; path: string; body?: Record<string, unknown> }

/** The files of each server, by path. */
let disks: Record<string, Map<string, string>>;
let calls: Call[];
/** Requests whose key and path match are answered when the test says so. */
let held: { match: (call: Call) => boolean; release: () => void }[];
let holding: ((call: Call) => boolean) | null;
let override: ((call: Call) => Answer | undefined) | null;

const serverOf = (path: string) => decodeURIComponent(path.split('/')[2]);
const queryOf = (path: string, name: string) => new URLSearchParams(path.slice(path.indexOf('?'))).get(name)!;

function answer(call: Call): Answer {
  const given = override?.(call);
  if (given) return given;
  const { key, path, body } = call;
  if (key === 'GET /api/projects/:id/servers') {
    return { status: 200, body: ['local', 'other'].map((serverName) => ({ serverName, workingDirectory: '/work' })) };
  }
  const disk = disks[serverOf(path)];
  if (key === 'GET /api/servers/:name/files') {
    const dir = `${queryOf(path, 'path')}/`;
    const names = [...disk.keys()].filter((file) => file.startsWith(dir)).map((file) => file.slice(dir.length).split('/')[0]);
    return {
      status: 200,
      body: [...new Set(names)].sort().map((name) => ({ name, path: dir + name, type: disk.has(dir + name) ? 'file' : 'directory', size: 1 })),
    };
  }
  if (key === 'GET /api/servers/:name/files/content') {
    const content = disk.get(queryOf(path, 'path'));
    return content === undefined ? { status: 404, body: { error: 'File not found' } } : { status: 200, body: { content, language: 'text', mtime: 1, hash: 'h' } };
  }
  if (key === 'PUT /api/servers/:name/files/content') {
    const file = body!.path as string;
    if (!disk.has(file) && !body!.force) return { status: 409, body: { error: 'conflict', currentMtime: null } };
    disk.set(file, body!.content as string);
    return { status: 200, body: { mtime: 2, hash: 'i' } };
  }
  if (key === 'DELETE /api/servers/:name/files') {
    disk.delete(body!.path as string);
    return { status: 200, body: { ok: true } };
  }
  if (key === 'PATCH /api/servers/:name/files') {
    const from = body!.path as string;
    const to = from.slice(0, from.lastIndexOf('/') + 1) + (body!.newName as string);
    disk.set(to, disk.get(from)!);
    disk.delete(from);
    return { status: 200, body: { ok: true } };
  }
  throw new Error(`unexpected request ${key}`);
}

function send(key: string, path: string, options?: { body?: Record<string, unknown> }): Promise<Answer> {
  const call = { key, path, body: options?.body };
  calls.push(call);
  if (!holding?.(call)) return Promise.resolve(answer(call));
  return new Promise((resolve) => { held.push({ match: holding!, release: () => resolve(answer(call)) }); });
}

const release = () => act(async () => {
  holding = null;
  for (const request of held.splice(0)) request.release();
});

const thread = {
  id: 7, projectId: 1, mainSessionId: 3, conversationList: [{ id: 3, projectId: 1 }], subthreads: [],
} as unknown as ThreadContextValue['thread'];

let data: TabData['files'];
let setData: (next: TabData['files']) => void;
const dirty = vi.fn();
const open = vi.fn();

function Tab({ initial }: { initial: TabData['files'] }) {
  const [value, setValue] = useState(initial);
  data = value;
  setData = setValue;
  return <FilesTab data={value} isVisible open={open} setData={setValue} setDirty={dirty} close={() => {}} replace={vi.fn()} setTitle={() => {}} setWatched={() => {}} setHidesRow={() => {}} closeThrough={() => {}} />;
}

const NEW: TabData['files'] = { id: 'x', threadId: 7, source: 'folder' };

function mount(initial: Partial<TabData['files']> = {}, context: Partial<ThreadContextValue> = {}) {
  return render(
    <HotkeyProvider><ConfirmProvider>
      <FileUploadProvider>
        <ThreadContext.Provider value={{ thread, gone: false, refresh: () => {}, renderChat: () => null, chatSlot: () => null, ...context }}>
          <Tab initial={{ ...NEW, ...initial }} />
        </ThreadContext.Provider>
      </FileUploadProvider>
    </ConfirmProvider></HotkeyProvider>,
  );
}

const AT_WORK = { projectId: 1, serverName: 'local', root: '/work' };
const row = (name: string) => screen.getByText(name, { selector: '.row-hover span' }).closest<HTMLElement>('.row-hover')!;
const listed = () => [...document.querySelectorAll('.files-list .row-hover')].map((element) => element.textContent!.replace(/1B$/, ''));
const press = async (name: string) => { await act(async () => { fireEvent.click(row(name)); }); };
const editor = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'editor' });
const type = (value: string) => fireEvent.change(editor(), { target: { value } });
const save = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
const dialog = () => screen.queryByRole('alertdialog');
const answerDialog = async (name: string) => act(async () => { fireEvent.click(within(dialog()!).getByRole('button', { name })); });
const stay = () => act(async () => { fireEvent.keyDown(dialog()!, { key: 'Escape' }); });
const chooseServer = (name: string) => act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Server' }), { target: { value: name } }); });
const fromMenu = async (file: string, item: string) => {
  fireEvent.contextMenu(row(file));
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: item })); });
};
const remove = async (file: string) => {
  await fromMenu(file, 'Delete');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Delete$/ })); });
};
const rename = async (file: string, to: string) => {
  await fromMenu(file, 'Rename');
  const field = screen.getByDisplayValue(file);
  fireEvent.change(field, { target: { value: to } });
  await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }); });
};
/** Opens `a.txt` in the folder of the main conversation. */
async function openA() {
  const view = mount();
  await waitFor(() => expect(listed()).toEqual(['a.txt', 'b.txt']));
  await press('a.txt');
  await waitFor(() => expect(editor()).toHaveValue('A'));
  return view;
}

beforeEach(async () => {
  disks = {
    local: new Map([['/work/a.txt', 'A'], ['/work/b.txt', 'B']]),
    other: new Map([['/work/a.txt', 'other A'], ['/work/c.txt', 'C']]),
  };
  calls = [];
  held = [];
  holding = null;
  override = null;
  localStorage.clear();
  dirty.mockClear();
  vi.mocked(callApiAt).mockClear();
  mocks.readOnly = false;
  mocks.chats = [{ id: 3, projectId: 1, serverName: 'local', cwd: '/work' }];
  mocks.chatsRead = true;
  mocks.width = 900;
  mocks.resized.clear();
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: () => void) {}
    observe() { mocks.resized.add(this.callback); }
    disconnect() { mocks.resized.delete(this.callback); }
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.classList.contains('files-body') ? mocks.width : 0;
    return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: width ? 600 : 0, width, height: width ? 600 : 0, toJSON: () => ({}) };
  });
  vi.mocked(callApiWithStatusAt).mockImplementation(send as typeof callApiWithStatusAt);
  vi.mocked(callApiAt).mockImplementation((async (key: string) => (key === 'GET /api/servers/:name/git/worktrees' ? { worktrees: [] } : [])) as typeof callApiAt);
  await i18n.changeLanguage('en');
});

describe('where a files tab starts', () => {
  it('starts at the folder of the main conversation, and keeps it', async () => {
    mocks.chats = [{ id: 3, projectId: 1, serverName: 'other', cwd: '/work' }];
    mount();
    await waitFor(() => expect(listed()).toEqual(['a.txt', 'c.txt']));
    expect(data.place).toEqual({ projectId: 1, serverName: 'other', root: '/work' });
    expect(screen.getByText('Choose a file in the list on the left')).toBeInTheDocument();
  });

  it('waits for the conversations before it falls back to the project', async () => {
    mocks.chatsRead = false;
    mocks.chats = [];
    mount();
    await act(async () => {});
    expect(data.place).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('starts at the first server of the project when there is no conversation', async () => {
    mocks.chats = [];
    mount();
    await waitFor(() => expect(data.place).toEqual(AT_WORK));
  });

  it('asks for a project in a thread across projects with nothing to go by', async () => {
    mocks.chats = [];
    mount({}, { thread: { ...thread, projectId: null, mainSessionId: null, conversationList: [] } });
    await waitFor(() => expect(document.querySelector('.files-list')).toHaveTextContent('Choose a project'));
    expect(calls).toEqual([]);
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: '2' } }); });
    await waitFor(() => expect(data.place).toEqual({ projectId: 2, serverName: 'local', root: '/work', outside: true }));
  });

  it('says a project that left the thread is not there, and goes nowhere else', async () => {
    mount({ place: { projectId: 2, serverName: 'local', root: '/work' } });
    expect(await screen.findByText('This project was not found')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveDisplayValue('Not found');
    expect(data.place?.projectId).toBe(2);
  });

  it('fills the folder of a saved place that lost it', async () => {
    // What a read key leaves of a saved tab: the server, without the folder.
    mount({ place: { projectId: 1, serverName: 'other' } });
    await waitFor(() => expect(listed()).toEqual(['a.txt', 'c.txt']));
    expect(data.place).toEqual({ projectId: 1, serverName: 'other', root: '/work' });
  });

  it('says the server of such a place is not there, and offers another', async () => {
    mount({ place: { projectId: 1, serverName: 'removed' } });
    expect(await screen.findByText('This project has no server “removed”')).toBeInTheDocument();
    expect(data.place).toEqual({ projectId: 1, serverName: 'removed' });
    await chooseServer('local');
    await waitFor(() => expect(listed()).toEqual(['a.txt', 'b.txt']));
  });

  it('asks for nothing on a read device', async () => {
    mocks.readOnly = true;
    mount({ place: AT_WORK, path: '/work/a.txt' });
    await act(async () => {});
    expect(calls).toEqual([]);
    expect(callApiAt).not.toHaveBeenCalled();
  });
});

describe('leaving an unsaved edit', () => {
  it('asks once, and leaves all as it was when told to stay', async () => {
    await openA();
    type('mine');
    await press('b.txt');
    await press('b.txt');
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    await stay();
    await waitFor(() => expect(dialog()).not.toBeInTheDocument());
    expect(data.path).toBe('/work/a.txt');
    expect(editor()).toHaveValue('mine');
    expect(row('a.txt')).toHaveClass('row-selected');
    expect(row('b.txt')).not.toHaveClass('row-selected');
    expect(dirty).toHaveBeenLastCalledWith(true, ['a.txt']);
  });

  it('opens the other file once the edit is given up', async () => {
    await openA();
    type('mine');
    await press('b.txt');
    await answerDialog('Discard and open');
    await waitFor(() => expect(editor()).toHaveValue('B'));
    expect(dirty.mock.lastCall![0]).toBe(false);
    expect(disks.local.get('/work/a.txt')).toBe('A');
  });

  it('asks before another project, server or face, and keeps them when told to stay', async () => {
    await openA();
    type('mine');
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: '2' } }); });
    await stay();
    await waitFor(() => expect(dialog()).not.toBeInTheDocument());
    await chooseServer('other');
    await stay();
    await waitFor(() => expect(dialog()).not.toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Storage' })); });
    await stay();
    expect(data).toMatchObject({ source: 'folder', place: AT_WORK, path: '/work/a.txt' });
    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveValue('1');
    expect(screen.getByRole('combobox', { name: 'Server' })).toHaveValue('local');
    expect(editor()).toHaveValue('mine');
  });

  it('keeps the edit while the list is put away and the tab gets narrow', async () => {
    await openA();
    type('mine');
    const field = editor();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Hide list' })); });
    expect(data.listHidden).toBe(true);
    await act(async () => {
      mocks.width = 400;
      mocks.resized.forEach((resized) => resized());
    });
    expect(document.querySelector('.files-tab')).toHaveClass('is-narrow');
    expect(editor()).toBe(field);
    expect(field).toHaveValue('mine');
  });

  it('shows one of the two in a narrow tab: a chosen file leads on, the button leads back', async () => {
    mocks.width = 400;
    mount();
    await waitFor(() => expect(listed()).toEqual(['a.txt', 'b.txt']));
    await press('a.txt');
    expect(document.querySelector('.files-list')).toHaveAttribute('inert');
    expect(document.querySelector('.files-content')).not.toHaveAttribute('inert');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show list' })); });
    expect(document.querySelector('.files-list')).not.toHaveAttribute('inert');
    expect(document.querySelector('.files-content')).toHaveAttribute('inert');
    expect(data.listHidden).toBeUndefined();
  });
});

describe('a list that moves while it is pressed', () => {
  it('opens the file that was pressed, not the one that came to its place', async () => {
    mount();
    await waitFor(() => expect(listed()).toEqual(['a.txt', 'b.txt']));
    // Read again, answered while the finger is down.
    holding = (call) => call.key === 'GET /api/servers/:name/files';
    disks.local.set('/work/0.txt', '0');
    await act(async () => { fireEvent.click(screen.getByTitle('Refresh')); });
    // jsdom has no PointerEvent: a mouse event of that type carries the place.
    fireEvent(row('b.txt'), new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }));
    await release();
    await waitFor(() => expect(listed()).toEqual(['0.txt', 'a.txt', 'b.txt']));
    fireEvent.pointerUp(row('a.txt'));
    await act(async () => { fireEvent.click(row('a.txt'), { clientX: 10, clientY: 10 }); });
    expect(data.path).toBe('/work/b.txt');
  });
});

describe('the list by the keyboard', () => {
  it('opens a file with Enter', async () => {
    mount();
    await waitFor(() => expect(listed()).toEqual(['a.txt', 'b.txt']));
    const file = screen.getByRole('button', { name: /^b\.txt/ });
    expect(file).toHaveAttribute('tabindex', '0');
    await act(async () => { fireEvent.keyDown(file, { key: 'Enter' }); });
    await waitFor(() => expect(editor()).toHaveValue('B'));
    expect(file).toHaveAttribute('aria-current', 'true');
  });
});

describe('a file deleted or renamed in the list', () => {
  it('says the file is not there', async () => {
    await openA();
    await remove('a.txt');
    expect(screen.getByText('This file is not there')).toBeInTheDocument();
    expect(data.path).toBeUndefined();
  });

  it('keeps an edit of a deleted file, and says that saving makes it again before it does', async () => {
    await openA();
    type('mine');
    await remove('a.txt');
    expect(screen.getByText('This file was deleted from the list. Your edit is kept.')).toBeInTheDocument();
    expect(editor()).toHaveValue('mine');
    await save();
    expect(disks.local.has('/work/a.txt')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Overwrite' })).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Recreate and save' })); });
    expect(disks.local.get('/work/a.txt')).toBe('mine');
    expect(screen.queryByText('This file was deleted from the list. Your edit is kept.')).not.toBeInTheDocument();
  });

  it('opens the new name of a renamed file', async () => {
    await openA();
    await rename('a.txt', 'z.txt');
    await waitFor(() => expect(data.path).toBe('/work/z.txt'));
    await waitFor(() => expect(editor()).toHaveValue('A'));
  });

  it('does not switch under an edit', async () => {
    await openA();
    type('mine');
    await rename('a.txt', 'z.txt');
    expect(data.path).toBe('/work/a.txt');
    expect(editor()).toHaveValue('mine');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open under the new name' })); });
    await answerDialog('Discard and open');
    await waitFor(() => expect(editor()).toHaveValue('A'));
    expect(data.path).toBe('/work/z.txt');
  });
});

describe('a file that moves again under an edit', () => {
  it('is followed to its last name, and forgotten when it comes back', async () => {
    await openA();
    type('mine');
    await rename('a.txt', 'y.txt');
    await rename('y.txt', 'z.txt');
    expect(screen.getByText(/This file is now “z.txt”/)).toBeInTheDocument();
    await rename('z.txt', 'a.txt');
    expect(screen.queryByText(/This file is now/)).not.toBeInTheDocument();
    expect(editor()).toHaveValue('mine');
  });
});

describe('an answer that comes after the place was left', () => {
  /** On `other`, with its a.txt open. */
  async function moveToOther() {
    await chooseServer('other');
    await waitFor(() => expect(listed()).toEqual(['a.txt', 'c.txt']));
    await press('a.txt');
    await waitFor(() => expect(editor()).toHaveValue('other A'));
  }

  it('is not put into the list', async () => {
    holding = (call) => call.key === 'GET /api/servers/:name/files' && serverOf(call.path) === 'local';
    mount();
    await waitFor(() => expect(held).toHaveLength(1));
    await chooseServer('other');
    await waitFor(() => expect(listed()).toEqual(['a.txt', 'c.txt']));
    await release();
    expect(listed()).toEqual(['a.txt', 'c.txt']);
  });

  it('is not put into the file on screen', async () => {
    mount();
    await waitFor(() => expect(listed()).toEqual(['a.txt', 'b.txt']));
    holding = (call) => call.key === 'GET /api/servers/:name/files/content' && serverOf(call.path) === 'local';
    await press('a.txt');
    await waitFor(() => expect(held).toHaveLength(1));
    await moveToOther();
    await release();
    expect(editor()).toHaveValue('other A');
  });

  it('of a save touches the file it was for alone', async () => {
    await openA();
    type('mine');
    holding = (call) => call.key === 'PUT /api/servers/:name/files/content';
    await save();
    await chooseServer('other');
    await answerDialog('Discard and open');
    await waitFor(() => expect(listed()).toEqual(['a.txt', 'c.txt']));
    await press('a.txt');
    await waitFor(() => expect(editor()).toHaveValue('other A'));
    type('theirs');
    await release();
    expect(disks.local.get('/work/a.txt')).toBe('mine');
    expect(disks.other.get('/work/a.txt')).toBe('other A');
    expect(editor()).toHaveValue('theirs');
    expect(dirty).toHaveBeenLastCalledWith(true, ['a.txt']);
  });

  it.each([
    ['rename', () => rename('a.txt', 'z.txt'), 'PATCH /api/servers/:name/files'],
    ['delete', () => remove('a.txt'), 'DELETE /api/servers/:name/files'],
  ])('of a %s leaves the file of the same path on screen', async (_name, change, key) => {
    await openA();
    holding = (call) => call.key === key;
    await change();
    await moveToOther();
    await release();
    expect(data.path).toBe('/work/a.txt');
    expect(editor()).toHaveValue('other A');
    expect(screen.queryByText('This file is not there')).not.toBeInTheDocument();
    expect(listed()).toEqual(['a.txt', 'c.txt']);
  });
});

describe('a folder outside the working directory', () => {
  it('says why a save was refused and offers the working directory, keeping the edit', async () => {
    disks.local.set('/away/d.txt', 'D');
    override = (call) => (call.key === 'PUT /api/servers/:name/files/content' ? { status: 400, body: { error: 'target path escapes the allowed directory' } } : undefined);
    mount({ place: { ...AT_WORK, root: '/away' } });
    await waitFor(() => expect(listed()).toEqual(['d.txt']));
    await press('d.txt');
    await waitFor(() => expect(editor()).toHaveValue('D'));
    type('mine');
    await save();
    expect(screen.getByText(/saving, creating and searching work only inside/)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go to the working directory' })); });
    await waitFor(() => expect(listed()).toEqual(['a.txt', 'b.txt']));
    expect(dialog()).not.toBeInTheDocument();
    expect(editor()).toHaveValue('mine');
    expect(data).toMatchObject({ place: AT_WORK, path: '/away/d.txt' });
    await save();
    expect(screen.getByText(/saving, creating and searching work only inside/)).toBeInTheDocument();
    await press('a.txt');
    await answerDialog('Discard and open');
    expect(screen.queryByText(/saving, creating and searching work only inside/)).not.toBeInTheDocument();
  });
});

describe('a folder that cannot be listed', () => {
  it('says why, offers another try, and keeps the open edit', async () => {
    await openA();
    type('mine');
    override = (call) => (call.key === 'GET /api/servers/:name/files' ? { status: 500, body: { error: 'unreachable host' } } : undefined);
    await act(async () => { setData({ ...data, place: { ...AT_WORK, root: '/gone' } }); });
    expect(await screen.findByText('This folder cannot be opened')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose a place again' })).toBeInTheDocument();
    expect(editor()).toHaveValue('mine');
  });
});

describe('a working tree removed while it is listed', () => {
  it('says why and offers another place over what was listed, keeping the edit', async () => {
    await openA();
    type('mine');
    override = (call) => (call.key === 'GET /api/servers/:name/files' ? { status: 404, body: { error: 'Directory not found' } } : undefined);
    await act(async () => { fireEvent.click(screen.getByTitle('Refresh')); });
    expect(await screen.findByText('This folder cannot be opened')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose a place again' })).toBeInTheDocument();
    expect(screen.getByText('Directory not found')).toBeInTheDocument();
    expect(editor()).toHaveValue('mine');
    override = null;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); });
    await waitFor(() => expect(screen.queryByText('This folder cannot be opened')).not.toBeInTheDocument());
  });
});

describe('the storage face', () => {
  const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

  it('shows the chosen file, follows its new name, and says when it is gone', async () => {
    mount({ source: 'storage', place: AT_WORK });
    await waitFor(() => expect(screen.getByText('storage of 1, open nothing')).toBeInTheDocument());
    await click('pick');
    expect(screen.getByText('preview of a.md')).toBeInTheDocument();
    expect(screen.getByText('storage of 1, open storage-file:1:docs/1_a.md')).toBeInTheDocument();
    await click('rename it');
    expect(screen.getByText('preview of b.md')).toBeInTheDocument();
    await click('delete its folder');
    expect(screen.getByText('This file is not there')).toBeInTheDocument();
    expect(data.storageKey).toBeUndefined();
  });

  it('drops the edit that was given up when the renamed file is opened', async () => {
    mount({ source: 'storage', place: AT_WORK });
    await waitFor(() => expect(screen.getByText('storage of 1, open nothing')).toBeInTheDocument());
    await click('pick');
    fireEvent.change(screen.getByRole('textbox', { name: 'stored text' }), { target: { value: 'mine' } });
    await click('rename it');
    expect(screen.getByText('preview of a.md')).toBeInTheDocument();
    await click('Open under the new name');
    await answerDialog('Discard and open');
    expect(screen.getByText('preview of b.md')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'stored text' })).toHaveValue('');
  });
});
