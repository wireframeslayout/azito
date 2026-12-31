import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useAddWindowModal } from './useAddWindowModal';
import { attachTaskWindow, type TaskWindowExtra } from '../lib/taskWindowAttach';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn(), sessions: vi.fn(), confirm: vi.fn(async () => true) }));
vi.mock('./useConfirm', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('../api/client', () => ({
  api: mocks.api,
  // The same answers with their status: a body may name its own (`httpStatus`), else an error body is a 400.
  apiWithStatus: async (path: string, options?: RequestInit) => {
    const body = await mocks.api(path, options) as { error?: string; httpStatus?: number };
    return { status: body.httpStatus ?? (body.error ? 400 : 200), body };
  },
}));
vi.mock('./useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('./useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [], loading: false, error: null }) }));
vi.mock('./useServerStatuses', () => ({ useServerStatuses: () => ({ statuses: {} }) }));
vi.mock('./useMisaoInstallOffer', () => ({ useMisaoInstallOffer: () => (_server: string, run: () => unknown) => run() }));
vi.mock('./useMuxKindAvailability', () => ({ useMuxKindAvailability: () => ({}) }));
vi.mock('../lib/muxKindChoice', () => ({ muxKindSelectModel: () => ({ value: 'tmux' }), muxCreateFailureText: (res: { error?: string }) => res.error ?? null }));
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

/** The messages of the notices that stay until read. */
const notices = () => mocks.confirm.mock.calls.map((call) => (call as unknown as [{ message: string }])[0].message);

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
  expect(view.result.current.awError).toBe('addWindow.addFailed refused by the hub');
  expect(view.result.current.addWindowOpen).toBe(true);
  expect(view.result.current.addWindowLoading).toBe(false);
  expect(connect).not.toHaveBeenCalled();
});

const REASON = 'refused by the hub';
type Failure = 'refused' | 'unanswered';
const fail = (how: Failure) => (how === 'refused' ? REFUSED : Promise.reject(new Error(REASON)));
const IMPORT = 'addWindow.nextImport';
const calls = (match: (path: string) => boolean) => mocks.api.mock.calls.map(([p]) => String(p)).filter(match);
const creations = () => calls((p) => p.includes('/mux/workspaces'));

/** The mux creates `s:w`; the step `broken` names fails as `how` says. */
function failingAt(broken: 'create' | 'register' | 'launch' | 'none', how: Failure = 'refused') {
  const step = (path: string) => (path.includes('/mux/workspaces') ? 'create' : path === '/projects/1/windows' ? 'register'
    : path.endsWith('/launch-agent') ? 'launch' : null);
  mocks.api.mockImplementation(async (path: string) => {
    if (step(path) === broken) return fail(how);
    if (step(path) === 'create') return { target: 's:w', ref: 'r', windowName: 'w' };
    return { ok: true, id: 5 };
  });
}

/** Fills the new-window form with a working directory and an agent, then sends it. */
async function sendNew(view: Awaited<ReturnType<typeof opened>>) {
  act(() => { view.result.current.setAwNewSession('new'); view.result.current.setAwWorkDir('/srv/app'); view.result.current.setAwAgent('custom'); view.result.current.setAwNewCommand('run-me'); });
  await act(async () => { await view.result.current.handleAddWindow(); });
}

async function quickOpened() {
  const view = renderHook(() => useAddWindowModal('1', { slug: 'demo' } as never, [{ name: 'local' }] as never, [], refresh, undefined, connect));
  await act(async () => { view.result.current.openQuickAddWindow('local', 'terminal'); });
  return view;
}

it('keeps the dialog and what was typed when the hub refuses to create the window', async () => {
  failingAt('create');
  const view = await opened();
  await sendNew(view);
  expect(view.result.current.awError).toBe(REASON);
  expect(view.result.current.addWindowOpen).toBe(true);
  expect(view.result.current.awNewSession).toBe('new');
  expect(notices()).toEqual([]);
});

it('does not say the window was not created when the create request got no answer', async () => {
  failingAt('create', 'unanswered');
  const view = await opened();
  await sendNew(view);
  expect(notices()).toEqual([`addWindow.createUnknown ${REASON}`]);
  expect(view.result.current.addWindowOpen).toBe(false);
  expect(view.result.current.addWindowLoading).toBe(false);
  expect(refresh).toHaveBeenCalled();
});

