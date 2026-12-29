import type { IConversationGate } from '../agents/ConversationGate';
import { NO_CONVERSATIONS } from '../agents/testing/noConversations';
import { KeyedMutex } from '../../shared/keyedMutex';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mapAppError } from '../../app/mapAppError';
import { noDaemonShellWord } from '../agents/codex/noDaemon';
import windowsRoutes, { type WindowsRouteOptions } from './routes';
import type { Window, IWindowRepository } from './Window';
import type { ServerConfig, IServerRepository } from '../servers/Server';
import type { TmuxClient } from '../tmux/TmuxClient';
import type { WindowRespawnService } from './WindowRespawnService';
import type { WindowSleepService } from './WindowSleepService';
import type { ISessionStrategyFactory, ISessionStrategy } from '../agents/SessionStrategy';
import type { IProjectRepository } from '../projects/Project';
import type { ITaskRepository, Task } from '../tasks/Task';
import type { SupervisorRegistry } from '../supervisors/SupervisorRegistry';
import type { SessionCaptureService } from './SessionCaptureService';
import type { WindowActivityStatusService } from './WindowActivityStatusService';

// ─── Helpers ───

function makeSupervisorRegistry(): SupervisorRegistry {
  return {
    snapshot: () => [],
    hasRecentChildExit: () => false,
    clearExitMarker: vi.fn(),
    issueLaunch: vi.fn(() => undefined),
  } as unknown as SupervisorRegistry;
}

