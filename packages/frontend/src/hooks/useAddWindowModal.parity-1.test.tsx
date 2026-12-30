import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useAddWindowModal } from './useAddWindowModal';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn(), sessions: vi.fn(), confirm: vi.fn(async () => true) }));
vi.mock('./useConfirm', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('../api/client', () => ({
  api: mocks.api,
  apiWithStatus: async (path: string, options?: RequestInit) => {
    const body = await mocks.api(path, options) as { error?: string };
    return { status: body.error ? 409 : 200, body };
  },
}));
vi.mock('./useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('./useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [], loading: false, error: null }) }));
vi.mock('./useServerStatuses', () => ({ useServerStatuses: () => ({ statuses: {} }) }));
vi.mock('./useMuxKindAvailability', () => ({ useMuxKindAvailability: () => ({}) }));
vi.mock('../lib/fetchServerSessions', () => ({ fetchSessionsForServers: mocks.sessions }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

const connect = vi.fn();
const attach = vi.fn(async (): Promise<{ ok: true; tmuxTarget: string } | { ok: false; reason: string }> => ({ ok: true, tmuxTarget: 's:w' }));
const SERVERS = [{ name: 'local', defaultMux: 'tmux' }];
const creations = () => mocks.api.mock.calls.filter(([p]) => String(p).includes('/mux/workspaces')).map(([, o]) => JSON.parse(o.body));
let createAnswers: unknown[];

beforeEach(() => {
  vi.clearAllMocks();
  createAnswers = [];
  mocks.sessions.mockResolvedValue({ data: { local: [] }, offline: [] });
  mocks.api.mockImplementation(async (path: string) => {
    if (path.includes('/mux/workspaces')) return createAnswers.shift() ?? { target: 's:w', ref: 'r', windowName: 'w' };
    if (path.includes('/workers/models')) return [{ id: 'opus', label: 'Opus' }];
    return { ok: true, id: 5 };
  });
});

const hook = () => renderHook(() => useAddWindowModal('1', { slug: 'demo' } as never, SERVERS as never, [{ serverName: 'local', workingDirectory: '/srv/app' }], vi.fn(), undefined, connect, attach));
async function opened(taskId?: number) {
  const view = hook();
  await act(async () => { await view.result.current.openAddWindow(false, undefined, taskId); });
  return view;
}
const submit = (view: ReturnType<typeof hook>) => act(async () => { await view.result.current.handleAddWindow(); });

it('P0240: 選び忘れ（窓・セッション・セッション名・起動コマンド）は知らせて止める', async () => {
  const view = await opened();
  for (const [prepare, message] of [
    [(a: ReturnType<typeof useAddWindowModal>) => a.setAwMode('existing'), 'addWindow.selectWindowError'],
    [(a: ReturnType<typeof useAddWindowModal>) => a.setAwMode('session'), 'addWindow.selectSessionError'],
    [(a: ReturnType<typeof useAddWindowModal>) => { a.setAwMode('new'); a.setAwNewSession(' '); }, 'addWindow.sessionNameRequired'],
    [(a: ReturnType<typeof useAddWindowModal>) => { a.setAwNewSession('demo'); a.setAwAgent('custom'); }, 'addWindow.agentCommandUnavailable'],
  ] as const) {
    act(() => prepare(view.result.current));
    await submit(view);
    expect(view.result.current.awError).toBe(message);
  }
  expect(mocks.api).not.toHaveBeenCalled();
});

it('P0241: 同じ名前の窓があると「すでにあります」と知らせる', async () => {
  createAnswers = [{ error: 'window_exists', windowName: 'w' }];
  const view = await opened();
  await submit(view);
  expect(view.result.current.awError).toBe('addWindow.windowExistsError');
  expect(view.result.current.addWindowOpen).toBe(true);
});

it('P0242: メモリなどが足りないと警告し、「それでも」で force を付けて続ける', async () => {
  const resources = { level: 'critical' };
  createAnswers = [{ error: 'insufficient_resources', resources }];
  const view = await opened();
  await submit(view);
  expect(view.result.current.awResourceWarning?.resources).toEqual(resources);
  await act(async () => { view.result.current.awResourceWarning!.retry(); });
  expect(creations().map((b) => b.force)).toEqual([false, true]);
  expect(connect).toHaveBeenCalled();
});

it('P0243: 追加できたら窓を登録して、すぐそのタブを開く', async () => {
  const view = await opened();
  await submit(view);
  const [, options] = mocks.api.mock.calls.find(([p]) => p === '/projects/1/windows')!;
  expect(JSON.parse(options.body)).toEqual({ server_name: 'local', tmux_target: 's:w', ref: 'r', label: '', working_directory: '/srv/app' });
  expect(connect).toHaveBeenCalledWith({ kind: 'windowId', serverName: 'local', windowId: 5, pane: 1 }, 1);
  expect(view.result.current.addWindowOpen).toBe(false);
});

it('P0244: misao が入っていないサーバーではその場で導入を提案し、入れてから作り直す', async () => {
  createAnswers = [{ error: 'mux_kind_unavailable', kind: 'misao', reason: 'not_installed' }];
  const view = await opened();
  await submit(view);
  expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'misaoInstall.title' }));
  expect(mocks.api).toHaveBeenCalledWith('/servers/local/install-misao', { method: 'POST' });
  expect(creations()).toHaveLength(2);
  expect(connect).toHaveBeenCalled();
});

