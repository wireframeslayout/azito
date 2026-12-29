import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../../../i18n';
import { ConfirmProvider } from '../../../../hooks/useConfirm';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import { getUnsavedWork } from '../../unsavedWork';
import NextTabBar from './NextTabBar';
import TabHost from './TabHost';
import { TABS_KEY } from './tabsStorage';
import { useNextTabs, type NextTabs } from './useNextTabs';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  drawn: [] as string[],
  chats: [] as { id: number; number: number; title: string | null }[],
  platform: null as 'win32' | null,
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
    if (originalName === 'broken.md') throw new Error('broken');
    return <input aria-label={`edit ${originalName}`} value={value} onChange={(e) => { setValue(e.target.value); onDirtyChange(e.target.value !== ''); }} />;
  },
}));

const entry = (name: string) => ({ id: `storage-file:1:${name}`, kind: 'storage-file', title: name, openerId: null, data: { projectId: 1, filename: name, originalName: name } });

let tabs: NextTabs;
function Screen() {
  tabs = useNextTabs();
  return (
    <>
      <NextTabBar items={tabs.items} activeId={tabs.activeId} onSelect={tabs.select} onClose={tabs.close} onMove={tabs.move} />
      <TabHost tabs={tabs} />
    </>
  );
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
  Element.prototype.scrollIntoView = () => {};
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
    expect(tab('a.md')).toHaveFocus();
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
    const dataTransfer = { setData: vi.fn() };
    fireEvent.dragStart(tab('c.md'), { dataTransfer });
    fireEvent.drop(tab('a.md'), { dataTransfer });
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
      const state = useNextTabs();
      return <NextTabBar items={state.items} activeId={null} onSelect={state.select} onClose={state.close} onMove={state.move} />;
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