it.each<['register' | 'launch', Failure, string[]]>([
  ['register', 'refused', [`addWindow.registerRefused ${REASON}`, 'addWindow.skippedAgent', IMPORT]],
  ['register', 'unanswered', [`addWindow.registerUnknown ${REASON}`, 'addWindow.skippedAgent', 'addWindow.nextImportIfMissing']],
  ['launch', 'refused', ['addWindow.registered', `addWindow.launchRefused ${REASON}`, 'addWindow.nextTerminal']],
  ['launch', 'unanswered', ['addWindow.registered', `addWindow.launchUnknown ${REASON}`, 'addWindow.nextTerminal']],
])('closes the dialog and says what was done when %s is %s', async (step, how, rest) => {
  failingAt(step, how);
  const view = await opened();
  await sendNew(view);
  expect(notices()).toEqual([['addWindow.created new:w local', ...rest].join(' ')]);
  expect(view.result.current.addWindowOpen).toBe(false);
  expect(view.result.current.addWindowLoading).toBe(false);
  expect(creations()).toHaveLength(1);
  expect(calls((p) => p.endsWith('/send-keys'))).toHaveLength(0);
  expect(calls((p) => p.endsWith('/launch-agent'))).toHaveLength(step === 'launch' ? 1 : 0);
});

it.each<Failure>(['refused', 'unanswered'])('closes the quick add dialog too when the registration is %s', async (how) => {
  failingAt('register', how);
  const view = await quickOpened();
  await act(async () => { await view.result.current.handleAddWindow(); });
  expect(view.result.current.awQuickAddOpen).toBe(false);
  expect(notices()).toHaveLength(1);
  expect(notices()[0]).toContain(how === 'refused' ? 'addWindow.registerRefused' : 'addWindow.registerUnknown');
  expect(notices()[0]).not.toContain('addWindow.skipped');
});

it('says nothing more when every step is done', async () => {
  failingAt('none');
  const view = await opened();
  await sendNew(view);
  expect(notices()).toEqual([]);
  expect(view.result.current.addWindowOpen).toBe(false);
});

it.each([
  "/srv/my app/作業 it's \"x\" $y; a & (b)",
  '/srv/plain',
])('asks for the window in the chosen folder: %s', async (folder) => {
  failingAt('none');
  const view = await opened();
  act(() => { view.result.current.setAwNewSession('new'); view.result.current.setAwWorkDir(folder); view.result.current.setAwAgent('custom'); view.result.current.setAwNewCommand('run-me'); });
  await act(async () => { await view.result.current.handleAddWindow(); });
  const [, options] = mocks.api.mock.calls.find(([p]) => String(p).includes('/mux/workspaces')) as [string, { body: string }];
  expect(JSON.parse(options.body).cwd).toBe(folder);
  expect(calls((p) => p.endsWith('/send-keys'))).toEqual([]);
});

it('opens the terminal only after the agent has been sent to it', async () => {
  let answer: (body: unknown) => void = () => {};
  failingAt('none');
  const usual = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation((path: string) => (path.endsWith('/launch-agent') ? new Promise((resolve) => { answer = resolve; }) : usual(path)));
  const view = await opened();
  act(() => { view.result.current.setAwNewSession('new'); view.result.current.setAwAgent('custom'); view.result.current.setAwNewCommand('run-me'); });
  let sent: Promise<void> = Promise.resolve();
  await act(async () => { sent = view.result.current.handleAddWindow(); });
  expect(connect).not.toHaveBeenCalled();
  await act(async () => { answer({ ok: true }); await sent; });
  expect(connect).toHaveBeenCalledTimes(1);
});

it('attaches a task window to its task before the agent is started in it', async () => {
  failingAt('none');
  const order: string[] = [];
  const usual = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation((path: string) => {
    if (path.endsWith('/launch-agent')) order.push('launch');
    return usual(path);
  });
  const attach = vi.fn(async () => { order.push('attach'); return { ok: true as const, tmuxTarget: 's:w' }; });
  const view = renderHook(() => useAddWindowModal('1', { slug: 'demo' } as never, [{ name: 'local' }] as never, [], refresh, undefined, connect, attach));
  await act(async () => { await view.result.current.openAddWindow(true, undefined, 9); });
  await sendNew(view);
  expect(order).toEqual(['attach', 'launch']);
});

it('registers the folder of a window without an agent too, so that it is made again there', async () => {
  failingAt('none');
  const view = await opened();
  act(() => { view.result.current.setAwNewSession('new'); view.result.current.setAwWorkDir('/srv/app'); });
  await act(async () => { await view.result.current.handleAddWindow(); });
  const [, options] = mocks.api.mock.calls.find(([p]) => p === '/projects/1/windows') as [string, { body: string }];
  expect(JSON.parse(options.body).working_directory).toBe('/srv/app');
});

/** The real callee: it answers a failure, it does not throw one. */
const attachReal = (taskId: number, serverName: string, tmuxTarget: string, label: string, _activate: boolean, extra?: TaskWindowExtra) =>
  attachTaskWindow(taskId, serverName, tmuxTarget, label, extra);

