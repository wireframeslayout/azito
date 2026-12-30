import { EventEmitter } from 'events';
import { runOf, runKeyed, runKeyedLog } from '../testing/runKeyedTaskRepo';
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import { RecoverStuckTasksUseCase } from './RecoverStuckTasksUseCase';
import { MuxDriverRegistry } from '../../tmux/MuxDriverRegistry';
import type { IMuxClient } from '../../tmux/IMuxClient';
import type { ServerConfig } from '../../servers/Server';
import { MuxDriverUnavailableError } from '../../tmux/MuxCapabilityError';
import { TaskTempFiles } from '../../../shared/os/taskTempFiles';

vi.mock('fs');

const devopsType = {
  name: 'devops', label: 'DevOps', description: '',
  phases: [{ name: 'implementing', label: 'Implementing', tags: ['implementing'], questions: true, testFailed: false, planApproval: false, selfReviewRetry: false, pushVerify: false, skillCommand: 'azt-implement' }],
};

function task(id: number, serverName: string) {
  return { id, projectId: 1, unitId: 1, serverName, status: 'running', runEngine: 'legacy', runStarted: true, currentPhase: 'implementing', tmuxWindow: `task-${id}`, updatedAt: '2026-06-16T00:00:00Z' };
}

describe('RecoverStuckTasksUseCase with a misao server whose driver is unavailable', () => {
  it('skips only the misao task and still recovers the tmux task', async () => {
    vi.mocked(fs.readdirSync).mockReturnValue([]);
    vi.mocked(fs.readFileSync).mockReturnValue('');
    const servers: Record<string, ServerConfig> = {
      'misao-server': { name: 'misao-server', type: 'local', defaultMux: 'misao' as const, muxRuntime: 'system' } as ServerConfig,
      'tmux-server': { name: 'tmux-server', type: 'local', defaultMux: 'tmux' as const, muxRuntime: 'system' } as ServerConfig,
    };
    const tmuxDriver = {
      kind: 'tmux',
      resolvePane: vi.fn().mockResolvedValue('%0'),
      probePane: vi.fn().mockResolvedValue({ alive: true, verified: true }),
      sendKeysToHandle: vi.fn().mockResolvedValue(undefined),
    } as unknown as IMuxClient;
    const registry = new MuxDriverRegistry();
    registry.register('tmux', tmuxDriver);
    const resumeStateMachine = vi.fn().mockResolvedValue(undefined);
    const logger = { info: vi.fn(), warn: vi.fn() };
    const tasks = [task(20, 'misao-server'), task(21, 'tmux-server')];

    const useCase = new RecoverStuckTasksUseCase(
      runKeyed({
        findByStatus: vi.fn((status: string) => (status === 'running' ? tasks : [])),
        findById: vi.fn((id: number) => tasks.find((t) => t.id === id) ?? null),
        updateStatus: vi.fn(), updateCurrentPhase: vi.fn(),
      } as never),
      { findById: vi.fn().mockReturnValue({ id: 1, workerExecutionMode: 'tmux-pipe', unitType: 'devops' }) } as never,
      { findByName: (name: string) => servers[name] ?? null } as never,
      { findById: vi.fn().mockReturnValue({ id: 1, defaultUnitId: null }) } as never,
      { find: vi.fn().mockReturnValue(null), findByProject: vi.fn().mockReturnValue([]) } as never,
      runKeyedLog({ findByTask: vi.fn().mockReturnValue([]), append: vi.fn() } as never),
      registry,
      { events: new EventEmitter(), getRunning: vi.fn().mockReturnValue({}), resumeStateMachine, isPushCompleted: vi.fn().mockResolvedValue(false) } as never,
      { findLatestByRunPhase: vi.fn().mockReturnValue(null), supersedeRunningOfRun: vi.fn(), findLatestEventByType: vi.fn().mockReturnValue(null) } as never,
      logger,
      { getOrThrow: vi.fn(() => devopsType), get: vi.fn(() => devopsType) } as never,
      // The misao task's window is a misao one (its row says so); a task without a row is read by its window string.
      { findByTask: vi.fn((id: number) => (id === 20 ? [{ isPrimary: true, ownerType: 'task', tmuxTarget: 'azito:w_01M3XFD8H97JCPKS5Y5BH3JZQH', muxRef: { kind: 'misao', workspace: 'azito', window: 'w_01M3XFD8H97JCPKS5Y5BH3JZQH' } }] : [])) } as never,
      new TaskTempFiles('/tmp', 'linux'),
    );

    await expect(useCase.run()).resolves.toBeUndefined();

    expect(resumeStateMachine).toHaveBeenCalledTimes(1);
    expect(resumeStateMachine).toHaveBeenCalledWith(1, runOf(21));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('task 20'));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('driver_not_registered'));
  });
});

