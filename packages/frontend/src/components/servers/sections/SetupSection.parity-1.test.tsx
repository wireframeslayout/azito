import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SetupSection from './SetupSection';
import { MuxDriverNotice } from './MuxDriverNotice';

const mocks = vi.hoisted(() => ({ api: vi.fn(), confirm: vi.fn(async () => true) }));
vi.mock('../../../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../hooks/useConfirm', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('./MisaoServicePanel', () => ({ MisaoServicePanel: () => <div>misao-service-panel</div> }));

const ok = { installed: true };
const no = { installed: false };
const STATUS = { node: { installed: true, version: 'v22', detail: '/usr/bin/node' }, aztHarness: ok, tailscale: ok };
const server = (over: Record<string, unknown> = {}) => ({ name: 'box', type: 'agent', sshHost: 'u@box', muxRuntime: 'system', ...over });
const writes = () => mocks.api.mock.calls.filter(([, o]) => o?.method).map(([p, o]) => [o.method, p, o.body && JSON.parse(o.body)]);
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };

async function open(installStatus: Record<string, unknown> | null, props: Record<string, unknown> = {}) {
  const refresh = vi.fn(async () => {});
  await act(async () => {
    render(<SetupSection server={server() as never} installStatus={installStatus as never} installStatusError={null as never} localNetworkDetail={null as never} refresh={refresh} {...props} />);
  });
  return { refresh };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
    if (path === '/server-info/base-urls') return { candidates: [{ label: 'tail', url: 'http://hub:3001' }] };
    if (options?.method) return { ok: true, steps: [{ step: 'copy', status: 'ok', message: 'copied-step' }] };
    return { state: 'idle', steps: [] };
  });
});
afterEach(() => vi.useRealTimers());

