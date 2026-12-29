import { describe, expect, it, vi } from 'vitest';
import { InputCandidateTargetResolver } from './InputCandidateTargetResolver';
import { SessionError, type Session } from '../sessions/Session';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { GitNotFoundError } from '../../shared/exec/commandSpec';
import type { ServerConfig } from '../servers/Server';
import type { Window } from '../windows/Window';

const server = { name: 'local', type: 'local' } as ServerConfig;

const session = (overrides: Partial<Session> = {}): Session => ({
  id: 1,
  projectId: 7,
  serverName: 'local',
  harness: 'claude',
  cwd: '/work/project',
  configDir: '/home/u/.claude-work',
  ...overrides,
} as Session);

const window = (overrides: Partial<Window> = {}): Window => ({
  id: 3,
  projectId: 7,
  taskId: null,
  serverName: 'local',
  workerType: 'claude',
  agentSessionId: 'sess-1',
  claudeConfigDir: '/home/u/.claude',
  claudeConfigDirExplicit: true,
  workingDirectory: '/work/feature',
  ...overrides,
} as Window);

function resolver(options: {
  session?: Session | null;
  trusted?: boolean;
  resolve?: ReturnType<typeof vi.fn>;
  win?: Window | undefined;
  detected?: string;
  taskProjectId?: number | null;
  projectFolder?: string | null;
} = {}) {
  const locations = {
    resolve: options.resolve ?? vi.fn(async () => ({
      server,
      root: '/work/project',
      cwd: '/work/project',
    })),
  };
  const sessions = {
    find: vi.fn(() => options.session === undefined ? null : options.session),
    isTrusted: vi.fn(() => options.trusted ?? true),
  };
  const projectServerRepo = {
    find: vi.fn(() => options.projectFolder === undefined || options.projectFolder === null
      ? undefined
      : { workingDirectory: options.projectFolder }),
  };
  const taskRepo = {
    findById: vi.fn(() => options.taskProjectId === undefined || options.taskProjectId === null
      ? undefined
      : { projectId: options.taskProjectId }),
  };
  const instance = new InputCandidateTargetResolver({
    windowRepo: { findById: vi.fn(() => options.win) },
    taskRepo: taskRepo as never,
    projectServerRepo: projectServerRepo as never,
    sessions: sessions as never,
    locations: locations as never,
    detectWindowHarness: async () => options.detected ?? null,
  });
  return { instance, locations, sessions, projectServerRepo, taskRepo };
}

describe('InputCandidateTargetResolver.resolveSession', () => {
  it('resolves a trusted conversation into the server, folder, config folder and chat surface', async () => {
    const { instance, locations, sessions } = resolver({ session: session() });
    const result = await instance.resolveSession(1);
    expect(result).toEqual({
      available: true,
      harness: 'claude',
      target: { server, cwd: '/work/project', configDir: '/home/u/.claude-work', surface: 'chat' },
    });
    expect(locations.resolve).toHaveBeenCalledWith(7, 'local', '/work/project');
    expect(sessions.isTrusted).toHaveBeenCalledWith(7, 'local', '/work/project');
  });

  it('returns unavailable trust_required when the project folder is not trusted', async () => {
    const { instance } = resolver({ session: session(), trusted: false });
    expect(await instance.resolveSession(1)).toEqual({ available: false, harness: 'claude', reason: 'trust_required' });
  });

  it('keeps the SessionError code as the reason and logs only that', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const resolve = vi.fn(async () => { throw new SessionError(409, 'outside_project', 'secret /home/u'); });
      const { instance } = resolver({ session: session(), resolve });
      expect(await instance.resolveSession(1)).toEqual({ available: false, harness: 'claude', reason: 'outside_project' });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('outside_project');
      expect(String(warn.mock.calls[0][0])).not.toContain('secret');
    } finally {
      warn.mockRestore();
    }
  });

  it('returns unreachable for an unreachable agent and folder_check_failed for an unexpected error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (const [error, reason] of [[new AgentUnreachableError('remote', 'refused'), 'unreachable'], [new Error('boom'), 'folder_check_failed']] as const) {
        const resolve = vi.fn(async () => { throw error; });
        const { instance } = resolver({ session: session(), resolve });
        expect(await instance.resolveSession(1)).toEqual({ available: false, harness: 'claude', reason });
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('returns git_not_found when the folder check failed for lack of Git', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const resolve = vi.fn(async () => { throw new GitNotFoundError('git is missing on 10.0.0.1'); });
      const { instance } = resolver({ session: session(), resolve });
      expect(await instance.resolveSession(1)).toEqual({ available: false, harness: 'claude', reason: 'git_not_found' });
      expect(String(warn.mock.calls[0][0])).toContain('git_not_found');
      expect(String(warn.mock.calls[0][0])).not.toContain('10.0.0.1');
    } finally {
      warn.mockRestore();
    }
  });

  it('throws 404 session_not_found for a missing conversation', async () => {
    const { instance } = resolver({ session: null });
    const err = await instance.resolveSession(9).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionError);
    expect(err).toMatchObject({ status: 404, code: 'session_not_found' });
  });
});

