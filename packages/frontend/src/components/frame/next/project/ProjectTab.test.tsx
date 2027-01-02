// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import { MemoryRouter } from 'react-router-dom';
import '../../../../i18n';
import { callApiAt, callApiWithStatus, callApiWithStatusAt } from '../../../../api/contractClient';
import { ConfirmProvider } from '../../../../hooks/useConfirm';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import { FileUploadProvider } from '../../../files/upload/FileUploadProvider';
import { panelDomId } from '../tabs/domIds';
import type { TabData } from '../tabs/tabTypes';
import ProjectTab from './ProjectTab';

const mocks = vi.hoisted(() => ({
  readOnly: false,
  projects: [{ id: 1, name: 'alpha' }],
  newThread: vi.fn(),
  openThread: vi.fn(),
  settingsUsed: vi.fn(),
}));

vi.mock('../../../../api/contractClient', () => ({
  callApiWithStatusAt: vi.fn(),
  callApiWithStatus: vi.fn(),
  callApiAt: vi.fn(),
  contractPathAt: (_key: string, path: string) => path,
}));
vi.mock('../../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../../../hooks/useChatSessions', () => ({ useChatSessions: () => [], useChatSessionsRead: () => true }));
vi.mock('../../../../hooks/useAgentActivity', () => ({ useAgentActivity: () => ({ entries: new Map(), finishedEntries: [] }) }));
vi.mock('../../../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../../../../hooks/useServerStatuses', () => {
  const value = {
    servers: ['local', 'far'].map((name) => ({ name, type: name === 'far' ? 'ssh' : 'local', hostProfile: { platform: 'linux', arch: 'x64' } })),
    serversLoaded: true, serversError: null, refresh: () => Promise.resolve(),
  };
  return { useServerStatuses: () => value };
});
vi.mock('../../../../hooks/useWorkspaceCatalog', () => ({
  useWorkspaceCatalog: () => ({ allProjects: mocks.projects, projectsLoaded: true, error: null, refresh: () => Promise.resolve() }),
}));
vi.mock('../../../../hooks/useToast', () => {
  const value = { showToast: () => {} };
  return { useToast: () => value, useToastClearance: () => {} };
});
vi.mock('../../../editor/CodeEditorView', () => ({
  default: ({ value, onChange }: { value: string; onChange: (next: string) => void }) => <textarea aria-label="editor" value={value} onChange={(e) => onChange(e.target.value)} />,
}));
vi.mock('../../../editor/EditorStatusBar', () => ({ default: () => null }));
vi.mock('../useOpenNewThread', () => ({ useOpenNewThread: () => mocks.newThread }));
vi.mock('../useOpenThread', () => ({ useOpenThread: () => mocks.openThread }));
// Their own tests draw them; here, whether they are drawn at all.
vi.mock('../../../threads/ThreadTree', () => ({ default: ({ projectId }: { projectId: number | null }) => <p>threads of {String(projectId)}</p> }));
vi.mock('../../../ProjectSettings', () => ({
  useProjectSettings: (id: number) => { mocks.settingsUsed(id); return {}; },
  SettingsContent: () => <p>the settings</p>,
}));

interface Answer { status: number; body: unknown }

let asked: string[];
let repo: { branch: string; missing: boolean };
let serverName = 'local';
let listing: Record<string, { name: string; type: 'file' | 'directory' }[]>;
let workingDirectory: string | null = '/work';
let projectRepositories: Array<{ id: number; url: string; name: string; provider: string; owner: string; repoName: string; hasToken: boolean }> = [];
let otherProjectRepositories: typeof projectRepositories = [];
let discoveredFirst: { name: string; url: string; provider: string; owner: string; repoName: string; alreadyRegistered: boolean }[] = [];
let updateTabData: (next: Partial<TabData['project']>) => void = () => {};

