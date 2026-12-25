import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useAddWindowModal } from './useAddWindowModal';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn(), sessions: vi.fn(), confirm: vi.fn(async () => true) }));
vi.mock('./useConfirm', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('../api/client', () => ({ api: mocks.api }));
vi.mock('./useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('./useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [], loading: false, error: null }) }));
vi.mock('./useServerStatuses', () => ({ useServerStatuses: () => ({ statuses: {} }) }));
vi.mock('./useMisaoInstallOffer', () => ({ useMisaoInstallOffer: () => (_server: string, run: () => unknown) => run() }));
vi.mock('./useMuxKindAvailability', () => ({ useMuxKindAvailability: () => ({}) }));
vi.mock('../lib/muxKindChoice', () => ({ muxKindSelectModel: () => ({ value: 'tmux' }), muxCreateFailureText: () => null }));
vi.mock('../lib/fetchServerSessions', () => ({ fetchSessionsForServers: mocks.sessions }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { error?: string; name?: string; server?: string }) => [key, options?.name, options?.server, options?.error].filter(Boolean).join(' ');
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

/** The mux creates `s:w` (with the session id a Windows host answers); the first `refusals` registrations fail. */
function creating(refusals: number, failure: () => unknown = () => REFUSED) {
  let left = refusals;
  mocks.api.mockImplementation(async (path: string) => {
    if (path.includes('/mux/workspaces')) return { target: 's:w', ref: 'r', windowName: 'w', agentSessionId: 'sid' };
    if (path === '/projects/1/windows' && left-- > 0) return failure();
    return { ok: true, id: 5 };
  });
}
const callsTo = (match: (path: string) => boolean) => mocks.api.mock.calls.filter(([p]) => match(String(p)));
const creations = () => callsTo((p) => p.includes('/mux/workspaces')).map(([p]) => p);
const registrations = () => callsTo((p) => p === '/projects/1/windows').map(([, o]) => JSON.parse((o as RequestInit).body as string));
const submit = (view: Awaited<ReturnType<typeof opened>>) => act(async () => { await view.result.current.handleAddWindow(); });

async function refusedOnce(refusals = 1, failure?: () => unknown) {
  creating(refusals, failure);
  const view = await opened();
  act(() => view.result.current.setAwNewSession('new'));
  await submit(view);
  return view;
}

it.each<[string, () => unknown]>([
  ['refused', () => REFUSED],
  ['not answered', () => Promise.reject(new Error('refused by the hub'))],
])('creates once when the registration is %s and sent again', async (_name, failure) => {
  const view = await refusedOnce(1, failure);
  expect(mocks.toast).toHaveBeenCalledWith('addWindow.registerFailed new:w local refused by the hub');
  await submit(view);
  expect(creations()).toHaveLength(1);
  expect(registrations()).toHaveLength(2);
  expect(registrations()[1]).toMatchObject({ ref: 'r', tmux_target: 's:w', agent_session_id: 'sid' });
  expect(view.result.current.addWindowOpen).toBe(false);
  expect(mocks.confirm).not.toHaveBeenCalled();
});

it('creates once from the quick add dialog too', async () => {
  creating(1);
  const view = renderHook(() => useAddWindowModal('1', { slug: 'demo' } as never, [{ name: 'local' }] as never, [], refresh, undefined, connect));
  await act(async () => { view.result.current.openQuickAddWindow('local', 'terminal'); });
  await submit(view);
  await submit(view);
  expect(creations()).toHaveLength(1);
  expect(registrations()).toHaveLength(2);
});

it('keeps the created window when only the label, which the registration alone uses, is changed', async () => {
  const view = await refusedOnce();
  act(() => view.result.current.setAwLabel('renamed'));
  await submit(view);
  expect(creations()).toHaveLength(1);
  expect(registrations()[1]).toMatchObject({ label: 'renamed', ref: 'r' });
});

it('does not reuse the created window once an input of the creation changes, and says it is left', async () => {
  const view = await refusedOnce();
  act(() => view.result.current.setAwNewWindowName('other'));
  await submit(view);
  expect(creations()).toEqual(['/servers/local/mux/workspaces', '/servers/local/mux/workspaces/new/windows']);
  expect(mocks.confirm).toHaveBeenCalledTimes(1);
  expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'addWindow.leftBehindMessage new:w local' }));
});

it('says the window is left when the dialog is closed, and creates anew afterwards', async () => {
  const view = await refusedOnce();
  expect(mocks.confirm).not.toHaveBeenCalled();
  await act(async () => { view.result.current.setAddWindowOpen(false); });
  expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'addWindow.leftBehindMessage new:w local' }));
  await act(async () => { await view.result.current.openAddWindow(); });
  act(() => view.result.current.setAwNewSession('new'));
  await submit(view);
  expect(creations()).toHaveLength(2);
  expect(mocks.confirm).toHaveBeenCalledTimes(1);
});

it('says nothing when the created window was then registered as an existing one', async () => {
  const view = await refusedOnce();
  act(() => { view.result.current.setAwMode('existing'); view.result.current.setAwTarget(view.result.current.getWindowTargets()[0].value); });
  await submit(view);
  expect(view.result.current.addWindowOpen).toBe(false);
  expect(mocks.confirm).not.toHaveBeenCalled();
});