describe('RecoverStuckTasksUseCase with a connected misao driver', () => {
  const WINDOW_ID = 'w_01M3XFD8H97JCPKS5Y5BH3JZQH';

  /** `exists`: in which mux a window of this name exists (the lookup a task without a window row needs). */
  function build(taskRow: Record<string, unknown>, windows: unknown[], exists: { tmux: boolean; misao: boolean } = { tmux: false, misao: true }) {
    vi.mocked(fs.readdirSync).mockReturnValue([]);
    vi.mocked(fs.readFileSync).mockReturnValue('');
    const misaoDriver = {
      kind: 'misao',
      resolvePane: vi.fn().mockResolvedValue('p_01M3XFD8H97JCPKS5Y5BH3JZQH'),
      probePane: vi.fn().mockResolvedValue({ alive: true, verified: true }),
      sendKeysToHandle: vi.fn().mockResolvedValue(undefined),
      windowExists: vi.fn(async () => exists.misao),
    };
    const registry = new MuxDriverRegistry();
    registry.register('misao', misaoDriver as unknown as IMuxClient);
    const tmuxDriver = {
      kind: 'tmux',
      resolvePane: vi.fn().mockResolvedValue('%0'),
      probePane: vi.fn().mockResolvedValue({ alive: true, verified: true }),
      sendKeysToHandle: vi.fn().mockResolvedValue(undefined),
      windowExists: vi.fn(async () => exists.tmux),
    };
    registry.register('tmux', tmuxDriver as unknown as IMuxClient);
    const resumeStateMachine = vi.fn().mockResolvedValue(undefined);
    const logger = { info: vi.fn(), warn: vi.fn() };
    const useCase = new RecoverStuckTasksUseCase(
      runKeyed({
        findByStatus: vi.fn((status: string) => (status === 'running' ? [taskRow] : [])),
        findById: vi.fn((id: number) => (taskRow.id === id ? taskRow : null)),
        updateStatus: vi.fn(), updateCurrentPhase: vi.fn(),
      } as never),
      { findById: vi.fn().mockReturnValue({ id: 1, workerExecutionMode: 'tmux-pipe', unitType: 'devops' }) } as never,
      { findByName: () => ({ name: 'misao-server', type: 'local', defaultMux: 'misao' as const, muxRuntime: 'system' }) } as never,
      { findById: vi.fn().mockReturnValue({ id: 1, defaultUnitId: null }) } as never,
      { find: vi.fn().mockReturnValue(null), findByProject: vi.fn().mockReturnValue([]) } as never,
      runKeyedLog({ findByTask: vi.fn().mockReturnValue([]), append: vi.fn() } as never),
      registry,
      { events: new EventEmitter(), getRunning: vi.fn().mockReturnValue({}), resumeStateMachine, isPushCompleted: vi.fn().mockResolvedValue(false) } as never,
      { findLatestByRunPhase: vi.fn().mockReturnValue(null), supersedeRunningOfRun: vi.fn(), findLatestEventByType: vi.fn().mockReturnValue(null) } as never,
      logger,
      { getOrThrow: vi.fn(() => devopsType), get: vi.fn(() => devopsType) } as never,
      { findByTask: vi.fn().mockReturnValue(windows) } as never,
      new TaskTempFiles('/tmp', 'linux'),
    );
    return { useCase, misaoDriver, tmuxDriver, resumeStateMachine, logger };
  }

  it('resolves the pane from the primary window row\'s window id, not from a display name left in task.tmuxWindow', async () => {
    const row = { isPrimary: true, ownerType: 'task', tmuxTarget: `azito:${WINDOW_ID}`, muxRef: { kind: 'misao', workspace: 'azito', window: WINDOW_ID } };
    const { useCase, misaoDriver, resumeStateMachine } = build({ ...task(30, 'misao-server'), tmuxWindow: 'task-30--ab12' }, [row]);

    await useCase.run();

    expect(misaoDriver.resolvePane).toHaveBeenCalledWith(expect.anything(), { kind: 'misao', workspace: 'azito', window: WINDOW_ID }, 1);
    expect(resumeStateMachine).toHaveBeenCalledWith(1, runOf(30));
  });

  it('reads task.tmuxWindow as a tmux window when the task has no window row, even if it has the misao id form (stored data without a ref is tmux)', async () => {
    const { useCase, misaoDriver, tmuxDriver, resumeStateMachine } = build({ ...task(31, 'misao-server'), tmuxWindow: WINDOW_ID }, [], { tmux: true, misao: false });

    await useCase.run();

    expect(misaoDriver.resolvePane).not.toHaveBeenCalled();
    expect(tmuxDriver.resolvePane).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'tmux', window: WINDOW_ID }), 1);
    expect(resumeStateMachine).toHaveBeenCalledWith(1, runOf(31));
  });

  it('(#313) recovers a task without a window row as a misao task when its window exists only in misao', async () => {
    const { useCase, misaoDriver, tmuxDriver, resumeStateMachine } = build({ ...task(33, 'misao-server'), tmuxWindow: WINDOW_ID }, [], { tmux: false, misao: true });

    await useCase.run();

    expect(tmuxDriver.resolvePane).not.toHaveBeenCalled();
    expect(misaoDriver.resolvePane).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'misao', window: WINDOW_ID }), 1);
    expect(resumeStateMachine).toHaveBeenCalledWith(1, runOf(33));
  });

  it('(#313) skips with a warning a task without a window row whose window exists in both muxes', async () => {
    const { useCase, misaoDriver, tmuxDriver, resumeStateMachine, logger } = build({ ...task(34, 'misao-server'), tmuxWindow: WINDOW_ID }, [], { tmux: true, misao: true });

    await useCase.run();

    expect(resumeStateMachine).not.toHaveBeenCalled();
    expect(misaoDriver.resolvePane).not.toHaveBeenCalled();
    expect(tmuxDriver.resolvePane).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('more than one mux'));
  });

  it('(#313) recovers, on a misao-default server, a task without a window row whose window string is a tmux name as a tmux window, not a misao one', async () => {
    const { useCase, misaoDriver, tmuxDriver, resumeStateMachine } = build({ ...task(32, 'misao-server'), tmuxWindow: 'task-32' }, [], { tmux: true, misao: false });

    await useCase.run();

    expect(misaoDriver.resolvePane).not.toHaveBeenCalled();
    expect(tmuxDriver.resolvePane).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'tmux', window: 'task-32' }), 1);
    expect(resumeStateMachine).toHaveBeenCalledWith(1, runOf(32));
  });
});

