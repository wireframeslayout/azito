import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TaskPanel from './TaskPanel';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { selectTaskTerminal } from './TaskPanel';
import { apiWithStatus } from '../../api/client';

const mocks = vi.hoisted(() => ({
  api: vi.fn(), closeGroup: vi.fn(async () => {}),
  channel: {} as Record<string, (p?: unknown) => void>,
}));
vi.mock('../../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'ja' } }) };
});
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: (h: Record<string, (p?: unknown) => void>) => { Object.assign(mocks.channel, h); return { connected: false }; } }));
vi.mock('../../hooks/useAgentActivity', () => ({ useAgentActivity: () => ({ windowIndicator: () => null, findFinished: () => undefined, entries: new Map(), activityStatus: () => null }) }));
vi.mock('../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ setFocusedTarget: () => {} }) }));
vi.mock('../../hooks/useUnitTypes', () => ({ useUnitTypes: () => ({ unitTypes: [] }), findUnitType: () => undefined }));
vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [], statuses: {}, serversError: null }) }));
vi.mock('../../hooks/useBrowserKeepalive', () => ({ useBrowserKeepalive: () => {} }));
vi.mock('../../lib/browserGroup', () => ({ closeBrowserGroup: mocks.closeGroup }));
vi.mock('../TaskLogView', () => ({ default: () => null }));
vi.mock('../TerminalContainer', () => ({
  TerminalContainer: (p: { onSplitPane?: (d: 'h' | 'v') => void; onWindowChanged?: () => void; leading?: React.ReactNode; trailing?: React.ReactNode }) => (
    <div>
      terminal{p.leading}{p.trailing}
      <button type="button" onClick={() => p.onSplitPane?.('h')}>split-h</button>
      <button type="button" onClick={() => p.onWindowChanged?.()}>window-changed</button>
    </div>
  ),
}));
vi.mock('../BrowserView', () => ({
  default: (p: { onActiveTabMeta: (m: { url: string; title: string | null }) => void }) => (
    <button type="button" onClick={() => p.onActiveTabMeta({ url: 'https://example.test/a', title: 'Example page' })}>browser-view</button>
  ),
}));

const win = { id: 7, serverName: 'local', tmuxTarget: 's:w', label: 'my-window', labelSource: 'user', windowType: 'shell' };
const approval = {
  taskId: 1, fingerprint: 'fp', title: '<b>untrusted</b>', description: '# not markdown', secretNames: ['TOKEN_A'],
  execution: { unitName: 'the-unit', serverName: 'the-server', workingDirectory: '/the/dir', branches: { base: 'main', target: 't', work: 'w' }, phases: [{ phase: 'planning', sidekickName: 'sk' }], repository: null, isolationIntent: false },
};
let windows: unknown[];
let status: string;

const task = () => ({ id: 1, title: 'the task', status, unitId: 5, projectId: 1, description: '', serverName: 'local' });
const calls = (method?: string) => mocks.api.mock.calls.filter(([, o]) => (o as RequestInit | undefined)?.method === method)
  .map(([path, o]) => [path, (o as RequestInit | undefined)?.body ? JSON.parse((o as RequestInit).body as string) : undefined]);
const fetches = () => mocks.api.mock.calls.filter(([path]) => path === '/tasks/1').length;

async function panel(props: Partial<React.ComponentProps<typeof TaskPanel>> = {}) {
  const element = (more: object = {}) => (
    <HotkeyProvider>
      <TaskPanel taskId={1} allUnits={[{ id: 5, name: 'u' } as never]} tasks={[task()] as never} allTasks={[task()] as never} projects={[]} sessionData={{}}
        executeTask={vi.fn()} stopTask={vi.fn()} onRefresh={vi.fn()} {...props} {...more} />
    </HotkeyProvider>
  );
  const view = render(element());
  await act(async () => {});
  return { ...view, show: async (more: object) => { view.rerender(element(more)); await act(async () => {}); } };
}
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const setMobile = (matches: boolean) => {
  window.matchMedia = ((query: string) => ({ matches, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  windows = [win];
  status = 'open';
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  setMobile(false);
  mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
    if (options?.method) return {};
    if (path.endsWith('/execution-approval')) return approval;
    if (path === '/tasks/1') return { ...task(), windows };
    return [];
  });
});