function answer(path: string): Answer {
  asked.push(path);
  const url = new URL(path, 'http://hub');
  if (url.pathname === '/projects/1/servers') return { status: 200, body: [{ serverName, workingDirectory, distributionRepositoryId: null }] };
  if (url.pathname === '/projects/2/servers') return { status: 200, body: [{ serverName, workingDirectory, distributionRepositoryId: null }] };
  if (url.pathname === '/projects/1') return { status: 200, body: { id: 1, defaultBranch: 'main', repositories: projectRepositories } };
  if (url.pathname === '/projects/2') return { status: 200, body: { id: 2, defaultBranch: 'main', repositories: otherProjectRepositories } };
  if (url.pathname === '/projects/1/servers/local/discover-repositories') return { status: 200, body: { repositories: [{ relativePath: '.', absolutePath: '/work', remotes: discoveredFirst }] } };
  if (url.pathname === '/projects/2/servers/local/discover-repositories') return { status: 200, body: { repositories: [{ relativePath: '.', absolutePath: '/other', remotes: [{ name: 'origin', url: 'https://github.com/new/repository', provider: 'github', owner: 'new', repoName: 'repository', alreadyRegistered: false }] }] } };
  if (url.pathname === '/projects/1/repositories' && path.startsWith('/projects/1/repositories')) {
    projectRepositories = [{ id: 42, url: 'https://github.com/new/repository', name: 'new/repository', provider: 'github', owner: 'new', repoName: 'repository', hasToken: false }];
    return { status: 200, body: { ok: true, id: 42, reused: true } };
  }
  if (url.pathname === '/projects/1/remote-issues') return { status: 200, body: { issues: [{ number: 12, title: 'A bug', body: null, state: 'open', labels: [], user: { login: 'alice', avatarUrl: '' }, createdAt: '2026-01-01', updatedAt: '2026-01-01', htmlUrl: 'https://github.com/acme/repo/issues/12' }], hasMore: false } };
  if (url.pathname === '/projects/1/remote-issues/12') return { status: 200, body: { number: 12, title: 'A bug', body: 'unsafe? <script>bad()</script>', state: 'closed', labels: [], user: { login: 'alice', avatarUrl: '' }, createdAt: '2026-01-01', updatedAt: '2026-01-01', htmlUrl: 'https://github.com/acme/repo/issues/12' } };
  if (url.pathname === '/threads/by-issue') return { status: 200, body: { threads: [{ id: 42, title: 'Existing thread', archived: false }] } };
  if (url.pathname.endsWith('/files')) {
    const dir = url.searchParams.get('path')!;
    return { status: 200, body: (listing[dir] ?? []).map((entry) => ({ ...entry, path: `${dir}/${entry.name}`, size: 1 })) };
  }
  if (url.pathname.endsWith('/files/content')) return { status: 200, body: { content: 'one', language: 'text', mtime: 1, hash: 'h' } };
  if (url.pathname.endsWith('/git/worktrees')) return { status: 200, body: { worktrees: [{ path: '/work', branch: repo.branch, head: 'b'.repeat(40) }] } };
  if (url.pathname.endsWith('/git/commits')) return { status: 200, body: [] };
  if (url.pathname.endsWith('/git/diff')) {
    const base = url.searchParams.get('base');
    if (base && repo.missing) return { status: 500, body: { error: `git merge-base failed: fatal: Not a valid object name ${base}` } };
    const file = { file: base ? 'against-base.ts' : 'uncommitted.ts', status: 'M', additions: 1, deletions: 0, hunks: [], isBinary: false };
    return { status: 200, body: { headBranch: repo.branch, truncated: false, files: [file] } };
  }
  throw new Error(`unexpected request ${path}`);
}

let data: TabData['project'];
const open = vi.fn();
const dirty = vi.fn();

function Harness({ initial }: { initial: TabData['project'] }) {
  const [value, setValue] = useState(initial);
  data = value;
  updateTabData = (next) => setValue((current) => ({ ...current, ...next }));
  return (
    <ProjectTab
      data={value} isVisible open={open} setData={updateTabData}
      setDirty={dirty} close={() => {}} replace={vi.fn()} setTitle={() => {}} setWatched={() => {}} setHidesRow={() => {}} closeThrough={() => {}}
    />
  );
}

function mount(initial: TabData['project'] = { projectId: 1 }) {
  const tree = () => (
    <MemoryRouter><HotkeyProvider><ConfirmProvider><FileUploadProvider><Harness initial={initial} /></FileUploadProvider></ConfirmProvider></HotkeyProvider></MemoryRouter>
  );
  const view = render(tree());
  return { ...view, again: () => view.rerender(tree()) };
}

const section = (name: string) => act(async () => { fireEvent.click(screen.getByRole('tab', { name })); });
const openFile = async () => {
  const row = await screen.findByText('a.txt', { selector: '.row-hover span' });
  await act(async () => { fireEvent.click(row); });
  return screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'editor' });
};

