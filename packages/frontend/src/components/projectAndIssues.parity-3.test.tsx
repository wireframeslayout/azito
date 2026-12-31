import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsContent, useProjectSettings, type SettingsSection } from './ProjectSettings';
import { HotkeyProvider } from '../hooks/useHotkeys';
import IssueListPanel from './IssueListPanel';
import IssueDetailPanel from './IssueDetailPanel';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', () => ({
  api: mocks.api,
  apiWithStatus: async (path: string, options?: RequestInit) => {
    const body = await mocks.api(path, options) as { error?: string };
    return { status: body?.error ? 400 : 200, body };
  },
}));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'ja' } }), Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey };
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [], loading: false, error: null }) }));
vi.mock('../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [], statuses: {}, serversError: null }) }));
vi.mock('../hooks/useMisaoInstallOffer', () => ({ useMisaoInstallOffer: () => (_server: string, run: () => unknown) => run() }));
vi.mock('../hooks/useMuxKindAvailability', () => ({ useMuxKindAvailability: () => ({}) }));
vi.mock('../lib/fetchServerSessions', () => ({ fetchSessionsForServers: async () => ({ data: {}, offline: [] }) }));

const project = { id: 1, name: 'demo', slug: 'demo', repositories: [], windows: [{ id: 9, serverName: 'local', tmuxTarget: 's:w', label: 'w9' }] };
const sent = () => mocks.api.mock.calls.filter(([, o]) => (o as RequestInit | undefined)?.method)
  .map(([path, o]) => [(o as RequestInit).method, path, (o as RequestInit).body ? JSON.parse((o as RequestInit).body as string) : undefined]);
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const closeTab = vi.fn();

function Harness({ section }: { section: SettingsSection }) {
  const settings = useProjectSettings(1, [{ id: 'terminal:local::w9.1', type: 'terminal', serverName: 'local' } as never], closeTab);
  const { setSection } = settings;
  useEffect(() => setSection(section), [section, setSection]);
  return settings.project ? <SettingsContent settings={settings} /> : null;
}
async function settingsAt(section: SettingsSection) {
  render(<HotkeyProvider><MemoryRouter><Harness section={section} /></MemoryRouter></HotkeyProvider>);
  await act(async () => {});
}

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
    if (options?.method) return { ok: true, target: 's:w', ref: 'r', id: 5 };
    if (path === '/projects/1') return project;
    if (path === '/servers') return [{ name: 'local', type: 'local' }];
    if (path === '/units') return [{ id: 4, name: 'unit-four' }];
    return [];
  });
});

