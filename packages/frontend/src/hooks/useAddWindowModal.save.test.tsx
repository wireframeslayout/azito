import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useAddWindowModal } from './useAddWindowModal';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn(), sessions: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api }));
vi.mock('./useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('./useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [], loading: false, error: null }) }));
vi.mock('./useServerStatuses', () => ({ useServerStatuses: () => ({ statuses: {} }) }));
vi.mock('./useMisaoInstallOffer', () => ({ useMisaoInstallOffer: () => (_server: string, run: () => unknown) => run() }));
vi.mock('./useMuxKindAvailability', () => ({ useMuxKindAvailability: () => ({}) }));
vi.mock('../lib/muxKindChoice', () => ({ muxKindSelectModel: () => ({ value: 'tmux' }), muxCreateFailureText: () => null }));
vi.mock('../lib/fetchServerSessions', () => ({ fetchSessionsForServers: mocks.sessions }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { error?: string }) => (options?.error ? `${key} ${options.error}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

const REFUSED = { error: 'refused by the hub' };
const connect = vi.fn();
const refresh = vi.fn();
const session = { name: 's', kind: 'tmux', windows: [{ index: 0, name: 'w', ref: 'r', windowId: null, panes: [{ index: 1 }] }] };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sessions.mockResolvedValue({ data: { local: [session] }, offline: [] });
});

async function opened() {
  const view = renderHook(() => useAddWindowModal('1', { slug: 'demo' } as never, [{ name: 'local' }] as never, [], refresh, undefined, connect));
  await act(async () => { await view.result.current.openAddWindow(); });
  return view;
}

/** Answers each path with `ok`, except the ones `refused` matches. */
const answer = (refused: (path: string) => boolean) => mocks.api.mockImplementation(async (path: string) => {
  if (refused(path)) return REFUSED;
  if (path.includes('/mux/workspaces')) return { target: 's:w', ref: 'r' };
  return { ok: true, id: 5 };
});

it.each<[string, (path: string) => boolean, (a: ReturnType<typeof useAddWindowModal>) => void]>([
  ['registering a session', (p) => p.endsWith('/windows/session'), (a) => { a.setAwMode('session'); a.setAwSelectedSession('s'); }],
  ['registering an existing window', (p) => p === '/projects/1/windows', (a) => { a.setAwMode('existing'); a.setAwTarget(a.getWindowTargets()[0].value); }],
  ['registering a new window', (p) => p === '/projects/1/windows', (a) => { a.setAwNewSession('new'); }],
])('keeps the dialog open when %s is refused', async (_name, refused, fill) => {
  answer(refused);
  const view = await opened();
  act(() => fill(view.result.current));
  act(() => fill(view.result.current));
  await act(async () => { await view.result.current.handleAddWindow(); });
  expect(mocks.toast).toHaveBeenCalledWith('addWindow.addFailed refused by the hub');
  expect(view.result.current.addWindowOpen).toBe(true);
  expect(view.result.current.addWindowLoading).toBe(false);
  expect(connect).not.toHaveBeenCalled();
});

it('does not start the agent when the move to the working directory is refused', async () => {
  answer((p) => p.endsWith('/send-keys'));
  const view = await opened();
  act(() => { view.result.current.setAwNewSession('new'); view.result.current.setAwWorkDir('/srv/app'); view.result.current.setAwAgent('custom'); view.result.current.setAwNewCommand('run-me'); });
  await act(async () => { await view.result.current.handleAddWindow(); });
  expect(mocks.toast).toHaveBeenCalledWith('addWindow.cdFailed refused by the hub');
  expect(mocks.api.mock.calls.some(([p]) => String(p).endsWith('/launch-agent'))).toBe(false);
});

it('says the agent did not start when the hub refuses to launch it', async () => {
  answer((p) => p.endsWith('/launch-agent'));
  const view = await opened();
  act(() => { view.result.current.setAwNewSession('new'); view.result.current.setAwAgent('custom'); view.result.current.setAwNewCommand('run-me'); });
  await act(async () => { await view.result.current.handleAddWindow(); });
  expect(mocks.toast).toHaveBeenCalledWith('addWindow.agentLaunchFailed refused by the hub');
});