beforeEach(async () => {
  await i18n.changeLanguage('en');
  Object.assign(window, { matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  localStorage.clear();
  Object.assign(mocks, { readOnly: false, projects: [{ id: 1, name: 'alpha' }] });
  mocks.newThread.mockReset();
  mocks.settingsUsed.mockReset();
  open.mockReset();
  dirty.mockReset();
  asked = [];
  repo = { branch: 'feat', missing: false };
  serverName = 'local';
  workingDirectory = '/work';
  listing = { '/work': [{ name: 'a.txt', type: 'file' }] };
  projectRepositories = [];
  otherProjectRepositories = [];
  discoveredFirst = [];
  updateTabData = () => {};
  vi.mocked(callApiWithStatusAt).mockImplementation((async (_key: string, path: string) => answer(path)) as never);
  vi.mocked(callApiAt).mockImplementation((async (_key: string, path: string) => answer(path).body) as never);
});

describe('the sections of a project', () => {
  it('reads project and server data once on the first repository open', async () => {
    mount({ projectId: 1, section: 'repositories' });
    await waitFor(() => expect(asked).toContain('/projects/1/servers'));
    await waitFor(() => expect(asked.filter((path) => path === '/projects/1' || path === '/projects/1/servers')).toHaveLength(2));
    expect(asked.filter((path) => path === '/projects/1' || path === '/projects/1/servers')).toEqual(['/projects/1', '/projects/1/servers']);
  });

  it('selects a discovered repository when registration reuses its existing row', async () => {
    discoveredFirst = [{ name: 'origin', url: 'https://github.com/new/repository', provider: 'github', owner: 'new', repoName: 'repository', alreadyRegistered: false }];
    mount({ projectId: 1, section: 'repositories' });
    await screen.findByRole('button', { name: 'new/repository' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'new/repository' })); });
    await waitFor(() => expect(data.repositories?.repositoryId).toBe(42));
  });
  it('starts with the files of the first working folder, and keeps the chosen one', async () => {
    mount();
    await openFile();
    expect(data.files).toMatchObject({ place: { projectId: 1, serverName: 'local', root: '/work' }, path: '/work/a.txt' });
  });

  it('marks the tab for what the files and the wiki would each lose', async () => {
    const wiki: Record<string, unknown> = {
      'GET /api/wiki/status': { available: true }, 'GET /api/projects': [{ id: 1, name: 'alpha' }],
    };
    vi.mocked(callApiWithStatus).mockImplementation((async (key: string) => ({ status: 200, body: wiki[key] ?? [] })) as never);
    mount();
    fireEvent.change(await openFile(), { target: { value: 'written' } });
    await section('Wiki');
    await act(async () => { fireEvent.click((await screen.findAllByRole('button', { name: 'New page' }))[0]); });
    const editors = await screen.findAllByRole('textbox', { name: 'editor' });
    fireEvent.change(editors[0], { target: { value: 'a page' } });
    expect(dirty).toHaveBeenLastCalledWith(true, ['a.txt', 'Wiki']);
  });

  it('keeps an edit while another section is looked at', async () => {
    mount();
    const editor = await openFile();
    fireEvent.change(editor, { target: { value: 'written' } });
    await section('Settings');
    expect(data.section).toBe('settings');
    expect(screen.getByText('the settings')).toBeInTheDocument();
    await section('Files');
    expect(editor).toBeInTheDocument();
    expect(editor.value).toBe('written');
    expect(dirty).toHaveBeenLastCalledWith(true, ['a.txt']);
  });

  it('lists the folders again when the files are seen again, keeping what is open and written', async () => {
    listing = {
      '/work': [{ name: 'sub', type: 'directory' }, { name: 'a.txt', type: 'file' }],
      '/work/sub': [{ name: 'old.txt', type: 'file' }],
    };
    mount();
    const editor = await openFile();
    fireEvent.change(editor, { target: { value: 'written' } });
    const row = (name: string) => screen.queryByText(name, { selector: '.row-hover span' });
    await act(async () => { fireEvent.click(row('sub')!); });
    await waitFor(() => expect(row('old.txt')).toBeInTheDocument());
    await section('Threads');
    listing['/work'].push({ name: 'new.txt', type: 'file' });
    listing['/work/sub'] = [{ name: 'later.txt', type: 'file' }];
    expect(row('new.txt')).not.toBeInTheDocument();
    await section('Files');
    await waitFor(() => expect(row('new.txt')).toBeInTheDocument());
    expect(row('later.txt')).toBeInTheDocument();
    expect(row('old.txt')).not.toBeInTheDocument();
    expect(editor.value).toBe('written');
  });

  it('draws a section only once it has been chosen', async () => {
    mount({ projectId: 1, section: 'threads' });
    expect(screen.getByText('threads of 1')).toBeInTheDocument();
    expect(asked).toEqual([]);
    expect(mocks.settingsUsed).not.toHaveBeenCalled();
  });

  it('has the wiki, skills, workflows and threads for all projects, and starts with the threads', () => {
    mount({});
    expect(screen.getByText('threads of null')).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Wiki', 'Skills', 'Workflows', 'Threads']);
    expect(screen.getByRole('tab', { name: 'Threads' })).toHaveAttribute('aria-selected', 'true');
  });

  it('lists the sections of a project in order, and starts with the files', () => {
    mount();
    const sections = screen.getByRole('tablist', { name: 'Project sections' });
    expect(within(sections).getAllByRole('tab').map((tab) => tab.textContent))
      .toEqual(['Wiki', 'Skills', 'Workflows', 'Files', 'Git', 'Repositories', 'Threads', 'Settings']);
    expect(screen.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
  });

  it('opens an issue in the repository section and asks for a thread with its removable reference', async () => {
    projectRepositories = [{ id: 5, url: 'https://github.com/acme/repo', name: 'repo', provider: 'github', owner: 'acme', repoName: 'repo', hasToken: false }];
    mount();
    await section('Repositories');
    await screen.findByRole('button', { name: 'repo' }, { timeout: 700 });
    await screen.findByText('A bug', { selector: '.row-hover span' }, { timeout: 700 });
    await act(async () => { fireEvent.click(screen.getByText('A bug', { selector: '.row-hover span' })); });
    await screen.findByText('unsafe?', {}, { timeout: 700 });
    expect(document.querySelector('script')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Open thread: Existing thread' }));
    expect(mocks.openThread).toHaveBeenCalledWith(expect.objectContaining({ title: 'Existing thread', focus: true }));
    // Back in sight, the issue's threads are asked for again.
    const lookups = () => asked.filter((path) => path.startsWith('/threads/by-issue')).length;
    const reads = (part: string) => asked.filter((path) => path.includes(part)).length;
    const before = lookups();
    const lists = reads('/remote-issues?');
    const details = reads('/remote-issues/12?');
    await section('Files');
    await section('Repositories');
    await waitFor(() => expect(lookups()).toBe(before + 1));
    expect(reads('/remote-issues?')).toBe(lists + 1);
    expect(reads('/remote-issues/12?')).toBe(details + 1);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Start a thread from this issue' }, { timeout: 700 })); });
    expect(mocks.newThread).toHaveBeenCalledWith(expect.objectContaining({ projectId: 1, issueReference: { provider: 'github', ref: 'acme/repo#12', url: 'https://github.com/acme/repo/issues/12', title: 'A bug' } }));
  });

  it('drops the previous project discovery results and discovers the newly selected project', async () => {
    mocks.projects = [{ id: 1, name: 'alpha' }, { id: 2, name: 'beta' }];
    projectRepositories = [{ id: 5, url: 'https://github.com/old/repository', name: 'old', provider: 'github', owner: 'old', repoName: 'repository', hasToken: false }];
    mount({ projectId: 1, section: 'repositories' });
    await screen.findByRole('button', { name: 'old' }, { timeout: 700 });
    updateTabData({ projectId: 2 });
    await screen.findByRole('button', { name: 'new/repository' }, { timeout: 700 });
    expect(screen.queryByRole('button', { name: 'old/repository' })).not.toBeInTheDocument();
  });

  it('starts a thread from the folder shown', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Start a thread here' }));
    expect(mocks.newThread).toHaveBeenCalledWith({ projectId: 1, serverName: 'local', cwd: '/work' });
  });

  it('cannot start one on a server a conversation does not run on', async () => {
    serverName = 'far';
    mount();
    expect(await screen.findByRole('button', { name: 'Start a thread here' })).toBeDisabled();
  });

  it('says a deleted project is not found, and keeps what was written', async () => {
    const view = mount();
    const editor = await openFile();
    fireEvent.change(editor, { target: { value: 'written' } });
    mocks.projects = [];
    view.again();
    expect(screen.getByRole('alert')).toHaveTextContent('This project was not found');
    expect(editor.value).toBe('written');
    expect(screen.queryByRole('button', { name: 'Start a thread here' })).not.toBeInTheDocument();
    await section('Settings');
    expect(screen.queryByText('the settings')).not.toBeInTheDocument();
    // Said once: by the section's own place, without the notice above it too.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await section('Files');
    expect(editor.value).toBe('written');
  });

  it('asks nothing on a read device', async () => {
    mocks.readOnly = true;
    mount();
    await section('Git');
    await section('Threads');
    await section('Settings');
    expect(asked).toEqual([]);
    expect(mocks.settingsUsed).not.toHaveBeenCalled();
    expect(screen.queryByText(/threads of/)).not.toBeInTheDocument();
  });
});

