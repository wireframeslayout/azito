import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MisaoServicePanel } from './sections/MisaoServicePanel';
import SetupSection from './sections/SetupSection';
import WindowsSection from './sections/WindowsSection';

const m = vi.hoisted(() => ({ api: vi.fn(), confirm: vi.fn(), toast: vi.fn() }));
vi.mock('../../api/client', () => ({ api: m.api }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: m.toast }) }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => m.confirm }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../hooks/useMisaoInstallOffer', () => ({ useMisaoInstallOffer: () => (_server: string, run: () => unknown) => run() }));
vi.mock('../../hooks/useTerminalLook', () => ({ ProjectTerminalLook: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../TerminalContainer', () => ({ TerminalContainer: () => null }));

beforeEach(() => { vi.clearAllMocks(); m.confirm.mockResolvedValue(true); });
const writes = () => m.api.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => [c[0], c[1].body && JSON.parse(c[1].body)]);
const status = (over: object) => ({ managed: true, serviceInstalled: false, daemon: { reachable: false }, socketSetting: 'unset', needsHubRestart: false, ...over });
const panel = async (over: object) => {
  m.api.mockResolvedValue(status(over));
  await act(async () => { render(<MisaoServicePanel onChanged={vi.fn()} />); });
};
const click = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };

it('P0970: 別のタスクの引き継ぎとソケット置き換えは順に確認してから install する', async () => {
  await panel({ windowsTaskOwner: 'other', socketSetting: 'custom' });
  await click('misaoService.takeoverConfirm');
  expect(m.confirm.mock.calls.map((c) => c[0].title)).toEqual(['misaoService.takeoverTitle', 'misaoService.replaceSocketTitle']);
  expect(writes()).toEqual([['/system/misao/install', { replaceSocketSetting: true }]]);
});

it('P0970: 未インストールはインストール、停止中は起動する', async () => {
  await panel({});
  await click('misaoService.install');
  expect(writes()).toEqual([['/system/misao/install', undefined]]);
  m.api.mockClear();
  document.body.innerHTML = '';
  await panel({ serviceInstalled: true, serviceState: 'inactive' });
  await click('misaoService.start');
  expect(writes()).toEqual([['/system/misao/start', undefined]]);
});

it('P0970: 更新は確認してから closeAllPanes を付けて送る（取り消せば送らない）', async () => {
  await panel({ serviceInstalled: true, serviceState: 'active', daemon: { reachable: true }, updateAvailable: true });
  m.confirm.mockResolvedValueOnce(false);
  await click('misaoService.update');
  expect(writes()).toEqual([]);
  await click('misaoService.update');
  expect(writes()).toEqual([['/system/misao/update', { closeAllPanes: true }]]);
});

it('P0983: エージェントの再インストールは確認してから送る', async () => {
  m.api.mockResolvedValue({ ok: true, steps: [] });
  const installed = { installed: true };
  render(<SetupSection server={{ name: 'box', type: 'agent', sshHost: 'u@h', defaultMux: 'tmux' } as never} installStatusError={null} refresh={vi.fn()}
    installStatus={{ node: installed, aztHarness: installed, agent: { installed: true, versionMatch: true } } as never} />);
  m.confirm.mockResolvedValueOnce(false);
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'setup.reinstall' }).at(-1)!); });
  expect(writes()).toEqual([]);
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'setup.reinstall' }).at(-1)!); });
  expect(m.confirm).toHaveBeenLastCalledWith({ title: 'setup.reinstallAgentTitle', message: 'setup.reinstallConfirm' });
  expect(writes()).toEqual([['/servers/box/agent/install', undefined]]);
});

it('P0988: サーバーのページの一覧の「＋Window」でそのセッションに窓を足し、一覧を取り直す', async () => {
  m.api.mockResolvedValue({ ok: true });
  const refresh = vi.fn();
  const sessions = [{ name: 'main', kind: 'tmux', attached: false, windowCount: 1, windows: [{ index: 0, name: 'w', ref: '{"kind":"tmux","workspace":"main","window":"w"}', windowId: null, panes: [] }] }];
  render(<WindowsSection server={{ name: 'local', type: 'local', defaultMux: 'tmux' } as never} sessions={sessions as never} refresh={refresh} windowById={new Map()} taskById={new Map()} />);
  fireEvent.click(screen.getByRole('button', { name: /w/ }));
  await act(async () => { fireEvent.click(screen.getByText('Window')); });
  expect(writes()).toEqual([['/servers/local/mux/workspaces/main/windows', { kind: 'tmux' }]]);
  expect(refresh).toHaveBeenCalled();
});
