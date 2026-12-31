import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../../../i18n';
import { ConfirmProvider } from '../../../../hooks/useConfirm';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import { getUnsavedWork } from '../../unsavedWork';
import TabPanes from './TabPanes';
import { TABS_KEY } from './tabsStorage';
import { useNextTabs, type NextTabs } from './useNextTabs';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  drawn: [] as string[],
  chats: [] as { id: number; number: number; title: string | null }[],
  platform: null as 'win32' | null,
  servers: { servers: [] as { name: string; aliases?: string[] }[], serversLoaded: false },
  setActiveTabId: vi.fn(),
  setWatchedThreadId: vi.fn(),
  threads: [] as { id: number; title: string }[],
  readOnly: false,
  projects: [] as { id: number; name: string }[],
}));

vi.mock('../../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => mocks.readOnly }));
vi.mock('../../../threads/ThreadView', () => ({ default: () => null }));
vi.mock('../../../../hooks/useServerStatuses', () => ({ useServerStatuses: () => mocks.servers }));
vi.mock('../../../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ setActiveTabId: mocks.setActiveTabId, setWatchedThreadId: mocks.setWatchedThreadId }) }));
vi.mock('../../../../hooks/useThreads', () => ({ useThreads: () => ({ threads: mocks.threads }) }));
vi.mock('../../../../hooks/useWorkspaceCatalog', () => ({
  useWorkspaceCatalog: () => ({ allProjects: mocks.projects, allTasks: [], projectsLoaded: true, error: null }),
}));
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../../../../hooks/useChatSessions', () => ({ useChatSessions: () => mocks.chats }));
vi.mock('../../../../hooks/useServerPath', async () => {
  const { serverPathApi } = await import('../../../../lib/serverPath');
  return { useServerPathApi: () => () => (mocks.platform ? serverPathApi(mocks.platform) : null) };
});
vi.mock('../../../diff', () => ({
  DiffViewer: ({ onOpenFile }: { onOpenFile: (path: string) => void }) => <button type="button" onClick={() => onOpenFile('src/a.ts')}>open src/a.ts</button>,
}));
vi.mock('../../../files/FileTabContent', () => ({ default: ({ filePath }: { filePath: string }) => <p>file {filePath}</p> }));
vi.mock('../../../StorageFilePreview', () => ({
  default: function Editor({ originalName, onDirtyChange }: { originalName: string; onDirtyChange: (dirty: boolean) => void }) {
    const [value, setValue] = useState('');
    useEffect(() => { mocks.drawn.push(originalName); }, [originalName]);
    if (originalName === 'broken.md' || value === 'crash') throw new Error('broken');
    return <input aria-label={`edit ${originalName}`} value={value} onChange={(e) => { setValue(e.target.value); onDirtyChange(e.target.value !== ''); }} />;
  },
}));

const entry = (name: string) => ({ id: `storage-file:1:${name}`, kind: 'storage-file', title: name, openerId: null, data: { projectId: 1, filename: name, originalName: name } });

let tabs: NextTabs;
function Screen() {
  tabs = useNextTabs(false);
  return <TabPanes tabs={tabs} />;
}

function mount(names: string[], active = names[0]) {
  localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs: names.map(entry), activeId: `storage-file:1:${active}` }));
  return render(<HotkeyProvider><ConfirmProvider><Screen /></ConfirmProvider></HotkeyProvider>);
}
const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(`^${name}`) });
const names = () => screen.getAllByRole('tab').map((t) => t.getAttribute('title'));
const press = (name: string, key: string, more: object = {}) => act(async () => { fireEvent.keyDown(tab(name), { key, ...more }); });
const type = (name: string, value: string) => fireEvent.change(screen.getByRole('textbox', { name: `edit ${name}` }), { target: { value } });
const unload = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

beforeEach(async () => {
  localStorage.clear();
  mocks.toast.mockClear();
  mocks.drawn = [];
  mocks.chats = [];
  mocks.platform = null;
  mocks.servers = { servers: [], serversLoaded: false };
  mocks.setActiveTabId.mockClear();
  mocks.readOnly = false;
  mocks.threads = [];
  mocks.projects = [];
  mocks.setWatchedThreadId.mockClear();
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  await i18n.changeLanguage('en');
});