describe('what leads on from a section', () => {
  it.each(['Files', 'Git'])('goes to the settings from %s where no server has a working folder', async (name) => {
    workingDirectory = null;
    mount({ projectId: 1, section: name === 'Git' ? 'git' : 'files' });
    fireEvent.click(await screen.findByRole('button', { name: 'Open settings' }));
    expect(screen.getByRole('tab', { name: 'Settings' })).toHaveFocus();
    expect(data.section).toBe('settings');
    expect(screen.getByText('the settings')).toBeInTheDocument();
  });

  it.each([['Files', 'a.txt'], ['Git', 'against-base.ts']])('shows %s once a working folder has been registered there', async (name, shown) => {
    workingDirectory = null;
    mount({ projectId: 1, section: name === 'Git' ? 'git' : 'files' });
    fireEvent.click(await screen.findByRole('button', { name: 'Open settings' }));
    workingDirectory = '/work';
    const reads = () => asked.filter((path) => path === '/projects/1/servers').length;
    const before = reads();
    await section(name);
    expect(await screen.findByText(shown)).toBeInTheDocument();
    expect(reads()).toBeGreaterThan(before);
  });

  it('opens the archive from the threads', () => {
    mount({ projectId: 1, section: 'threads' });
    // The panel the screen draws for that tab.
    const panel = document.body.appendChild(Object.assign(document.createElement('div'), { id: panelDomId('', 'thread-archive'), tabIndex: -1 }));
    fireEvent.click(screen.getByRole('button', { name: 'View archive' }));
    expect(open).toHaveBeenCalledWith('thread-archive', {});
    expect(panel).toHaveFocus();
    panel.remove();
  });
});

