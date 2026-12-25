// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { WindowStatusDropdown } from './WindowStatusDropdown';

const server = vi.hoisted(() => ({ status: 'online' as string | undefined }));
vi.mock('../hooks/useServerStatuses', () => ({
  useServerStatuses: () => ({ statuses: server.status ? { local: { status: server.status } } : {} }),
}));
const showToast = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));
vi.mock('../api/client', () => ({ api }));
vi.mock('../hooks/useAgentDefinitions', () => ({
  useAgentDefinitions: () => ({ agents: [{ type: 'claude', label: 'Claude Code', launchable: true }] }),
}));

const win = { id: 1, ownerType: 'project', serverName: 'local', tmuxTarget: 'main:1', windowType: 'agent', workerType: 'claude', isPrimary: false };
const listed = [{ name: 'main', windows: [{ index: 1, name: 'w', windowId: 1, ref: 'r', panes: [] }] }];

function open(over: { window?: object; sessions?: object[] | null } = {}) {
  const project = { id: 1, name: 'P', windows: [{ ...win, ...over.window }] };
  const sessions = over.sessions === null ? undefined : (over.sessions ?? listed);
  render(<WindowStatusDropdown serverName="local" target="main:1" project={project as never} allTasks={[]} sessions={sessions as never} />);
  fireEvent.click(screen.getByRole('button', { expanded: false }));
}

beforeAll(async () => { await i18n.changeLanguage('ja'); });
beforeEach(() => { server.status = 'online'; showToast.mockClear(); api.mockReset(); });

describe('WindowStatusDropdown の文言', () => {
  it('日本語で表示する', () => {
    open();
    expect(screen.getByRole('button', { name: 'ウィンドウの状態' })).toBeInTheDocument();
    for (const text of ['ウィンドウの状態', '種類', '状態', 'プロジェクト', 'タスク', 'セッションを取得', 'ペインを保存', '未取得']) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
  });
});

describe('WindowStatusDropdown の状態欄', () => {
  it('サーバーに届き、一覧にウィンドウがあるときはオンライン', () => {
    open();
    expect(screen.getByText('オンライン')).toBeInTheDocument();
  });

  it('サーバーがオフラインならオフライン', () => {
    server.status = 'offline';
    open();
    expect(screen.getByText('オフライン')).toBeInTheDocument();
    expect(screen.queryByText('オンライン')).not.toBeInTheDocument();
  });

  it('スリープ中はスリープ中', () => {
    open({ window: { sleeping: true } });
    expect(screen.getByText('スリープ中')).toBeInTheDocument();
  });

  it.each([
    ['サーバーの状態が確認中', 'checking', undefined],
    ['一覧がまだ無い', 'online', null],
    ['一覧が古い', 'online', [{ ...listed[0], stale: true }]],
  ])('%sときは状態欄を出さない', (_label, status, sessions) => {
    server.status = status as string;
    open({ sessions: sessions as never });
    expect(screen.queryByText('状態')).not.toBeInTheDocument();
    expect(screen.queryByText(/オンライン|online/)).not.toBeInTheDocument();
  });
});

describe('WindowStatusDropdown の一覧に無いウィンドウ', () => {
  const misaoRef = { kind: 'misao', workspace: 'ws', window: 'w_01J8ZK3M5N7P9Q2R4S6T8V0WXY' };
  const answer = (unavailable: object[], sessions: object[] = []) => api.mockResolvedValue({ sessions, unavailable });
  const settled = () => act(async () => {});

  it('取り直した一覧にも無ければ、左の一覧と同じくオフライン', async () => {
    answer([]);
    open({ sessions: [] });
    expect(await screen.findByText('オフライン')).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/servers/local/sessions?detail=1', undefined);
  });

  it('ウィンドウの mux が一覧を取れないときは状態欄を出さない（過去の一覧が無い初回）', async () => {
    answer([{ kind: 'misao', reason: 'daemon_unreachable' }]);
    open({ sessions: [], window: { muxRef: misaoRef } });
    await settled();
    expect(api).toHaveBeenCalled();
    expect(screen.queryByText('状態')).not.toBeInTheDocument();
  });

  it('取れないのがほかの mux だけなら、オフライン', async () => {
    answer([{ kind: 'misao', reason: 'daemon_unreachable' }]);
    open({ sessions: [], window: { muxRef: { kind: 'tmux', workspace: 'main', window: 'w' } } });
    expect(await screen.findByText('オフライン')).toBeInTheDocument();
  });

  it('一覧の取り直しに失敗したら状態欄を出さない', async () => {
    api.mockRejectedValue(new Error('boom'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    open({ sessions: [] });
    await settled();
    expect(screen.queryByText('状態')).not.toBeInTheDocument();
  });

  it('terminalRef の windowId で窓を見つける（target が合わなくても）', () => {
    const project = { id: 1, name: 'P', windows: [win] };
    render(
      <WindowStatusDropdown serverName="local" target="w1" terminalRef={{ kind: 'windowId', serverName: 'local', windowId: 1, pane: 0 }}
        project={project as never} allTasks={[]} sessions={listed as never} />,
    );
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(screen.getByText('オンライン')).toBeInTheDocument();
  });
});

describe('WindowStatusDropdown の操作が失敗したとき', () => {
  const onChanged = vi.fn();
  beforeEach(() => { onChanged.mockClear(); api.mockResolvedValue({ error: '理由' }); });
  const failed = async () => {
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(showToast.mock.calls).toEqual([['失敗しました: 理由', { error: true }]]);
    expect(onChanged).not.toHaveBeenCalled();
  };
  const openRegistered = () => {
    render(<WindowStatusDropdown serverName="local" target="main:1" project={{ id: 1, name: 'P', windows: [win] } as never} allTasks={[]} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { expanded: false }));
  };

  it.each(['セッションを取得', 'ペインを保存'])('%s', async (name) => {
    openRegistered();
    fireEvent.click(screen.getByRole('button', { name }));
    await failed();
  });

  it('種類の変更は、選ぶ欄を閉じない', async () => {
    openRegistered();
    fireEvent.click(screen.getByRole('button', { name: 'ウィンドウの種類を変更' }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'terminal' } });
    await failed();
    expect(screen.getByRole('combobox')).toBeInTheDocument();
  });

  it('登録は、選んだ種類を残す', async () => {
    render(<WindowStatusDropdown serverName="local" target="main:9" muxKind="tmux" projectId={1} project={{ id: 1, name: 'P', windows: [] } as never} allTasks={[]} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'claude' } });
    fireEvent.click(screen.getByRole('button', { name: 'プロジェクトに登録' }));
    await failed();
    expect(screen.getByRole('combobox')).toHaveValue('claude');
  });
});