describe('task detail', () => {
  it('shows why a delete kept the worktree and where it is, and deletes anyway only where its place cannot be checked', async () => {
    const worktree = { path: '/repo/.worktrees/g2-1', reason: 'not registered', code: 'server_missing', detail: 'other' };
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 409, body: { error: 'kept', code: 'worktree_unverifiable', worktree } });
    await panel();
    await click(screen.getByTitle('common:navigation.moreActions'));
    await click(screen.getByRole('menuitem', { name: 'common:actions.delete' }));
    const dialog = screen.getByRole('dialog', { name: 'workspace:workflow.kept.notDeleted' });
    expect(within(dialog).getByText('/repo/.worktrees/g2-1')).toBeInTheDocument();
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 200, body: { ok: true } });
    await click(within(dialog).getByRole('button', { name: 'workspace:workflow.kept.deleteAnyway' }));
    expect(vi.mocked(apiWithStatus).mock.calls.map(([path]) => path)).toEqual([
      // Read for the confirmation before the delete.
      '/automations?threadId=1', '/tasks/1', '/tasks/1?forgetWorktree=true',
    ]);
    expect(screen.queryByRole('dialog', { name: 'workspace:workflow.kept.notDeleted' })).toBeNull();
  });

  it('P0842: 外部由来の内容を平文と実行の中身で見せ、拒否と承認を送る', async () => {
    status = 'pending_approval';
    await panel();
    const region = screen.getByRole('region', { name: 'executionApproval.regionLabel' });
    expect(region).toHaveTextContent('<b>untrusted</b>');
    expect(region).toHaveTextContent('# not markdown');
    for (const shown of ['the-unit', 'the-server', '/the/dir', 'planning (sk)', 'TOKEN_A', 'executionApproval.noRepository']) expect(region).toHaveTextContent(shown);
    await click(screen.getByRole('button', { name: 'executionApproval.deny' }));
    await click(screen.getByRole('button', { name: 'executionApproval.approve' }));
    expect(calls('POST')).toEqual([
      ['/tasks/1/approve-execution', { approved: false, origin: 'approval_panel' }],
      ['/tasks/1/approve-execution', { approved: true, fingerprint: 'fp', origin: 'approval_panel' }],
    ]);
  });

  it('P0844: 状態の通知・ウィンドウの変化・60 秒ごと・表示し直しで内容を取り直す', async () => {
    vi.useFakeTimers();
    try {
      const view = await panel();
      let count = fetches();
      const again = async (run: () => unknown) => {
        await act(async () => { await run(); });
        expect(fetches()).toBeGreaterThan(count);
        count = fetches();
      };
      await again(() => mocks.channel.onTaskStatus({ taskId: 1 }));
      await again(() => mocks.channel.onSessionsUpdated());
      await again(() => vi.advanceTimersByTimeAsync(60_000));
      await view.show({ isVisible: false });
      count = fetches();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(fetches()).toBe(count);
      await view.show({ isVisible: true });
      expect(fetches()).toBeGreaterThan(count);
    } finally {
      vi.useRealTimers();
    }
  });

  it('P0855: 端末の頭の分割を親に伝え、ウィンドウの変化を取り込む', async () => {
    const split = vi.fn();
    const refresh = vi.fn();
    await panel({ onSplitPane: split, onRefresh: refresh });
    await act(async () => { selectTaskTerminal(1, { serverName: 'local', target: 's:w' }); });
    await click(screen.getByText('split-h'));
    expect(split).toHaveBeenCalledWith('local', 's:w', 'h', 7);
    const before = fetches();
    await click(screen.getByText('window-changed'));
    expect(fetches()).toBeGreaterThan(before);
    expect(refresh).toHaveBeenCalled();
  });

  it('P0856: ブラウザを追加して番号つきのタブ名にし、閉じると共有ブラウザのタブも閉じる', async () => {
    await panel();
    const add = async () => {
      await click(screen.getAllByTitle('workspace:pane.openTab')[0]);
      await click(screen.getByRole('menuitem', { name: 'contextMenu.browser' }));
    };
    await add();
    await add();
    expect(screen.getAllByText('common:labels.browser').length).toBeGreaterThan(0);
    const second = screen.getByText('common:labels.browser 2');
    fireEvent.contextMenu(second);
    await click(screen.getByRole('menuitem', { name: 'contextMenu.closeTab' }));
    expect(screen.queryByText('common:labels.browser 2')).toBeNull();
    expect(mocks.closeGroup).toHaveBeenCalledWith('local', expect.any(String));
  });

  it('P0856: 追加したブラウザの名前はページの題になる（スマホの見出し）', async () => {
    setMobile(true);
    await panel();
    await click(screen.getByTitle('common:navigation.moreActions'));
    await click(screen.getByText('workspace:taskDetailMenu.addBrowserChip'));
    await click(screen.getByText('browser-view'));
    expect(screen.getAllByText('Example page').length).toBeGreaterThan(0);
  });

  it('P0861: スマホは端末表示中の「＋」でウィンドウを追加する', async () => {
    setMobile(true);
    const open = vi.fn();
    await panel({ onOpenAddWindow: open });
    await act(async () => { selectTaskTerminal(1, { serverName: 'local', target: 's:w' }); });
    await click(screen.getByTitle('workspace:windows.addWindow'));
    expect(open).toHaveBeenCalledWith(true, 1, 1);
  });

  it('P0863: スマホのブラウザ表示の見出しで追加・選び替え・確認つきの削除ができる', async () => {
    setMobile(true);
    await panel();
    await act(async () => { fireEvent.click(screen.getByTitle('common:navigation.moreActions')); });
    await click(screen.getByText('workspace:taskDetailMenu.addBrowserChip'));
    await click(screen.getByTitle('contextMenu.browser'));
    await click(screen.getByRole('button', { name: /common:labels.browser 2/ }));
    await click(screen.getByRole('option', { name: /^common:labels.browser$/ }));
    await click(screen.getByRole('button', { name: /common:labels.browser/, expanded: false }));
    await click(screen.getAllByTitle('workspace:objects.closeGroupAction')[1]);
    expect(mocks.closeGroup).toHaveBeenCalledTimes(1);
  });

  it('P0865: ウィンドウの削除は確認の窓を通り、再起動の資源不足では「それでも再起動」で続ける', async () => {
    setMobile(true);
    await panel();
    await click(screen.getByTitle('common:navigation.moreActions'));
    await click(screen.getByRole('button', { name: /windows\.deleteWindow|workspace:objects\.delete|common:actions\.delete/ }));
    expect(calls('DELETE')).toEqual([]);
    await click(screen.getByRole('button', { name: 'common:actions.confirm' }));
    expect(calls('DELETE').map(([p]) => p)).toEqual(['/windows/7/kill']);

    mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path.endsWith('/respawn')) return JSON.parse(options!.body as string).force ? { tmuxTarget: 's:w' } : { error: 'insufficient_resources', resources: { ok: false, reasons: ['memory'], memAvailablePercent: 3, loadPerCore: 1, memAvailablePercentMin: 10, loadPerCoreMax: 4 } };
      return path === '/tasks/1' ? { ...task(), windows } : [];
    });
    await click(screen.getByTitle('common:navigation.moreActions'));
    vi.useFakeTimers();
    fireEvent.touchStart(screen.getAllByText(/my-window/).at(-1)!, { touches: [{ clientX: 1, clientY: 1 }] });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    vi.useRealTimers();
    await click(screen.getByRole('menuitem', { name: 'windows.respawn' }));
    await click(screen.getByRole('button', { name: 'workspace:resourceWarning.restartAnyway' }));
    expect(calls('POST').filter(([p]) => String(p).endsWith('/respawn')).map(([, b]) => b)).toEqual([{ force: false }, { force: true }]);
  });
});