describe('the Git view of a project', () => {
  const git: TabData['project'] = { projectId: 1, section: 'git' };

  it('compares with the default branch, and opens a diff as a tab of the screen', async () => {
    mount(git);
    fireEvent.click((await screen.findByText('against-base.ts')).closest('button')!);
    expect(data.git).toEqual({ serverName: 'local', path: '/work' });
    expect(open).toHaveBeenLastCalledWith('diff', expect.objectContaining({
      projectId: 1, serverName: 'local', path: '/work', baseBranch: 'main', untracked: true, worktree: false,
    }));
    expect(open.mock.calls.at(-1)![1]).not.toHaveProperty('threadId');
  });

  it('has no base on the default branch itself', async () => {
    repo.branch = 'main';
    mount(git);
    await screen.findByText('uncommitted.ts');
    expect(screen.getByText('Only uncommitted changes are listed')).toBeInTheDocument();
    expect(asked.some((path) => path.includes('base='))).toBe(false);
  });

  it('says so when the server has no default branch, and shows what is not committed', async () => {
    repo.missing = true;
    mount(git);
    await screen.findByText('uncommitted.ts');
    expect(screen.getByRole('status')).toHaveTextContent('The default branch main was not found');
    expect(screen.queryByText("Couldn't read the Git information")).not.toBeInTheDocument();
    await waitFor(() => expect(asked.some((path) => path.includes('/git/commits') && !path.includes('base='))).toBe(true));
  });
});

describe('a section that is seen again', () => {
  it('reads Git again, and nothing while it is away', async () => {
    mount({ projectId: 1, section: 'git' });
    await screen.findByText('against-base.ts');
    const reads = () => asked.filter((path) => path.includes('/git/diff')).length;
    const before = reads();
    await section('Threads');
    expect(reads()).toBe(before);
    await section('Git');
    await waitFor(() => expect(reads()).toBeGreaterThan(before), { timeout: 3000 });
  });
});