describe('project settings', () => {
  it('P0748: 既定の Unit を選んで保存すると default_unit_id を送る（なしは null）', async () => {
    await settingsAt('general');
    const select = screen.getByDisplayValue('settings.general.defaultUnitNone');
    await click(screen.getByRole('button', { name: 'common:actions.save' }));
    fireEvent.change(select, { target: { value: '4' } });
    await click(screen.getByRole('button', { name: 'common:actions.save' }));
    expect(sent().map(([m, p, b]) => [m, p, (b as { default_unit_id: unknown }).default_unit_id])).toEqual([
      ['PUT', '/projects/1', null], ['PUT', '/projects/1', 4],
    ]);
  });

  it('P0764: ウィンドウの「削除」で登録を外し、開いている端末タブを閉じる', async () => {
    await settingsAt('windows');
    await click(screen.getByRole('button', { name: 'common:actions.remove' }));
    expect(sent()).toEqual([['DELETE', '/windows/9', undefined]]);
    expect(closeTab).toHaveBeenCalledWith('terminal:local::w9.1');
  });

  it('P0763: 「追加」でウィンドウを作り、資源不足の警告で続行を選ぶと force で作る', async () => {
    const base = mocks.api.getMockImplementation()!;
    mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
      if (options?.method === 'POST' && path.includes('/mux/') && !JSON.parse(options.body as string).force) {
        return { error: 'insufficient_resources', resources: { ok: false, reasons: ['memory'], memAvailablePercent: 3, loadPerCore: 1, memAvailablePercentMin: 10, loadPerCoreMax: 4 } };
      }
      return base(path, options);
    });
    await settingsAt('windows');
    await click(screen.getByRole('button', { name: '+ common:actions.add' }));
    await click(screen.getByRole('button', { name: 'addWindow.createAndAdd' }));
    await click(screen.getByRole('button', { name: 'settings.resourceWarning.actionLabel' }));
    const posts = sent().filter(([, p]) => String(p).includes('/mux/'));
    expect(posts.map(([, , b]) => (b as { force?: boolean }).force ?? false)).toEqual([false, true]);
    expect(sent()).toContainEqual(['POST', '/projects/1/windows', expect.objectContaining({ server_name: 'local' })]);
  });

  it('P0759: 「追加」のウィザードでサーバーを選んで実行すると環境を追加する', async () => {
    await settingsAt('servers');
    await click(screen.getAllByRole('button', { name: '+ common:actions.add' })[0]);
    await click(screen.getByRole('button', { name: 'wizard.next' }));
    await click(screen.getByRole('button', { name: 'wizard.next' }));
    await click(screen.getByRole('button', { name: 'wizard.create' }));
    expect(sent()).toContainEqual(['PUT', '/projects/1/servers/local', expect.anything()]);
  });
});

const issue = { number: 12, title: 'broken thing', state: 'open', labels: [], user: { login: 'someone' }, createdAt: '2026-01-01T00:00:00Z', htmlUrl: 'https://example.test/12', body: '' };
const repo = { id: 3, owner: 'o', repoName: 'r', provider: 'github' };

