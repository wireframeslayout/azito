import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TokenGate } from './TokenGate';
import { OpenPaneForm } from './terminal/OpenPaneForm';
import SubagentConfigCard from './ui/SubagentConfigCard';
import ProjectThemeSettings from './settings/appearance/ProjectThemeSettings';
import { useServerEditForm } from '../hooks/useServerEditForm';
import { getUiToken } from '../api/token';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn(), override: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../hooks/useAgentDefinitions', () => ({
  useAgentDefinitions: () => ({ agents: [{ type: 'claude', label: 'Claude Code', launchable: true, launchCommand: 'claude', models: [] }], loading: false, error: null }),
}));
vi.mock('../hooks/useTerminalTheme', () => ({ useTerminalTheme: () => ({ store: { customThemes: {}, projectOverrides: {} }, setProjectOverride: mocks.override }) }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, o?: { count?: number }) => (o?.count !== undefined ? `${key} ${o.count}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const bodies = (path: string) => mocks.api.mock.calls.filter(([p, o]) => String(p).includes(path) && (o as RequestInit | undefined)?.method)
  .map(([, o]) => JSON.parse((o as RequestInit).body as string));

describe('token prompt', () => {
  it('P1037: トークンが無いと入力画面を出し、入れて「接続」すると中身が使える', async () => {
    render(<TokenGate><div>app</div></TokenGate>);
    expect(screen.queryByText('app')).toBeNull();
    fireEvent.change(screen.getByLabelText('tokenGate.instruction'), { target: { value: 'operator' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'actions.connect' })); });
    expect(screen.getByText('app')).toBeInTheDocument();
    expect(getUiToken()).toBe('operator');
  });

  it('P1038: 保存期間の説明を出し、別のタブでの削除を反映する', () => {
    const first = render(<TokenGate><div>app</div></TokenGate>);
    expect(screen.getByText('tokenGate.storageDuration')).toBeInTheDocument();
    first.unmount();
    const stored = JSON.stringify({ token: 'operator', expiresAt: Date.now() + 60_000 });
    localStorage.setItem('azito_ui_token', stored);
    render(<TokenGate><div>app</div></TokenGate>);
    expect(screen.getByText('app')).toBeInTheDocument();
    act(() => {
      localStorage.removeItem('azito_ui_token');
      window.dispatchEvent(new StorageEvent('storage', { key: 'azito_ui_token', oldValue: stored, newValue: null }));
    });
    expect(screen.queryByText('app')).toBeNull();
    expect(screen.getByLabelText('tokenGate.instruction')).toBeInTheDocument();
  });
});

describe('open-pane form', () => {
  const renderForm = () => {
    const opened = vi.fn();
    const submitting = vi.fn();
    render(<OpenPaneForm serverName="s" muxRef="r" onOpened={opened} onSubmittingChange={submitting} />);
    return { opened, submitting };
  };
  const agentSelect = () => screen.getAllByRole('combobox')[0];
  const openButton = () => document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  beforeEach(() => {
    mocks.api.mockImplementation(async (path: string) => (path.startsWith('/workers/models/') ? [{ id: 'opus', label: 'Opus' }] : { ok: true }));
  });

  it('P0062 P0063: エージェントを選ぶとモデルを選べ、選んだものの起動コマンドで開く', async () => {
    renderForm();
    expect([...agentSelect().querySelectorAll('option')].map((o) => o.value)).toEqual(expect.arrayContaining(['none', 'claude', 'custom']));
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    await act(async () => { fireEvent.change(agentSelect(), { target: { value: 'claude' } }); });
    expect(mocks.api).toHaveBeenCalledWith('/workers/models/claude');
    const model = screen.getAllByRole('combobox')[1];
    fireEvent.change(model, { target: { value: 'opus' } });
    await act(async () => { fireEvent.click(openButton()); });
    const [body] = bodies('/panes/open');
    expect(body.command).toBe("claude --model 'opus'");
  });

  it('P0064: 任意のコマンドを入力して開く', async () => {
    renderForm();
    await act(async () => { fireEvent.change(agentSelect(), { target: { value: 'custom' } }); });
    fireEvent.change(screen.getByPlaceholderText('addWindow.customCommandPlaceholder'), { target: { value: 'htop' } });
    await act(async () => { fireEvent.click(openButton()); });
    expect(bodies('/panes/open')).toEqual([{ command: 'htop' }]);
  });

  it('P0065: 「開く」で起動し、実行中は入力を無効にする', async () => {
    let done!: (v: unknown) => void;
    mocks.api.mockImplementation(() => new Promise((resolve) => { done = resolve; }));
    const { opened, submitting } = renderForm();
    await act(async () => { fireEvent.click(openButton()); });
    expect(mocks.api).toHaveBeenCalledWith('/servers/s/mux/windows/r/panes/open', { method: 'POST', body: '{}' });
    expect(agentSelect()).toBeDisabled();
    expect(openButton()).toBeDisabled();
    expect(submitting).toHaveBeenLastCalledWith(true);
    await act(async () => done({ ok: true }));
    expect(opened).toHaveBeenCalled();
    expect(agentSelect()).toBeEnabled();
  });
});

it('P1115: サブエージェントのオン/オフ・エージェント・モデルを指定でき、Claude 以外が Claude を使うと注意を出す', async () => {
  mocks.api.mockResolvedValue([{ type: 'claude', label: 'Claude Code', models: [{ id: 'opus', label: 'Opus' }] }]);
  const change = vi.fn();
  const card = (value: Parameters<typeof SubagentConfigCard>[0]['value'], workerType = 'codex') =>
    <SubagentConfigCard title="t" description="d" value={value} onChange={change} workerType={workerType} />;
  const view = render(card(null));
  await act(async () => {});
  fireEvent.click(screen.getByRole('checkbox'));
  expect(change).toHaveBeenLastCalledWith({ enabled: true, provider: '', model: '' });
  view.rerender(card({ enabled: true, provider: '', model: '' }));
  fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'claude' } });
  expect(change).toHaveBeenLastCalledWith({ enabled: true, provider: 'claude', model: '' });
  view.rerender(card({ enabled: true, provider: 'claude', model: '' }));
  expect(screen.getByRole('alert')).toHaveTextContent('subagentConfig.headlessWarning');
  fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'opus' } });
  expect(change).toHaveBeenLastCalledWith({ enabled: true, provider: 'claude', model: 'opus' });
  view.rerender(card({ enabled: true, provider: 'claude', model: 'opus' }, 'claude'));
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('checkbox'));
  expect(change).toHaveBeenLastCalledWith(null);
});

it('P1021: プロジェクトごとの端末テーマを選ぶと上書きし、既定を選ぶと外す', async () => {
  mocks.api.mockResolvedValue([{ id: 3, name: 'proj' }]);
  render(<ProjectThemeSettings />);
  await act(async () => {});
  const select = screen.getByRole('combobox', { name: 'proj theme' });
  const preset = [...select.querySelectorAll('option')][1].value;
  fireEvent.change(select, { target: { value: preset } });
  expect(mocks.override).toHaveBeenLastCalledWith('3', preset);
  fireEvent.change(select, { target: { value: '' } });
  expect(mocks.override).toHaveBeenLastCalledWith('3', null);
});

it.each([
  ['isolation_intent_blocked_by_windows', 'overview.isolationBlockedByWindowsToast 2'],
  ['isolation_intent_blocked_by_live_sessions', 'overview.isolationBlockedByLiveSessionsToast 3'],
  ['isolation_intent_blocked_by_session_check_failure', 'overview.isolationBlockedBySessionCheckFailureToast'],
  ['isolation_intent_blocks_connection_change', 'overview.isolationBlocksConnectionChangeToast'],
  ['isolation_intent_requires_scoped_auth', 'overview.isolationRequiresScopedAuthToast'],
])('P0982: 接続設定の保存が %s で断られたら理由をトーストで出す', async (error, toast) => {
  mocks.api.mockResolvedValue({ error, windowCount: 2, sessionCount: 3 });
  const view = renderHook(() => useServerEditForm());
  act(() => view.result.current.openEditModal({ name: 'a', type: 'agent', host: 'h', agentPort: 3002 } as never));
  act(() => view.result.current.setEditIsolationIntent(true));
  let ok: boolean | undefined;
  await act(async () => { ok = await view.result.current.handleEditServer(); });
  expect(ok).toBe(false);
  expect(bodies('/servers/a')[0]).toMatchObject({ host: 'h', agentPort: 3002, isolationIntent: true });
  expect(mocks.toast).toHaveBeenCalledWith(toast);
});