describe('the tabs on screen', () => {
  it('draws only the selected tab, and keeps an edit across a visit to another', () => {
    mount(['a.md', 'b.md']);
    expect(mocks.drawn).toEqual(['a.md']);
    type('a.md', 'half');
    fireEvent.click(tab('b.md'));
    expect(mocks.drawn).toEqual(['a.md', 'b.md']);
    fireEvent.click(tab('a.md'));
    expect(screen.getByRole('textbox', { name: 'edit a.md' })).toHaveValue('half');
  });

  it('asks once before closing an unsaved tab, warns on leaving, and names it to the frame switch', async () => {
    mount(['a.md', 'b.md']);
    expect(unload()).toBe(false);
    type('a.md', 'half');
    expect(unload()).toBe(true);
    expect(getUnsavedWork()).toEqual(['a.md']);

    await act(async () => { tabs.close('storage-file:1:a.md'); tabs.close('storage-file:1:a.md'); });
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(screen.getByRole('textbox', { name: 'edit a.md' })).toHaveValue('half');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close a.md' })); });
    // Saved while being asked: the question stays, and either answer loses nothing.
    type('a.md', '');
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard and close' })); });
    expect(names()).toEqual(['b.md']);
    expect(unload()).toBe(false);
    expect(getUnsavedWork()).toEqual([]);
  });

  it('is worked with the keyboard alone', async () => {
    mount(['a.md', 'b.md', 'c.md']);
    tab('a.md').focus();
    await press('a.md', 'ArrowRight');
    expect(tab('b.md')).toHaveFocus();
    expect(tab('a.md')).toHaveAttribute('aria-selected', 'true');
    await press('b.md', 'End');
    expect(tab('c.md')).toHaveFocus();
    await press('c.md', 'ArrowLeft', { altKey: true, shiftKey: true });
    expect(names()).toEqual(['a.md', 'c.md', 'b.md']);
    expect(tab('c.md')).toHaveFocus();
    await press('c.md', 'Delete');
    expect(names()).toEqual(['a.md', 'b.md']);
    await waitFor(() => expect(tab('a.md')).toHaveFocus());
  });

  it('leaves the focus with the tab chosen after a move past the end of the row', async () => {
    mount(['a.md', 'b.md'], 'b.md');
    tab('b.md').focus();
    await press('b.md', 'ArrowRight', { altKey: true, shiftKey: true });
    tab('a.md').focus();
    await act(async () => { fireEvent.click(tab('a.md')); });
    expect(tab('a.md')).toHaveFocus();
  });

  it('is reordered by dragging a tab onto another', () => {
    mount(['a.md', 'b.md', 'c.md']);
    const places = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const index = Array.from(this.parentElement?.children ?? []).indexOf(this);
      const box = this.hasAttribute('data-tab-id') ? { x: index * 100, width: 100, height: 40 } : { x: 0, width: 1000, height: 40 };
      return { ...box, left: box.x, top: 0, y: 0, right: box.x + box.width, bottom: box.height } as DOMRect;
    });
    const dataTransfer = { setData: vi.fn(), types: ['application/x-azito-tab'] };
    fireEvent.dragStart(tab('c.md'), { dataTransfer });
    const drop = createEvent.drop(tab('a.md'), { dataTransfer });
    Object.defineProperties(drop, { clientX: { value: 10 }, clientY: { value: 0 } });
    fireEvent(tab('a.md'), drop);
    places.mockRestore();
    expect(names()).toEqual(['c.md', 'a.md', 'b.md']);
  });

  it('opens a file from a diff under the path its server writes, once the server\'s OS is known', async () => {
    const diff = { id: 'diff:win:C:\\w:HEAD', kind: 'diff', title: null, openerId: null, data: { serverName: 'win', path: 'C:\\w' } };
    localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs: [diff], activeId: diff.id }));
    const view = <HotkeyProvider><ConfirmProvider><Screen /></ConfirmProvider></HotkeyProvider>;
    const { unmount } = render(view);
    fireEvent.click(screen.getByRole('button', { name: 'open src/a.ts' }));
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    unmount();

    mocks.platform = 'win32';
    render(view);
    fireEvent.click(screen.getByRole('button', { name: 'open src/a.ts' }));
    expect(screen.getByRole('tab', { selected: true })).toHaveAttribute('title', 'a.ts');
    expect(screen.getByText('file C:\\w\\src\\a.ts')).toBeInTheDocument();
    expect(tabs.activeId).toBe('file:win:C:\\w\\src\\a.ts');
  });

  it('does not count a tab that failed as looked at, and takes its unsaved mark down, saying the edit is lost', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mount(['a.md', 'b.md']);
    type('a.md', 'half');
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith('storage-file:1:a.md');
    await act(async () => { type('a.md', 'crash'); });
    expect(screen.getByRole('alert')).toHaveTextContent('Unsaved changes were lost');
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith(null);
    expect(unload()).toBe(false);
    expect(getUnsavedWork()).toEqual([]);
    expect(screen.queryByText('Unsaved')).not.toBeInTheDocument();
    fireEvent.click(tab('b.md'));
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith('storage-file:1:b.md');
    fireEvent.click(tab('a.md'));
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith(null);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close tab' })); });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('says nothing about an edit when the failed tab had none', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mount(['broken.md']);
    expect(screen.getByRole('alert')).not.toHaveTextContent('Unsaved changes were lost');
  });

  it('moves tabs saved under a merged server\'s old name to its current one, once the list is read', async () => {
    const file = (server: string, path: string, openerId: string | null = null) =>
      ({ id: `file:${server}:${path}`, kind: 'file', title: path.slice(1), openerId, data: { serverName: server, path } });
    const diff = { id: 'diff:old:/w:HEAD', kind: 'diff', title: null, openerId: null, data: { serverName: 'old', path: '/w' } };
    const saved = [file('new', '/a'), file('old', '/a'), file('old', '/b', 'diff:old:/w:HEAD'), diff];
    localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs: saved, activeId: 'file:old:/a' }));
    mocks.servers = { servers: [{ name: 'new', aliases: ['old'] }], serversLoaded: false };
    const view = () => <HotkeyProvider><ConfirmProvider><Screen /></ConfirmProvider></HotkeyProvider>;
    const { rerender } = render(view());
    expect(tabs.activeId).toBe('file:old:/a');

    mocks.servers = { ...mocks.servers, serversLoaded: true };
    await act(async () => { rerender(view()); });
    expect(tabs.items.map((i) => i.key)).toEqual(['file:new:/a', 'file:new:/b', 'diff:new:/w:HEAD']);
    expect(tabs.activeId).toBe('file:new:/a');
    const stored = JSON.parse(localStorage.getItem(TABS_KEY)!);
    expect(stored.activeId).toBe('file:new:/a');
    expect(stored.tabs[1]).toMatchObject({ id: 'file:new:/b', openerId: 'diff:new:/w:HEAD', data: { serverName: 'new' } });
  });

  it('keeps a failure to its own tab', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mount(['broken.md', 'b.md']);
    expect(screen.getByRole('alert')).toHaveTextContent('This tab cannot be shown');
    fireEvent.click(tab('b.md'));
    expect(screen.getByRole('textbox', { name: 'edit b.md' })).toBeInTheDocument();
    fireEvent.click(tab('broken.md'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close tab' })); });
    expect(names()).toEqual(['b.md']);
  });

  it('says that a tab it cannot read cannot be opened, and closes it', async () => {
    localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs: [{ id: 'board:1', kind: 'board', title: 'Board' }], activeId: 'board:1' }));
    render(<HotkeyProvider><ConfirmProvider><Screen /></ConfirmProvider></HotkeyProvider>);
    expect(screen.getByText('This version cannot open this tab')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close tab' })); });
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  });

  it('names a conversation as it is called now, and the other titles in the language shown', async () => {
    mocks.chats = [{ id: 4, number: 4, title: 'Renamed' }];
    localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, activeId: null, tabs: [
      { id: 'chat:4', kind: 'chat', title: 'Old name', openerId: null, data: { projectId: 1, sessionId: 4 } },
      { id: 'diff:local:/w:HEAD', kind: 'diff', title: null, openerId: null, data: { serverName: 'local', path: '/w' } },
    ] }));
    const view = () => <HotkeyProvider><ConfirmProvider><Bar /></ConfirmProvider></HotkeyProvider>;
    function Bar() {
      return <TabPanes tabs={useNextTabs(false)} />;
    }
    const { unmount } = render(view());
    expect(names()).toEqual(['Renamed', 'Diff: HEAD']);
    unmount();
    await i18n.changeLanguage('ja');
    render(view());
    expect(names()[1]).toBe(i18n.t('workspace:tab.labels.diff', { base: 'HEAD' }));
  });

  it('goes on when the browser cannot save, and says so once', () => {
    mount(['a.md', 'b.md']);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    fireEvent.click(tab('b.md'));
    fireEvent.click(tab('a.md'));
    expect(tab('a.md')).toHaveAttribute('aria-selected', 'true');
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});