describe('RecoverStuckTasksUseCase.runSkippedForDaemon', () => {
  const WINDOW_ID = 'w_01M3XFD8H97JCPKS5Y5BH3JZQH';

  it('after the daemon connects, recovers only the misao task the first run skipped and never resumes an already-resumed task again', async () => {
    vi.mocked(fs.readdirSync).mockReturnValue([]);
    vi.mocked(fs.readFileSync).mockReturnValue('');
    const servers: Record<string, ServerConfig> = {
      'misao-server': { name: 'misao-server', type: 'local', defaultMux: 'misao' as const, muxRuntime: 'system' } as ServerConfig,
      'tmux-server': { name: 'tmux-server', type: 'local', defaultMux: 'tmux' as const, muxRuntime: 'system' } as ServerConfig,
    };
    // Each driver hands out its own handle shape: the routing driver sends a handle to the mux that owns it.
    const driverOf = (kind: string) => ({
      kind,
      resolvePane: vi.fn().mockResolvedValue(kind === 'misao' ? 'p_01M3XFD8H97JCPKS5Y5BH3JZQH' : '%0'),
      probePane: vi.fn().mockResolvedValue({ alive: true, verified: true }),
      sendKeysToHandle: vi.fn().mockResolvedValue(undefined),
      // The window of task 40 is a misao window; every other name is a tmux window.
      windowExists: vi.fn(async (_server: unknown, ref: { window: string }) => (ref.window === WINDOW_ID) === (kind === 'misao')),
    });
    const tmuxDriver = driverOf('tmux');
    const misaoDriver = driverOf('misao');
    let daemonUp = false;
    const registry = new MuxDriverRegistry();
    registry.register('tmux', tmuxDriver as unknown as IMuxClient);
    registry.register('misao', misaoDriver as unknown as IMuxClient, () => (daemonUp ? { available: true } : { available: false, reason: 'daemon_unreachable' }));
    const resumeStateMachine = vi.fn().mockResolvedValue(undefined);
    const tasks = [
      { ...task(40, 'misao-server'), tmuxWindow: WINDOW_ID },
      task(41, 'tmux-server'),
    ];
    const useCase = new RecoverStuckTasksUseCase(
      runKeyed({
        findByStatus: vi.fn((status: string) => (status === 'running' ? tasks : [])),
        findById: vi.fn((id: number) => tasks.find((t) => t.id === id) ?? null),
        updateStatus: vi.fn(), updateCurrentPhase: vi.fn(),
      } as never),
      { findById: vi.fn().mockReturnValue({ id: 1, workerExecutionMode: 'tmux-pipe', unitType: 'devops' }) } as never,
      { findByName: (name: string) => servers[name] ?? null } as never,
      { findById: vi.fn().mockReturnValue({ id: 1, defaultUnitId: null }) } as never,
      { find: vi.fn().mockReturnValue(null), findByProject: vi.fn().mockReturnValue([]) } as never,
      runKeyedLog({ findByTask: vi.fn().mockReturnValue([]), append: vi.fn() } as never),
      registry,
      // resumeStateMachine registers the run only after it awaits, so a second full run would pick the tmux task again
      { events: new EventEmitter(), getRunning: vi.fn().mockReturnValue({}), resumeStateMachine, isPushCompleted: vi.fn().mockResolvedValue(false) } as never,
      { findLatestByRunPhase: vi.fn().mockReturnValue(null), supersedeRunningOfRun: vi.fn(), findLatestEventByType: vi.fn().mockReturnValue(null) } as never,
      { info: vi.fn(), warn: vi.fn() },
      { getOrThrow: vi.fn(() => devopsType), get: vi.fn(() => devopsType) } as never,
      // The misao task's primary window row carries its misao ref (stored data without a ref is tmux).
      { findByTask: vi.fn((id: number) => (id === 40 ? [{ isPrimary: true, ownerType: 'task', tmuxTarget: `azito:${WINDOW_ID}`, muxRef: { kind: 'misao', workspace: 'azito', window: WINDOW_ID } }] : [])) } as never,
      new TaskTempFiles('/tmp', 'linux'),
    );

    await useCase.run();
    expect(resumeStateMachine.mock.calls).toEqual([[1, runOf(41)]]);
    expect(tmuxDriver.sendKeysToHandle).toHaveBeenCalledTimes(1);

    daemonUp = true;
    await useCase.runSkippedForDaemon();

    expect(resumeStateMachine.mock.calls).toEqual([[1, runOf(41)], [1, runOf(40)]]);
    expect(tmuxDriver.sendKeysToHandle).toHaveBeenCalledTimes(1);
    expect(misaoDriver.resolvePane).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'misao', window: WINDOW_ID }), 1);

    await useCase.runSkippedForDaemon();
    expect(resumeStateMachine).toHaveBeenCalledTimes(2);
  });
});