it.each<Failure>(['refused', 'unanswered'])('starts no agent where attaching the window to its task is %s, says so and closes', async (how) => {
  failingAt('none');
  const usual = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation(async (path: string) => (path === '/tasks/9/windows' ? fail(how) : usual(path)));
  const view = renderHook(() => useAddWindowModal('1', { slug: 'demo' } as never, [{ name: 'local' }] as never, [], refresh, undefined, connect, attachReal));
  await act(async () => { await view.result.current.openAddWindow(true, undefined, 9); });
  await sendNew(view);
  expect(calls((p) => p.endsWith('/launch-agent'))).toEqual([]);
  expect(notices()).toEqual([['addWindow.created new:w local', 'addWindow.registered', `addWindow.attachFailed ${REASON}`, 'addWindow.skippedAgent', 'addWindow.nextTerminal'].join(' ')]);
  expect(view.result.current.addWindowOpen).toBe(false);
  expect(creations()).toHaveLength(1);
});

it('does not create a second window while the first one is being sent', async () => {
  let answer: (body: unknown) => void = () => {};
  mocks.api.mockImplementation((path: string) => (path.includes('/mux/workspaces') ? new Promise((resolve) => { answer = resolve; }) : Promise.resolve({ ok: true, id: 5 })));
  const view = await opened();
  act(() => view.result.current.setAwNewSession('new'));
  let first: Promise<void> = Promise.resolve();
  act(() => { first = view.result.current.handleAddWindow(); });
  await act(async () => { await view.result.current.handleAddWindow(); });
  await act(async () => { answer({ target: 's:w', ref: 'r', windowName: 'w' }); await first; });
  expect(creations()).toHaveLength(1);
});

/** The hub's answers when it lost the agent or the daemon in mid-call: the step may already be done. */
const CUT_OFF = [
  { httpStatus: 503, error: 'agent_unreachable', reason: 'timeout' },
  { httpStatus: 503, error: 'agent_unreachable', reason: 'unreachable' },
  { httpStatus: 503, error: 'mux_driver_unavailable', kind: 'misao', reason: 'daemon_unreachable' },
  { httpStatus: 409, error: 'mux_kind_unavailable', kind: 'misao', reason: 'daemon_unreachable' },
  { httpStatus: 500, error: 'create window failed: timeout' },
];
/** The request never left the hub. */
const NOT_SENT = [
  { httpStatus: 503, error: 'agent_unreachable', reason: 'circuit_open' },
  { httpStatus: 503, error: 'agent_unreachable', reason: 'refused' },
  // Refused before anything was asked of the mux: no misao, one that does not run, and one Windows does not let run.
  { httpStatus: 409, error: 'mux_kind_unavailable', kind: 'misao', reason: 'not_installed', created: false },
  { httpStatus: 409, error: 'mux_kind_unavailable', kind: 'misao', reason: 'daemon_unreachable', created: false },
  { httpStatus: 409, error: 'mux_kind_unavailable', kind: 'misao', reason: 'app_control_blocked', created: false },
];

function answering(broken: 'create' | 'launch', answer: object) {
  failingAt('none');
  const usual = mocks.api.getMockImplementation()!;
  const suffix = { create: '/mux/workspaces', launch: '/launch-agent' }[broken];
  mocks.api.mockImplementation(async (path: string) => (path.endsWith(suffix) ? answer : usual(path)));
}

it.each(CUT_OFF)('does not say the window was not created on $error $reason', async (answer) => {
  answering('create', answer);
  const view = await opened();
  await sendNew(view);
  expect(notices()).toHaveLength(1);
  expect(notices()[0]).toContain('addWindow.createUnknown');
  expect(view.result.current.addWindowOpen).toBe(false);
});

it.each(NOT_SENT)('keeps the dialog on $error $reason when creating', async (answer) => {
  answering('create', answer);
  const view = await opened();
  await sendNew(view);
  expect(view.result.current.addWindowOpen).toBe(true);
  expect(notices()).toEqual([]);
  expect(view.result.current.awError).not.toBeNull();
});

it.each(['launch'] as const)('calls the %s unconfirmed when the answer was cut off, and refused when nothing was sent', async (step) => {
  for (const [answers, wording] of [[CUT_OFF, `addWindow.${step}Unknown`], [NOT_SENT, `addWindow.${step}Refused`]] as const) {
    for (const answer of answers) {
      mocks.confirm.mockClear();
      answering(step, answer);
      const view = await opened();
      await sendNew(view);
      expect(notices()).toHaveLength(1);
      expect(notices()[0]).toContain(wording);
    }
  }
}, 20_000);

it('keeps why a window was not made until the next try, however long that takes', async () => {
  vi.useFakeTimers();
  answer((path) => path.endsWith('/windows/session'));
  const view = await opened();
  act(() => { view.result.current.setAwMode('session'); view.result.current.setAwSelectedSession('s'); });
  act(() => view.result.current.setAwSelectedSession('s'));
  await act(async () => { await view.result.current.handleAddWindow(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(view.result.current.awError).toBe('addWindow.addFailed refused by the hub');
  await act(async () => { await view.result.current.openAddWindow(); });
  expect(view.result.current.awError).toBeNull();
  vi.useRealTimers();
});