describe('a tab of a project', () => {
  it('follows a rename of the project, also when it is not drawn', () => {
    const project = { id: 'project:1', kind: 'project', title: 'alpha', openerId: null, data: { projectId: 1 } };
    mocks.projects = [{ id: 1, name: 'renamed' }];
    localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs: [project, entry('a.md')], activeId: 'storage-file:1:a.md' }));
    render(<HotkeyProvider><ConfirmProvider><Screen /></ConfirmProvider></HotkeyProvider>);
    expect(screen.getByRole('tab', { name: /^renamed/ })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(TABS_KEY)!).tabs[0].title).toBe('renamed');
  });
});

describe('a tab of a thread', () => {
  const thread = { id: 'thread:612', kind: 'thread', title: 'Secret plan', openerId: null, data: { threadId: 612, sessionId: 34 } };
  const show = () => {
    localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs: [thread], activeId: thread.id }));
    return render(<HotkeyProvider><ConfirmProvider><Screen /></ConfirmProvider></HotkeyProvider>);
  };

  it('counts its conversation as watched', () => {
    show();
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith('chat:34');
    act(() => tabs.setData(thread.id, { threadId: 612, sessionId: 35 }));
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith('chat:35');
  });

  const saved = () => JSON.parse(localStorage.getItem(TABS_KEY)!) as { tabs: { title: string | null; data: unknown }[] };

  it('lets go of its conversation, and counts none as watched', () => {
    show();
    act(() => tabs.setData(thread.id, { threadId: 612, sessionId: undefined }));
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith(thread.id);
    expect(saved().tabs[0].data).toEqual({ threadId: 612 });
  });

  it('keeps no saved name of a thread or a conversation on a read-only device', () => {
    mocks.readOnly = true;
    const chat = { id: 'chat:5', kind: 'chat', title: 'Secret talk', openerId: null, data: { projectId: 1, sessionId: 5 } };
    localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs: [thread, chat, entry('a.md')], activeId: 'storage-file:1:a.md' }));
    const view = render(<HotkeyProvider><ConfirmProvider><Screen /></ConfirmProvider></HotkeyProvider>);
    expect(localStorage.getItem(TABS_KEY)).not.toContain('Secret');
    expect(view.container.innerHTML).not.toContain('Secret');
    expect(saved().tabs.map((t) => t.title)).toEqual([null, null, 'a.md']);
  });

  it('watches the whole thread while its tab is in front, and none behind a global page', () => {
    show();
    expect(mocks.setWatchedThreadId).toHaveBeenLastCalledWith(612);
    function Covered() { useNextTabs(true); return null; }
    render(<HotkeyProvider><ConfirmProvider><Covered /></ConfirmProvider></HotkeyProvider>);
    expect(mocks.setWatchedThreadId).toHaveBeenLastCalledWith(null);
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith(null);
  });

  it('saves the name of the list, for a tab not drawn once the thread has left it', () => {
    mocks.threads = [{ id: 612, title: 'Renamed' }];
    localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs: [thread, entry('a.md')], activeId: 'storage-file:1:a.md' }));
    render(<HotkeyProvider><ConfirmProvider><Screen /></ConfirmProvider></HotkeyProvider>);
    expect(saved().tabs[0].title).toBe('Renamed');
  });

  it('follows the name the thread has in the list, over the saved one', () => {
    mocks.threads = [{ id: 612, title: 'Renamed' }];
    show();
    expect(screen.getByRole('tab', { name: 'Renamed' })).toBeInTheDocument();
  });

  it('keeps a newer name of the thread when only the projects are read anew', () => {
    mocks.threads = [{ id: 612, title: 'Listed' }];
    const view = show();
    act(() => tabs.setTitle(thread.id, 'Newer'));
    mocks.projects = [{ id: 1, name: 'alpha' }];
    view.rerender(<HotkeyProvider><ConfirmProvider><Screen /></ConfirmProvider></HotkeyProvider>);
    expect(saved().tabs[0].title).toBe('Newer');
  });

  it('is named by its number while the thread has no name', () => {
    show();
    act(() => tabs.setTitle(thread.id, ''));
    expect(screen.getByRole('tab', { name: '#612' })).toBeInTheDocument();
  });

  it('is named by its number alone on a read-only device', () => {
    mocks.readOnly = true;
    const { container } = show();
    expect(screen.getByRole('tab', { name: '#612' })).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('Secret plan');
  });
});