it('P0245: タスクの画面から開くと、足した窓がそのタスクに結び付き、失敗は小窓の中で知らせる', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await submit(await opened(9));
  expect(attach).toHaveBeenCalledWith(9, 'local', 's:w', '', true, { ref: 'r' });
  expect(connect).not.toHaveBeenCalled();
  // Attaching a whole session: an attachment that fails, or is rejected, is said in the dialog.
  mocks.sessions.mockResolvedValue({ data: { local: [{ name: 's', kind: 'tmux', windows: [{ name: 'w', ref: 'r', index: 0, windowId: null, panes: [] }] }] }, offline: [] });
  attach.mockRejectedValueOnce(new Error('no'));
  const view = await opened(9);
  act(() => { view.result.current.setAwMode('session'); view.result.current.setAwSelectedSession('s'); });
  await submit(view);
  expect(view.result.current.awError).toBe('addWindow.taskWindowAddFailed');
  attach.mockResolvedValueOnce({ ok: false, reason: 'no' });
  const again = await opened(9);
  act(() => { again.result.current.setAwMode('session'); again.result.current.setAwSelectedSession('s'); });
  await submit(again);
  expect(again.result.current.awError).toBe('addWindow.attachFailed');
  expect(again.result.current.addWindowOpen).toBe(true);
});

it('P0246: クイック追加は先に画面を出し、モデル一覧は後から埋まる', async () => {
  let resolve!: (v: unknown) => void;
  mocks.sessions.mockReturnValue(new Promise((r) => { resolve = r; }));
  const view = hook();
  act(() => view.result.current.openQuickAddWindow('local', 'claude'));
  expect(view.result.current.awQuickAddOpen).toBe(true);
  expect(view.result.current.awQuickAddLoading).toBe(true);
  expect(view.result.current.awWorkerModels).toEqual([]);
  await act(async () => { resolve({ data: { local: [] }, offline: [] }); });
  expect(view.result.current.awQuickAddLoading).toBe(false);
  expect(view.result.current.awWorkerModels).toEqual([{ id: 'opus', label: 'Opus' }]);
});

it('P0247: 開くと最初のサーバー・作業ディレクトリ・プロジェクト名のセッションが入っている', async () => {
  const view = await opened();
  expect(view.result.current).toMatchObject({ awServer: 'local', awWorkDir: '/srv/app', awNewSession: 'demo' });
});