describe('サーバー詳細のセットアップ', () => {
  it('P0953: 項目ごとに導入済み/未導入/更新ありのチップ・任意の印・版と詳細を出す', async () => {
    await open({ ...STATUS, tmux: { installed: false, optional: true }, chromium: no, agent: { installed: true, versionMatch: false }, tailscale: no });
    for (const chip of ['setup.stateInstalled', 'setup.stateNotInstalled', 'setup.updateAvailable', 'setup.optional', 'setup.foundation']) {
      expect(screen.getAllByText(chip).length).toBeGreaterThan(0);
    }
    expect(screen.getByText('v22 · /usr/bin/node')).toBeInTheDocument();
  });

  it('P0954: 取得に失敗したらエラー文と「再試行」を出す', async () => {
    const { refresh } = await open(null, { installStatusError: 'failed' });
    expect(screen.getByRole('alert')).toHaveTextContent('setup.checkFailedNotice');
    await click(/setup\.retry/);
    expect(refresh).toHaveBeenCalled();
  });

  it('P0954: サーバーに届かないときは理由（ローカルネットワーク許可の案内）を出す', async () => {
    await open(null, { installStatusError: 'offline', localNetworkDetail: 'EHOSTUNREACH' });
    expect(screen.getByRole('status')).toHaveTextContent('localNetwork.guidance');
    expect(screen.getByRole('status')).toHaveTextContent('EHOSTUNREACH');
  });

  it('P0955: 手順を開くと OS 別のコマンドが出て、コピーできる', async () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await open({ node: no, aztHarness: ok, tailscale: ok });
    await click('setup.showManual');
    const [first] = screen.getAllByRole('button', { name: 'copyCommand.copy' });
    await act(async () => { fireEvent.click(first); });
    expect(writeText).toHaveBeenCalledWith(first.parentElement!.querySelector('code')!.textContent);
    await click('setup.hideManual');
    expect(screen.queryByRole('button', { name: /copyCommand/ })).toBeNull();
  });

  it('P0957: tmux を自分で入れる OS 別コマンドを並べる', async () => {
    await open({ ...STATUS, tmux: no });
    expect(screen.getByText('setup.selfInstall')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'copyCommand.copy' }).length).toBeGreaterThan(0);
  });

  it('P0959: misao の行に版とプロトコルと状態を出し、ハブには misao サービスの操作を添える', async () => {
    await open({ ...STATUS, misao: { installed: true, daemonVersion: '0.3.0', version: '2' } }, { server: server({ type: 'local' }) });
    expect(screen.getByText(/0\.3\.0 · setup\.misaoProtocol/)).toBeInTheDocument();
    expect(screen.getByText('misao-service-panel')).toBeInTheDocument();
  });

  it('P0959: エージェントの misao の行には導入の操作を添え、押すと install-misao を送る', async () => {
    await open({ ...STATUS, misao: { installed: false, installable: true } });
    await click('agentMisao.install');
    expect(writes()).toEqual([['POST', '/servers/box/install-misao', undefined]]);
  });

  it('P0960: ローカルの導入済みハーネスは確認の後に再インストールする', async () => {
    await open({ node: ok, aztHarness: ok }, { server: server({ type: 'local' }) });
    await click('setup.reinstall');
    expect(mocks.confirm).toHaveBeenCalled();
    expect(writes()).toEqual([['POST', '/servers/box/harness/install', { azito_url: window.location.origin }]]);
  });

  it('P0961: エージェントはハブへの URL を候補かカスタム入力から選んで導入する', async () => {
    await open({ node: ok, aztHarness: no }, { server: server({ sshHost: undefined }) });
    await click('setup.install');
    const select = screen.getByRole('combobox');
    expect(select).toHaveValue('http://hub:3001');
    fireEvent.change(select, { target: { value: '__custom__' } });
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'nonsense' } });
    expect(screen.getByText('setup.urlInvalid')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'http://custom:4000' } });
    const submit = screen.getAllByRole('button', { name: /setup\.install/ }).at(-1)!;
    await act(async () => { fireEvent.click(submit); });
    expect(writes()).toEqual([['POST', '/servers/box/harness/install', { azito_url: 'http://custom:4000' }]]);
  });

  it('P0962: 導入の手順ログは成功すると閉じていて、開閉できる', async () => {
    await open({ node: ok, aztHarness: ok, agent: { installed: false } });
    await click('setup.install');
    expect(screen.queryByText('copied-step')).toBeNull();
    await click(/setup\.showLog/);
    expect(screen.getByText('copied-step')).toBeInTheDocument();
    await click(/setup\.hideLog/);
    expect(screen.queryByText('copied-step')).toBeNull();
  });

  it('P0962: 失敗した手順ログは自動で開く', async () => {
    mocks.api.mockImplementation(async (_p: string, o?: RequestInit) => (o?.method ? { ok: false, steps: [{ step: 'copy', status: 'error', message: 'boom' }] } : { state: 'idle', steps: [] }));
    await open({ node: ok, aztHarness: ok, agent: { installed: false } });
    await click('setup.install');
    expect(screen.getByText('boom')).toBeInTheDocument();
  });

  it.each([
    ['error', 'setup.harnessAutoUpdateError'], ['skipped', 'setup.harnessAutoUpdateSkipped'], [undefined, 'setup.updateAvailable'],
  ])('P0963: ハーネスが古いと状態（自動更新 %s）と理由を出す', async (status, label) => {
    await open({ node: ok, aztHarness: { installed: true, outdated: true, autoUpdate: status ? { status, message: 'why-it-failed' } : undefined } });
    expect(screen.getByText(label)).toBeInTheDocument();
    if (status) expect(screen.getByText('why-it-failed')).toBeInTheDocument();
  });

  it.each([
    ['setup.install', { installed: false }, false],
    ['setup.update', { installed: true, versionMatch: false }, false],
    ['setup.reinstall', { installed: true, versionMatch: true }, true],
  ])('P0964: Agent Server の %s を送る', async (button, agent, confirmed) => {
    await open({ node: ok, aztHarness: no, agent });
    const buttons = screen.getAllByRole('button', { name: button });
    await act(async () => { fireEvent.click(buttons.at(-1)!); });
    expect(mocks.confirm).toHaveBeenCalledTimes(confirmed ? 1 : 0);
    expect(writes()).toEqual([['POST', '/servers/box/agent/install', undefined]]);
  });

  it('P0968: 別の画面が始めた misao の導入は進み具合を出し、終わるまで追いかける', async () => {
    vi.useFakeTimers();
    let progress: Record<string, unknown> = { state: 'running', action: 'install', steps: ['transfer'] };
    mocks.api.mockImplementation(async () => progress);
    const { refresh } = await open({ ...STATUS, misao: { installed: false, installable: true } });
    expect(screen.getByRole('status')).toHaveTextContent('agentMisao.step.transfer');
    progress = { state: 'running', action: 'install', steps: ['transfer', 'start'] };
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByRole('status')).toHaveTextContent('agentMisao.step.start');
    progress = { state: 'done', steps: [] };
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.queryByRole('status')).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it.each([
    ['unreachable', 'overview.misaoUnreachable'], ['notInstalled', 'overview.misaoNotInstalled'], ['incompatible', 'overview.misaoIncompatible'],
  ] as const)('P0091: misao が %s のとき警告の帯を出す', (status, text) => {
    render(<MuxDriverNotice status={status} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('P0953: このOSで使えない項目は「利用不可」、導入中の項目は「インストール中」のチップを出す', async () => {
    await open({ ...STATUS, chromium: no }, { server: server({ type: 'local', hostProfile: { platform: 'win32', arch: 'x64' } }) });
    expect(screen.getByText('setup.stateUnavailable')).toBeInTheDocument();
    mocks.api.mockImplementation(() => new Promise(() => {}));
    await open({ node: ok, aztHarness: ok, agent: { installed: false } });
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'setup.install' }).at(-1)!); });
    expect(screen.getByText('setup.stateInstalling')).toBeInTheDocument();
  });

  it('P0965: Chromium ランタイムを導入し、このOSで使えない場合は操作を出さない', async () => {
    await open({ node: ok, aztHarness: ok, chromium: no }, { server: server({ sshHost: undefined }) });
    await click('setup.install');
    expect(writes()).toEqual([['POST', '/servers/box/install-browser-runtime', undefined]]);
  });

  it('P0965: このOSで使えないサーバーでは理由を出し、導入の操作を出さない', async () => {
    await open({ node: ok, aztHarness: ok, chromium: no }, { server: server({ type: 'local', sshHost: undefined, hostProfile: { platform: 'win32', arch: 'x64' } }) });
    expect(screen.getByText('setup.stateUnavailable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'setup.install' })).toBeNull();
  });

  it('Windows のエージェントでは、Chromium はブラウザーのタブのコマンドで入れると出し、導入の操作は出さない', async () => {
    await open({ node: ok, aztHarness: ok, agent: ok, chromium: no }, { server: server({ type: 'agent', hostProfile: { platform: 'win32', arch: 'x64' } }) });
    expect(screen.getByText('setup.stateByHand')).toBeInTheDocument();
    expect(screen.getByText('setup.browserRuntimeByHand')).toBeInTheDocument();
    expect(screen.queryByText('setup.stateUnavailable')).toBeNull();
  });

  it.each([
    ['成功', { ok: true, version: '3.5' }, ['managed']],
    ['失敗', { error: 'no binary' }, ['managed', 'system']],
  ])('P0956: AZITO 提供の tmux の導入は managed に切り替え、%s のとき muxRuntime は想定どおり', async (_name, answer, runtimes) => {
    mocks.api.mockImplementation(async (path: string) => (path.endsWith('/install-tmux') ? answer : {}));
    await open({ ...STATUS, tmux: no });
    expect(screen.getByText('setup.recommended')).toBeInTheDocument();
    await click('setup.installButton');
    expect(writes().filter(([method]) => method === 'PUT').map(([, , body]) => body.muxRuntime)).toEqual(runtimes);
    expect(writes().some(([, path]) => path === '/servers/box/install-tmux')).toBe(true);
  });
});