describe('issues', () => {
  it('shows a returned API error for issue and detail requests without rendering their success fields', async () => {
    mocks.api.mockResolvedValue({ error: 'provider rejected token' });
    const list = render(<IssueListPanel projectId={1} repository={repo as never} onOpenIssue={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('provider rejected token');
    list.unmount();
    mocks.api.mockResolvedValue({ error: 'upstream unavailable' });
    render(<IssueDetailPanel projectId={1} repoId={3} issueNumber={12} owner="o" repo="r" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('issues.loadFailed');
    expect(screen.getByRole('button', { name: 'common:actions.retry' })).toBeInTheDocument();
  });

  it('shows a returned continuation error at the bottom and keeps load more available', async () => {
    mocks.api.mockImplementation(async (path: string) => path.includes('page=1') ? { issues: [issue], hasMore: true } : { error: 'provider rejected token' });
    render(<IssueListPanel projectId={1} repository={repo as never} onOpenIssue={vi.fn()} />);
    await screen.findByText('broken thing');
    await click(screen.getByText('issues.loadMore'));
    expect(await screen.findByRole('alert')).toHaveTextContent('provider rejected token');
    expect(screen.getByRole('button', { name: 'issues.loadMore' })).toBeInTheDocument();
    await click(screen.getByRole('button', { name: 'common:actions.retry' }));
    expect(mocks.api).toHaveBeenCalledWith(expect.stringContaining('page=2'));
  });

  it('silently hides linked-thread buttons when lookup returns an API error body', async () => {
    mocks.api.mockImplementation(async (path: string) => path.includes('/threads/by-issue') ? { error: 'upstream unavailable' } : issue);
    render(<IssueDetailPanel projectId={1} repoId={3} issueNumber={12} owner="o" repo="r" onViewThread={vi.fn()} />);
    await screen.findByText('broken thing');
    await act(async () => {});
    expect(screen.queryByRole('button', { name: /issues.viewThread/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it('keeps the keyboard on the way back while the issue arrives', async () => {
    let arrive!: (value: unknown) => void;
    mocks.api.mockImplementation(() => new Promise((resolve) => { arrive = resolve; }));
    render(<IssueDetailPanel projectId={1} repoId={3} issueNumber={12} owner="o" repo="r" onBackToList={vi.fn()} />);
    const back = screen.getByTitle('issues.backToList');
    back.focus();
    await act(async () => { arrive(issue); });
    expect(screen.getByText('broken thing')).toBeInTheDocument();
    expect(document.activeElement).toBe(back);
  });

  it('reads again what is shown, keeping the pages read and the search', async () => {
    let title = 'before';
    mocks.api.mockImplementation(async (path: string) => {
      if (path.includes('/search?')) return { issues: [{ ...issue, number: 40, title: `found ${title}` }] };
      const second = path.includes('&page=2&');
      return { issues: [{ ...issue, number: second ? 31 : 30, title: `${second ? 'second' : 'first'} ${title}` }], hasMore: !second };
    });
    const list = (refreshKey: number) => <IssueListPanel projectId={1} repository={repo as never} onOpenIssue={vi.fn()} refreshKey={refreshKey} />;
    const view = render(list(0));
    await act(async () => {});
    await click(screen.getByText('issues.loadMore'));
    title = 'after';
    await act(async () => { view.rerender(list(1)); });
    expect(screen.getByText('first after')).toBeInTheDocument();
    expect(screen.getByText('second after')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('issues.searchPlaceholder'), { target: { value: 'found' } });
    await click(screen.getByRole('button', { name: 'common:actions.search' }));
    title = 'later';
    await act(async () => { view.rerender(list(2)); });
    expect(screen.getByText('found later')).toBeInTheDocument();
    expect(screen.queryByText('first later')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('issues.searchPlaceholder')).toHaveValue('found');
  });

  it('P0779: 一覧の行のボタンでイシューからタスクを作り、作成済みなら開く', async () => {
    mocks.api.mockResolvedValue({ issues: [issue], hasMore: false, items: [issue] });
    mocks.api.mockImplementation(async (path: string) => (path.includes('remote-issues') ? { issues: [issue], hasMore: false } : []));
    const imported = vi.fn();
    const opened = vi.fn();
    const openIssue = vi.fn();
    const list = (linked?: Map<string, { id: number; title: string }>) => (
      <IssueListPanel projectId={1} repository={repo as never} onOpenIssue={openIssue} onImportIssue={imported} onOpenTask={opened} linkedTasksByRef={linked as never} />
    );
    const view = render(list());
    await act(async () => {});
    await click(screen.getByRole('button', { name: 'issues.createTask' }));
    expect(imported).toHaveBeenCalledWith(issue);
    view.rerender(list(new Map([['o/r#12', { id: 8, title: 'linked' }]])));
    await click(screen.getByRole('button', { name: 'issues.viewTask' }));
    expect(opened).toHaveBeenCalledWith(8, 'linked');
    expect(openIssue).not.toHaveBeenCalled();
  });

  it('P0784: 詳細からタスクを作り、紐づくタスクがあれば開く', async () => {
    mocks.api.mockImplementation(async (path: string) => path.includes('/threads/by-issue') ? { threads: [] } : issue);
    const imported = vi.fn();
    const opened = vi.fn();
    const detail = (linked?: { id: number; title: string }) => (
      <IssueDetailPanel projectId={1} repoId={3} issueNumber={12} owner="o" repo="r" onViewThread={vi.fn()} onImportAsTask={imported} onOpenTask={opened} linkedTask={linked as never} />
    );
    const view = render(detail());
    await act(async () => {});
    await click(screen.getByRole('button', { name: 'issues.createTaskFull' }));
    expect(imported).toHaveBeenCalledWith(issue);
    view.rerender(detail({ id: 8, title: 'linked' }));
    await click(screen.getByRole('button', { name: 'issues.viewTask' }));
    expect(opened).toHaveBeenCalledWith(8, 'linked');
  });
});