describe('InputCandidateTargetResolver.resolveWindow', () => {
  it('uses the recorded worker type, recorded folder, config folder and the window surface', async () => {
    const { instance, locations, sessions, projectServerRepo } = resolver({ win: window() });
    const result = await instance.resolveWindow(3);
    expect(result).toEqual({
      available: true,
      harness: 'claude',
      target: { server, cwd: '/work/project', configDir: '/home/u/.claude', surface: 'window' },
    });
    expect(locations.resolve).toHaveBeenCalledWith(7, 'local', '/work/feature');
    expect(projectServerRepo.find).not.toHaveBeenCalled();
    expect(sessions.isTrusted).toHaveBeenCalledWith(7, 'local', '/work/project');
  });

  it('passes the recorded config folder only when the user named it explicitly', async () => {
    const explicitTrue = await resolver({ win: window({ claudeConfigDirExplicit: true }) }).instance.resolveWindow(3);
    expect(explicitTrue).toMatchObject({ available: true, target: { configDir: '/home/u/.claude' } });
    for (const explicit of [false, undefined, null]) {
      const result = await resolver({ win: window({ claudeConfigDirExplicit: explicit }) }).instance.resolveWindow(3);
      expect(result).toMatchObject({ available: true, target: { configDir: null } });
    }
  });

  it('reads the explicit flag of the pane that recorded the session', async () => {
    const win = window({
      claudeConfigDirExplicit: false,
      paneLayout: {
        layout: 'x',
        panes: [{ index: 0, command: null, workingDirectory: null, title: null, agentSessionId: 'sess-1', claudeConfigDir: '/pane/cfg', claudeConfigDirExplicit: true }],
      },
    });
    const result = await resolver({ win }).instance.resolveWindow(3);
    expect(result).toMatchObject({ available: true, target: { configDir: '/pane/cfg' } });
  });

  it('falls back to the project server folder when the window has no recorded folder', async () => {
    const { instance, locations } = resolver({ win: window({ workingDirectory: null }), projectFolder: '/work/project' });
    await instance.resolveWindow(3);
    expect(locations.resolve).toHaveBeenCalledWith(7, 'local', '/work/project');
  });

  it('passes null when neither the window nor the project server records a folder', async () => {
    const { instance, locations } = resolver({ win: window({ workingDirectory: null }), projectFolder: null });
    await instance.resolveWindow(3);
    expect(locations.resolve).toHaveBeenCalledWith(7, 'local', null);
  });

  it('takes the project from the task when the window has none', async () => {
    const { instance, locations } = resolver({ win: window({ projectId: null, taskId: 42 }), taskProjectId: 8 });
    await instance.resolveWindow(3);
    expect(locations.resolve).toHaveBeenCalledWith(8, 'local', '/work/feature');
  });

  it('returns trust_required when no project is recorded', async () => {
    const { instance, locations } = resolver({ win: window({ projectId: null, taskId: null }) });
    expect(await instance.resolveWindow(3)).toEqual({ available: false, harness: 'claude', reason: 'trust_required' });
    expect(locations.resolve).not.toHaveBeenCalled();
  });

  it('asks the agent seen in a window with no recorded worker type', async () => {
    const { instance } = resolver({ win: window({ workerType: null }), detected: 'claude' });
    expect(await instance.resolveWindow(3)).toMatchObject({ available: true, harness: 'claude' });
  });

  it('returns unsupported_harness for a window with no worker type and no agent seen', async () => {
    const { instance, locations } = resolver({ win: window({ workerType: null }) });
    expect(await instance.resolveWindow(3)).toEqual({ available: false, harness: null, reason: 'unsupported_harness' });
    expect(locations.resolve).not.toHaveBeenCalled();
  });

  it('resolves a codex window as codex, without config folder when the session is not known', async () => {
    const { instance } = resolver({ win: window({ workerType: 'codex', agentSessionId: null, claudeConfigDir: null }) });
    expect(await instance.resolveWindow(3)).toEqual({
      available: true,
      harness: 'codex',
      target: { server, cwd: '/work/project', configDir: null, surface: 'window' },
    });
  });

  it('returns unavailable trust_required when the folder is not trusted', async () => {
    const { instance } = resolver({ win: window(), trusted: false });
    expect(await instance.resolveWindow(3)).toEqual({ available: false, harness: 'claude', reason: 'trust_required' });
  });

  it('throws 404 window_not_found for a missing window', async () => {
    const { instance } = resolver({ win: undefined });
    const err = await instance.resolveWindow(9).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionError);
    expect(err).toMatchObject({ status: 404, code: 'window_not_found' });
  });
});