function makeWindow(overrides: Partial<Window> = {}): Window {
  const tmuxTarget = overrides.tmuxTarget ?? 'proj:win1';
  const colonIdx = tmuxTarget.indexOf(':');
  return {
    id: 1,
    ownerType: 'project',
    projectId: 1,
    taskId: null,
    serverName: 'local-server',
    tmuxTarget,
    muxRef: { kind: 'tmux' as const, workspace: tmuxTarget.slice(0, colonIdx), window: tmuxTarget.slice(colonIdx + 1) },
    label: 'manual-agent',
    labelSource: 'auto',
    isPrimary: false,
    windowType: 'agent',
    workerType: 'claude',
    workerModel: null,
    agentSessionId: null,
    launchCommand: null,
    workingDirectory: null,
    paneLayout: null,
    sleeping: false,
    messagingEnabled: false,
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeServer(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    name: 'local-server',
    type: 'local',
    host: null,
    agentPort: null,
    agentToken: null,
    agentVersion: null,
    sshHost: null,
    sshHostFingerprint: null,
    isolationIntent: false,
    isolationVerifiedAt: null,
    isolationReport: null, isolationCleanupReport: null, maxChats: 8,
    defaultMux: 'tmux' as const, muxRuntime: 'system', hostProfile: null,
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 10,
    projectId: 1,
    unitId: null,
    serverName: null,
    title: 'test task',
    description: null,
    status: 'implementing',
    currentPhase: 'implementing',
    selfReviewCount: 0,
    priority: 0,
    tmuxWindow: null,
    selfReviewMaxAttempts: null,
    requirePlanApproval: false,
    source: 'local',
    sourceRef: null,
    inputTrust: 'trusted',
    createdByKind: 'operator',
    createdById: null,
    createdByGeneration: null,
    targetBranch: null,
    agentSessionId: null,
    taskSummary: null,
    workingDirectory: null,
    skipPr: false,
    pendingFollowUp: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  } as Task;
}

function claudeStrategy(): ISessionStrategy {
  return {
    supportsSession: true,
    needsPostLaunchScan: false,
    buildNewSessionArgs: (id: string) => ['--session-id', id],
    buildResumeArgs: (id: string) => ['--resume', id],
    buildRespawnLaunch: () => null,
    conversationLogAgentType: null,
    scanSessionId: vi.fn().mockResolvedValue(null),
  };
}

function codexStrategy(): ISessionStrategy {
  return {
    supportsSession: true,
    needsPostLaunchScan: true,
    buildNewSessionArgs: () => [],
    buildResumeArgs: (id: string) => ['--resume', id],
    buildRespawnLaunch: () => null,
    conversationLogAgentType: null,
    scanSessionId: vi.fn().mockResolvedValue(null),
  };
}

// ─── Tests ───

describe('POST /api/windows/:id/launch-agent — MCP blocking', () => {
  let app: FastifyInstance;
  let window: Window;
  let server: ServerConfig;
  let sendKeys: ReturnType<typeof vi.fn>;
  let resolvePane: ReturnType<typeof vi.fn>;
  let taskStore: Map<number, Task>;

  async function buildApp(opts: {
    conversations?: IConversationGate;
    win: Window;
    srv?: ServerConfig;
    strategy?: ISessionStrategy;
    tasks?: Task[];
    hostProfile?: { platform: 'linux' | 'darwin' | 'win32'; arch: 'x64' | 'arm64' };
  }): Promise<FastifyInstance> {
    window = opts.win;
    server = opts.srv ?? makeServer();
    const strategy = opts.strategy ?? claudeStrategy();
    taskStore = new Map((opts.tasks ?? []).map(t => [t.id, t]));

    sendKeys = vi.fn().mockResolvedValue(undefined);
    resolvePane = vi.fn().mockResolvedValue('%0');

    const windowRepo: Partial<IWindowRepository> = {
      findById: (id: number) => (id === window.id ? window : undefined),
      updateAgentSessionIdByWindow: vi.fn(),
    };
    const serverRepo: Partial<IServerRepository> = {
      findByName: (name: string) => (name === server.name ? server : null),
    };
    const mux = {
      sendKeysToHandle: sendKeys as unknown as TmuxClient['sendKeysToHandle'],
      resolvePane: resolvePane as unknown as TmuxClient['resolvePane'],
    };
    const respawnService = {
      isTaskExecutionAllowed: vi.fn(() => false),
    };

    const instance = Fastify();
    // The hub's own error mapping, so a host-OS refusal is answered as it is in the app.
    instance.setErrorHandler((err, _request, reply) => {
      const mapped = mapAppError(err);
      if (!mapped) throw err;
      return reply.status(mapped.status).send(mapped.body);
    });
    await instance.register(windowsRoutes, {
      harnessPrefix: '',
      windowRepo: windowRepo as IWindowRepository,
      projectRepo: {} as IProjectRepository,
      taskRepo: { findById: (id: number) => taskStore.get(id) ?? null } as unknown as ITaskRepository,
      tmux: mux as unknown as TmuxClient,
      transportFactory: { hostProfileFor: () => opts.hostProfile ?? null } as unknown as WindowsRouteOptions['transportFactory'],
      muxDriverRegistry: { resolve: () => mux } as any,
      serverRepo: serverRepo as IServerRepository,
      respawnService: respawnService as unknown as WindowRespawnService,
      sleepService: { canSleep: vi.fn(() => false), sleep: vi.fn() } as unknown as WindowSleepService,
      sessionStrategyFactory: { conversations: opts.conversations ?? NO_CONVERSATIONS, create: () => strategy } as unknown as ISessionStrategyFactory,
      sessionCaptureService: { scheduleInitialScan: vi.fn() } as unknown as SessionCaptureService,
      supervisorRegistry: makeSupervisorRegistry(),
      windowActivityStatusService: { list: async () => [] } as unknown as WindowActivityStatusService,
      uiToken: 'test-token', serverIsolationMutex: new KeyedMutex(), buildSecondaryWindowEnv: () => ({}),
    });
    await instance.ready();
    return instance;
  }

  function sentCommand(): string {
    expect(sendKeys).toHaveBeenCalledTimes(1);
    const [, , keys] = sendKeys.mock.calls[0];
    return keys[0];
  }

  it('types nothing into the window of a conversation whose claude still runs there, and makes no new key', async () => {
    const launch = vi.fn();
    const held = { ids: ['x'], forStep: false, assertNotRunning: async () => { throw new Error('its claude still runs'); }, launch };
    app = await buildApp({ win: makeWindow(), conversations: { assert: () => {}, launching: (_target, run) => run(held), windowStopped: () => {}, exclusiveForWindow: (_id, run) => run() } });
    const res = await app.inject({ method: 'POST', url: `/api/windows/${window.id}/launch-agent`, payload: { command: 'claude' } });
    expect(res.json()).toMatchObject({ message: 'its claude still runs' });
    expect(launch).not.toHaveBeenCalled();
    expect(sendKeys).not.toHaveBeenCalled();
  });

  it.each(['tmux', 'misao'] as const)('adds the Claude setting on %s window launches', async (kind) => {
    const ref = kind === 'misao' ? { kind, workspace: 'proj', window: 'w_01' } : { kind, workspace: 'proj', window: 'win1' };
    app = await buildApp({ win: makeWindow({ muxRef: ref }) });
    const res = await app.inject({ method: 'POST', url: `/api/windows/${window.id}/launch-agent`, payload: { command: 'claude' } });
    expect(res.statusCode).toBe(200);
    expect(sentCommand()).toContain('CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION');
    await app.close();
  });

  it('does not add the Claude setting to a generic window launch', async () => {
    app = await buildApp({ win: makeWindow({ workerType: 'generic' }), strategy: { ...claudeStrategy(), supportsSession: false } });
    const res = await app.inject({ method: 'POST', url: `/api/windows/${window.id}/launch-agent`, payload: { command: 'my-tool' } });
    expect(res.statusCode).toBe(200);
    expect(sentCommand()).not.toContain('CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION');
    await app.close();
  });

  it('does not add the Claude setting to a Codex command in a Claude-labelled window', async () => {
    app = await buildApp({ win: makeWindow({ workerType: 'claude' }), strategy: { ...claudeStrategy(), supportsSession: false } });
    const res = await app.inject({ method: 'POST', url: `/api/windows/${window.id}/launch-agent`, payload: { command: 'codex' } });
    expect(res.statusCode).toBe(200);
    expect(sentCommand()).not.toContain('CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION');
    await app.close();
  });

  it.each(['claude --version', '/usr/local/bin/claude --version', "'/opt/claude code/claude' --version"])(
    'adds the setting to actual Claude command %s in a generic window', async (command) => {
      app = await buildApp({ win: makeWindow({ workerType: 'generic' }), strategy: { ...claudeStrategy(), supportsSession: false } });
      const res = await app.inject({ method: 'POST', url: `/api/windows/${window.id}/launch-agent`, payload: { command } });
      expect(res.statusCode).toBe(200);
      expect(sentCommand()).toContain('CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION');
      await app.close();
    },
  );

  describe('a Windows host (an agent is started as the first pane of a new window, never in an existing one)', () => {
    const win32 = { platform: 'win32' as const, arch: 'x64' as const };

    it('refuses as unsupported_os (501) with the reason, typing nothing and asking nothing of the mux', async () => {
      app = await buildApp({ win: makeWindow({ muxRef: { kind: 'misao', workspace: 'proj', window: 'w_01' } }), hostProfile: win32 });
      const res = await app.inject({ method: 'POST', url: `/api/windows/${window.id}/launch-agent`, payload: { command: 'claude --dangerously-skip-permissions' } });
      expect(res.statusCode).toBe(501);
      expect(res.json()).toMatchObject({ code: 'unsupported_os', error: expect.stringContaining('an agent is started in a new window') });
      expect(sendKeys).not.toHaveBeenCalled();
      expect(resolvePane).not.toHaveBeenCalled();
    });
  });

  it('(a) isPrimary=true, claude, no session-id → both --strict-mcp-config and --session-id present', async () => {
    app = await buildApp({
      win: makeWindow({ isPrimary: true }),
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/windows/${window.id}/launch-agent`,
      payload: { command: 'claude --dangerously-skip-permissions' },
    });
    expect(res.statusCode).toBe(200);
    const cmd = sentCommand();
    expect(cmd).toContain('CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION');
    expect(cmd).toContain('--strict-mcp-config');
    expect(cmd).toContain('--session-id');
    await app.close();
  });

  it('(b) isPrimary=true, codex → codex MCP disable flag present', async () => {
    app = await buildApp({
      win: makeWindow({ isPrimary: true, workerType: 'codex' }),
      strategy: codexStrategy(),
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/windows/${window.id}/launch-agent`,
      payload: { command: 'codex --dangerously-bypass-approvals-and-sandbox' },
    });
    expect(res.statusCode).toBe(200);
    const cmd = sentCommand();
    expect(cmd).not.toContain('CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION');
    expect(cmd).toContain('-c mcp_servers.azt-mcp.enabled=false -c mcp_servers.azt-mcp.command=azt-mcp-disabled');
    await app.close();
  });

  it('asks the pane shell whether the codex that starts takes --no-daemon', async () => {
    app = await buildApp({ win: makeWindow({ workerType: 'codex' }), strategy: codexStrategy() });
    const res = await app.inject({ method: 'POST', url: `/api/windows/${window.id}/launch-agent`, payload: { command: 'codex --x' } });
    expect(res.statusCode).toBe(200);
    // The local window runs under the supervisor, whose login shell is the one that expands it.
    expect(sentCommand()).toContain(`-- 'codex ${noDaemonShellWord('codex')} --x'`);
    await app.close();
  });

  it('(c) isPrimary=false, no task → no MCP block flag', async () => {
    app = await buildApp({
      win: makeWindow({ isPrimary: false, taskId: null }),
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/windows/${window.id}/launch-agent`,
      payload: { command: 'claude --dangerously-skip-permissions' },
    });
    expect(res.statusCode).toBe(200);
    const cmd = sentCommand();
    expect(cmd).not.toContain('--strict-mcp-config');
    await app.close();
  });

  it('(d) isPrimary=false, untrusted task with execution not allowed → MCP block applied', async () => {
    const task = makeTask({ id: 10, inputTrust: 'untrusted' });
    app = await buildApp({
      win: makeWindow({ isPrimary: false, taskId: 10 }),
      tasks: [task],
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/windows/${window.id}/launch-agent`,
      payload: { command: 'claude --dangerously-skip-permissions' },
    });
    expect(res.statusCode).toBe(200);
    const cmd = sentCommand();
    expect(cmd).toContain('--strict-mcp-config');
    await app.close();
  });

  it('(e) agent server (supervised) → MCP flag survives inside supervisor wrapper', async () => {
    app = await buildApp({
      win: makeWindow({ isPrimary: true }),
      srv: makeServer({ type: 'agent', name: 'local-server', agentPort: 3002, agentToken: 'tok' }),
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/windows/${window.id}/launch-agent`,
      payload: { command: 'claude --dangerously-skip-permissions' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ supervised: true });
    const cmd = sentCommand();
    // The supervisor wraps the inner command; the MCP flag must be inside
    expect(cmd).toContain('azito-supervisor');
    expect(cmd).toContain('--strict-mcp-config');
    await app.close();
  });

  it('MCP flag is not overwritten by session-id append (regression)', async () => {
    // This is the core regression: previously `effectiveCommand = command + flags`
    // used the original `command` and dropped the MCP flag added to `effectiveCommand`.
    app = await buildApp({
      win: makeWindow({ isPrimary: true }),
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/windows/${window.id}/launch-agent`,
      payload: { command: 'claude --dangerously-skip-permissions' },
    });
    expect(res.statusCode).toBe(200);
    const cmd = sentCommand();
    // Both flags must be present in the final command
    expect(cmd).toContain('--session-id');
    expect(cmd).toContain('--strict-mcp-config');
    // The MCP flag must appear after the session-id flags (added last)
    const sessionIdx = cmd.indexOf('--session-id');
    const mcpIdx = cmd.indexOf('--strict-mcp-config');
    expect(mcpIdx).toBeGreaterThan(sessionIdx);
    await app.close();
  });

  it('generic workerType with claude command → MCP block applied', async () => {
    app = await buildApp({
      win: makeWindow({ isPrimary: true, workerType: 'generic' }),
      strategy: { ...claudeStrategy(), supportsSession: false, needsPostLaunchScan: false },
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/windows/${window.id}/launch-agent`,
      payload: { command: 'claude --dangerously-skip-permissions' },
    });
    expect(res.statusCode).toBe(200);
    const cmd = sentCommand();
    expect(cmd).toContain('--strict-mcp-config');
    await app.close();
  });

});

describe('POST /api/windows/:id/launch-agent — messaging settings', () => {
  async function appFor(win: Window, strategy: ISessionStrategy = claudeStrategy(), options: { platform?: NodeJS.Platform | null; serverType?: 'local' | 'agent' } = {}) {
    const sendKeys = vi.fn().mockResolvedValue(undefined);
    const windowRepo: Partial<IWindowRepository> = { findById: (id: number) => (id === win.id ? win : undefined), updateAgentSessionIdByWindow: vi.fn() };
    const server = options.serverType === 'agent' ? makeServer({ type: 'agent' }) : makeServer();
    const mux = { sendKeysToHandle: sendKeys, resolvePane: vi.fn().mockResolvedValue('%0') };
    const instance = Fastify();
    instance.setErrorHandler((err, _request, reply) => {
      const mapped = mapAppError(err);
      if (!mapped) throw err;
      return reply.status(mapped.status).send(mapped.body);
    });
    await instance.register(windowsRoutes, {
      harnessPrefix: '',
      windowRepo: windowRepo as IWindowRepository,
      projectRepo: {} as IProjectRepository,
      taskRepo: { findById: () => null } as unknown as ITaskRepository,
      tmux: mux as unknown as TmuxClient,
      transportFactory: { hostProfileFor: () => (options.platform === undefined ? { platform: 'linux', arch: 'x64' } : options.platform === null ? null : { platform: options.platform, arch: 'x64' }) } as unknown as WindowsRouteOptions['transportFactory'],
      muxDriverRegistry: { resolve: () => mux } as any,
      serverRepo: { findByName: (name: string) => (name === server.name ? server : null) } as IServerRepository,
      respawnService: { isTaskExecutionAllowed: vi.fn(() => false) } as unknown as WindowRespawnService,
      sleepService: { canSleep: vi.fn(() => false), sleep: vi.fn() } as unknown as WindowSleepService,
      sessionStrategyFactory: { conversations: NO_CONVERSATIONS, create: () => strategy } as unknown as ISessionStrategyFactory,
      sessionCaptureService: { scheduleInitialScan: vi.fn() } as unknown as SessionCaptureService,
      supervisorRegistry: makeSupervisorRegistry(),
      windowActivityStatusService: { list: async () => [] } as unknown as WindowActivityStatusService,
      uiToken: 'test-token', serverIsolationMutex: new KeyedMutex(), buildSecondaryWindowEnv: () => ({}),
    });
    await instance.ready();
    return { instance, sent: () => sendKeys.mock.calls[0][2][0] as string };
  }

  it('adds --settings to a Claude launch when messaging is enabled for the window', async () => {
    const { instance, sent } = await appFor(makeWindow({ messagingEnabled: true }));
    const res = await instance.inject({ method: 'POST', url: '/api/windows/1/launch-agent', payload: { command: "claude --model 'opus'" } });
    expect(res.statusCode).toBe(200);
    expect(sent()).toContain('--settings');
    expect(sent()).toContain('crossSessionInbound');
    expect(sent()).toContain('accept');
  });

  it('does not change a Claude launch when messaging is off', async () => {
    const { instance, sent } = await appFor(makeWindow({ messagingEnabled: false }));
    const res = await instance.inject({ method: 'POST', url: '/api/windows/1/launch-agent', payload: { command: "claude --model 'opus'" } });
    expect(res.statusCode).toBe(200);
    expect(sent()).not.toContain('--settings');
  });

  it.each(['claude --settings /tmp/s.json', 'claude --settings=/tmp/s.json'])('does not add a second setting when the command already has one (%s)', async (command) => {
    const { instance, sent } = await appFor(makeWindow({ messagingEnabled: true }));
    const res = await instance.inject({ method: 'POST', url: '/api/windows/1/launch-agent', payload: { command } });
    expect(res.statusCode).toBe(200);
    expect(sent().match(/--settings/g)).toHaveLength(1);
    expect(sent()).not.toContain('crossSessionInbound');
  });

  it('does not add the setting to a non-Claude command', async () => {
    const { instance, sent } = await appFor(makeWindow({ messagingEnabled: true }), { ...claudeStrategy(), supportsSession: false });
    const res = await instance.inject({ method: 'POST', url: '/api/windows/1/launch-agent', payload: { command: 'my-tool --x' } });
    expect(res.statusCode).toBe(200);
    expect(sent()).not.toContain('--settings');
  });

  it.each([
    ['macOS', { platform: 'darwin' as NodeJS.Platform }],
    ['an agent server', { serverType: 'agent' as const }],
  ])('does not add the setting on %s', async (_label, options) => {
    const { instance, sent } = await appFor(makeWindow({ messagingEnabled: true }), claudeStrategy(), options);
    const res = await instance.inject({ method: 'POST', url: '/api/windows/1/launch-agent', payload: { command: "claude --model 'opus'" } });
    expect(res.statusCode).toBe(200);
    expect(sent()).not.toContain('--settings');
    expect(sent()).not.toContain('crossSessionInbound');
  });

  it('does not add the setting to a task window', async () => {
    const { instance, sent } = await appFor(makeWindow({ messagingEnabled: true, ownerType: 'task' }));
    const res = await instance.inject({ method: 'POST', url: '/api/windows/1/launch-agent', payload: { command: "claude --model 'opus'" } });
    expect(res.statusCode).toBe(200);
    expect(sent()).not.toContain('--settings');
  });

  it('is still refused on a Windows host, and sends nothing', async () => {
    const { instance, sent } = await appFor(makeWindow({ messagingEnabled: true }), claudeStrategy(), { platform: 'win32' });
    const res = await instance.inject({ method: 'POST', url: '/api/windows/1/launch-agent', payload: { command: "claude --model 'opus'" } });
    expect(res.statusCode).toBe(501);
    expect(res.json()).toMatchObject({ code: 'unsupported_os' });
    expect(sent).not.toContain('--settings');
  });

  it('sees a quoted --settings and does not add another', async () => {
    const { instance, sent } = await appFor(makeWindow({ messagingEnabled: true }));
    const res = await instance.inject({ method: 'POST', url: '/api/windows/1/launch-agent', payload: { command: "claude '--settings' /tmp/x.json" } });
    expect(res.statusCode).toBe(200);
    expect(sent().match(/--settings/g)).toHaveLength(1);
    expect(sent()).not.toContain('crossSessionInbound');
  });

  it('does not add the setting when the command line cannot be split', async () => {
    const { instance, sent } = await appFor(makeWindow({ messagingEnabled: true }));
    const res = await instance.inject({ method: 'POST', url: '/api/windows/1/launch-agent', payload: { command: 'claude "--settings" /tmp/x.json' } });
    expect(res.statusCode).toBe(200);
    expect(sent().match(/--settings/g)).toHaveLength(1);
    expect(sent()).not.toContain('crossSessionInbound');
  });
});