describe('phone ⋯ menu', () => {
  const openMenu = () => click(screen.getByTitle('common:navigation.moreActions'));
  const menu = () => screen.getByLabelText('workspace:taskDetailMenu.title');

  it('P0869: ウィンドウを選んで切り替え、表示中の✓が付き、ゴミ箱は確認のうえ削除する', async () => {
    setMobile(true);
    windows = [win, { ...win, id: 8, tmuxTarget: 's:x', label: 'other-window' }];
    await panel();
    await openMenu();
    await click(within(menu()).getByText(/other-window/));
    expect(screen.getByText('split-h')).toBeInTheDocument();
    await openMenu();
    const current = within(menu()).getByLabelText('taskDetailMenu.currentWindow');
    let row: HTMLElement = current;
    while (!/window/.test(row.textContent ?? '')) row = row.parentElement!;
    expect(row).toHaveTextContent('other-window');
    expect(row).not.toHaveTextContent('my-window');
    await click(within(menu()).getAllByTitle('windows.deleteWindow')[1]);
    expect(calls('DELETE')).toEqual([]);
    await click(screen.getByRole('button', { name: 'common:actions.confirm' }));
    expect(calls('DELETE').map(([p]) => p)).toEqual(['/windows/8/kill']);
  });

  it('P0870: ブラウザを追加して開き閉じでき、「ウィンドウを追加」を呼ぶ', async () => {
    setMobile(true);
    const open = vi.fn();
    await panel({ onOpenAddWindow: open });
    await openMenu();
    await click(within(menu()).getByText('workspace:taskDetailMenu.addWindowChip'));
    expect(open).toHaveBeenCalledWith(true, 1, 1);
    await openMenu();
    await click(within(menu()).getByText('workspace:taskDetailMenu.addBrowserChip'));
    expect(screen.getByText('browser-view')).toBeInTheDocument();
    await openMenu();
    await click(within(menu()).getByText('workspace:taskDetailMenu.addBrowserChip'));
    await openMenu();
    expect(menu()).toHaveTextContent('common:labels.browser (2)');
    await click(within(menu()).getByText('common:labels.browser (2)'));
    await click(screen.getByRole('button', { name: /common:labels.browser/, expanded: false }));
    await click(screen.getAllByTitle('workspace:objects.closeGroupAction')[1]);
    await openMenu();
    await click(within(menu()).getByTitle('objects.closeGroupAction'));
    expect(mocks.closeGroup).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('browser-view')).toBeNull();
  });
});