describe('RecoverStuckTasksUseCase keeps a task pending while the daemon keeps dropping', () => {
  const WINDOW_ID = 'w_01M3XFD8H97JCPKS5Y5BH3JZQH';

  it('a daemon loss during resolvePane / probePane defers the task (not "pane dead"), retried on each connection until handled', async () => {
    vi.mocked(fs.readdirSync).mockReturnValue([]);
    vi.mocked(fs.readFileSync).mockReturnValue('');
    const down = () => new MuxDriverUnavailableError('misao', 'daemon_unreachable');
    const misaoDriver = {
      kind: 'misao',
      resolvePane: vi.fn().mockRejectedValueOnce(down()).mockResolvedValue('p_01M3XFD8H97JCPKS5Y5BH3JZQH'),
      probePane: vi.fn().mockRejectedValueOnce(down()).mockResolvedValue({ alive: true, verified: true }),
      sendKeysToHandle: vi.fn().mockResolvedValue(undefined),
    };
    const registry = new MuxDriverRegistry();
    registry.register('misao', misaoDriver as unknown as IMuxClient);
    const resumeStateMachine = vi.fn().mockResolvedValue(undefined);
    const logger = { info: vi.fn(), warn: vi.fn() };
    const useCase = new RecoverStuckTasksUseCase(
      runKeyed({
        findByStatus: vi.fn((status: string) => (status === 'running' ? [{ ...task(50, 'misao-server'), tmuxWindow: WINDOW_ID }] : [])),
        findById: vi.fn((id: number) => (id === 50 ? { ...task(50, 'misao-server'), tmuxWindow: WINDOW_ID } : null)),
        updateStatus: vi.fn(), updateCurrentPhase: vi.fn(),
      } as never),
      { findById: vi.fn().mockReturnValue({ id: 1, workerExecutionMode: 'tmux-pipe', unitType: 'devops' }) } as never,
      { findByName: () => ({ name: 'misao-server', type: 'local', defaultMux: 'misao' as const, muxRuntime: 'system' }) } as never,
      { findById: vi.fn().mockReturnValue({ id: 1, defaultUnitId: null }) } as never,
      { find: vi.fn().mockReturnValue(null), findByProject: vi.fn().mockReturnValue([]) } as never,
      runKeyedLog({ findByTask: vi.fn().mockReturnValue([]), append: vi.fn() } as never),
      registry,
      { events: new EventEmitter(), getRunning: vi.fn().mockReturnValue({}), resumeStateMachine, isPushCompleted: vi.fn().mockResolvedValue(false) } as never,
      { findLatestByRunPhase: vi.fn().mockReturnValue(null), supersedeRunningOfRun: vi.fn(), findLatestEventByType: vi.fn().mockReturnValue(null) } as never,
      logger,
      { getOrThrow: vi.fn(() => devopsType), get: vi.fn(() => devopsType) } as never,
      // The misao task's primary window row carries its misao ref (stored data without a ref is tmux).
      { findByTask: vi.fn((id: number) => (true ? [{ isPrimary: true, ownerType: 'task', tmuxTarget: `azito:${WINDOW_ID}`, muxRef: { kind: 'misao', workspace: 'azito', window: WINDOW_ID } }] : [])) } as never,
      new TaskTempFiles('/tmp', 'linux'),
    );

    await useCase.run();
    expect(useCase.hasPendingForDaemon()).toBe(true); // resolvePane dropped
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('pane dead'));

    await useCase.runSkippedForDaemon();
    expect(useCase.hasPendingForDaemon()).toBe(true); // probePane dropped
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('probe'));
    expect(resumeStateMachine).not.toHaveBeenCalled();

    await useCase.runSkippedForDaemon();
    expect(useCase.hasPendingForDaemon()).toBe(false);
    expect(resumeStateMachine).toHaveBeenCalledWith(1, runOf(50));
  });
});
