import { formatMuxRef, muxRefFromTmuxTarget } from '@azito/shared';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import WindowsSection from './sections/WindowsSection';
import WorkspaceSidebarContent from '../workspace/WorkspaceSidebarContent';

const mocks = vi.hoisted(() => ({ api: vi.fn(), terminal: vi.fn(), create: vi.fn(), createFile: vi.fn(), reload: vi.fn() }));
vi.mock('../../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../hooks/useMisaoInstallOffer', () => ({ useMisaoInstallOffer: () => (_server: string, run: () => unknown) => run() }));
vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));
vi.mock('../../hooks/useTerminalLook', () => ({ ProjectTerminalLook: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../TerminalContainer', () => ({ TerminalContainer: (props: { terminalRef: unknown }) => { mocks.terminal(props.terminalRef); return <div>terminal</div>; } }));
vi.mock('./CreateSessionModal', () => ({ default: (props: { onCreate: (name: string, kind: string) => void }) => <button type="button" onClick={() => props.onCreate('dev', 'tmux')}>modal-create</button> }));
vi.mock('../files/RootSwitcher', () => ({ RootSwitcher: () => null }));
vi.mock('../files/FileSearchPanel', () => ({ FileSearchPanel: () => <div>search-panel</div> }));
vi.mock('../FileExplorer', () => ({
  default: (props: { onRefreshRef: (fn: () => void) => void; actionsRef: { current: unknown } }) => {
    useEffect(() => {
      props.onRefreshRef(mocks.reload);
      props.actionsRef.current = { createFile: mocks.createFile };
    });
    return <div>tree</div>;
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.api.mockResolvedValue({ ok: true });
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
});

const server = { name: 'local', type: 'local' } as never;
const pane = { ordinal: 1, index: 1, title: 'sh', command: 'bash', active: true };
const sessions = [{ name: 's', kind: 'tmux', windows: [
  { index: 0, name: 'one', windowId: 1, ref: formatMuxRef(muxRefFromTmuxTarget('s:0')), panes: [pane] },
  { index: 1, name: 'two', windowId: 2, ref: formatMuxRef(muxRefFromTmuxTarget('s:1')), panes: [pane] },
] }] as never;
const section = (list: never = sessions) => render(
  <WindowsSection server={server} sessions={list} refresh={vi.fn()} windowById={new Map()} taskById={new Map()} />,
);

describe('window list of a server', () => {
  it('P0081: 木でウィンドウやペインを選ぶと下の欄にその端末が出る', () => {
    section();
    expect(mocks.terminal).toHaveBeenLastCalledWith(expect.objectContaining({ windowId: 1 }));
    fireEvent.click(document.querySelector('button')!);
    fireEvent.click(screen.getAllByText('1 pane')[1]);
    expect(mocks.terminal).toHaveBeenLastCalledWith(expect.objectContaining({ windowId: 2, pane: 1 }));
    expect(screen.queryByText(/SESSIONS/)).toBeNull();
  });

  it('P0082: セッションの行の「+ Window」でそのセッションに窓を足す', async () => {
    section();
    fireEvent.click(document.querySelector('button')!);
    await act(async () => { fireEvent.click(screen.getByText('Window')); });
    expect(mocks.api).toHaveBeenCalledWith('/servers/local/mux/workspaces/s/windows', { method: 'POST', body: '{"kind":"tmux"}' });
  });

  it('P0088: セッションが無いと作成ボタンを出し、押して名前を決めると作る', async () => {
    section([] as never);
    expect(screen.getByText('windows.noSessions')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /windows.createSession/ }));
    await act(async () => { fireEvent.click(screen.getByText('modal-create')); });
    expect(mocks.api).toHaveBeenCalledWith('/servers/local/mux/workspaces', { method: 'POST', body: '{"name":"dev","kind":"tmux"}' });
  });
});

it('P0223: ファイル欄の見出しで追加・検索・差分・再読み込み・サーバー切り替えができる', async () => {
  const select = vi.fn();
  const diff = vi.fn();
  const props = {
    sidebarMode: 'files', project: { id: 1, name: 'p' }, sessionData: {}, tasks: [], selectedFileServer: 'a',
    projectServers: [{ serverName: 'a', workingDirectory: '/w' }, { serverName: 'b', workingDirectory: '/x' }],
    onSelectFileServer: select, onOpenDiff: diff, mobile: false, projectSettings: {},
  } as unknown as React.ComponentProps<typeof WorkspaceSidebarContent>;
  render(<WorkspaceSidebarContent {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'upload.add' }));
  fireEvent.click(screen.getByText('explorer.newFile'));
  expect(mocks.createFile).toHaveBeenCalled();
  fireEvent.click(screen.getByTitle('explorer.refresh'));
  expect(mocks.reload).toHaveBeenCalled();
  fireEvent.click(screen.getByTitle('sidebar.gitDiff'));
  expect(diff).toHaveBeenCalledWith('a', '/w');
  fireEvent.click(screen.getByRole('button', { name: /a ↻/ }));
  expect(select).toHaveBeenCalledWith('b');
  fireEvent.click(screen.getByTitle('sidebar.searchFiles'));
  expect(screen.getByText('search-panel')).toBeInTheDocument();
});
