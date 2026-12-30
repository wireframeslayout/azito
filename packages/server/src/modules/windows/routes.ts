import { visibleWindow } from './visibleTo';
import { commandLineLaunch, renderLaunchLine } from '../agents/WorkerLaunch';
import { parseStrictBody } from '../tmux/routes/createBodies';
import { registerRoute } from '../../shared/http/registerRoute';
import { nameBody, keysBody, paneBody } from '../tmux/routes/actionBodies';
import { projectWindowBody, projectSessionBody, taskWindowBody, updateWindowBody, launchAgentBody, forceBody } from './windowBodies';
import type { FastifyPluginCallback } from 'fastify';
import { resourceCheckBody, type ResourceGuard, type ResourceUnavailable } from '../servers/resources/ResourceGuard';
import { workerStartsAsProgram } from '../../shared/os/hostFeature';
import { HostProfileError } from '../../shared/os/hostProfile';
import { isAgentSessionId } from '../agents/agentSessionId';
import { shellDialectFor } from '../../shared/os/shellDialect';
import { randomUUID } from 'node:crypto';
import type { IWindowRepository, Window } from './Window';
import type { IProjectRepository } from '../projects/Project';
import type { ITaskRepository } from '../tasks/Task';
import type { ServerConfig } from '../servers/Server';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import type { KeyedMutex } from '../../shared/keyedMutex';
import type { IMuxClient } from '../tmux/IMuxClient';
import type { TmuxClient } from '../tmux/TmuxClient';
import type { IServerRepository } from '../servers/Server';
import type { WindowRespawnService } from './WindowRespawnService';
import type { RespawnResult } from './WindowRespawnService';
import type { WindowSleepService } from './WindowSleepService';
import type { ISessionStrategyFactory } from '../agents/SessionStrategy';
import type { NotificationBus } from '../notifications/NotificationBus';
import type { SupervisorRegistry } from '../supervisors/SupervisorRegistry';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { shouldSupervise, wrapWithSupervisor } from '../supervisors/SupervisorLaunch';
import { replyToExecutionGateError } from '../tasks/execution/ExecutionGate';
import { ThreadError } from '../threads/Thread';
import { assertLegacyContinuation } from '../runs/runEngine';
import { shouldBlockMcp, ensureMcpBlockByCommand } from '../agents/shouldBlockMcp';
import { CLAUDE_LAUNCH_ENV, isClaudeCommand } from '../agents/claude/suggestionEnv';
import { withClaudeMessagingSettings } from '../agents/claude/launchCommand';
import { wakePathOf } from '../../shared/terminalMessaging';
import { DuplicateAgentSessionError } from './DuplicateAgentSessionError';
import { isSameWindowTarget, isValidModelId } from '@azito/shared';
import { muxRefFromTmuxTarget, parseMuxRef, type MuxRef, type PaneOrdinal, type MuxDriverKind } from '@azito/shared';
import { MuxDriverUnavailableError, type MuxDriverUnavailableReason } from '../tmux/MuxCapabilityError';
import { muxWindowTarget } from '../tmux/muxWindowTarget';
import { labelAddedWindowOrRemove } from '../tmux/labelRegisteredWindow';
import { kindOfStoredWindow, windowKindOf, persistRenamedWindowLabel, refuseWindowRename, renamedWindowUpdate } from '../tmux/windowIdentity';
import { AmbiguousWindowKindError, rawTargetProbeOf, resolveRawTarget } from '../tmux/storedWindowKind';
import { resolveWindowById, isRefKindCompatible, resolvePaneHandle, closePaneInWindow, resolvePaneAddEnv, killWindowCore, execResultError, type KillWindowDeps } from './windowPaneOps';
import type { SessionCaptureService } from './SessionCaptureService';
import type { WindowActivityStatusService } from './WindowActivityStatusService';

export interface WindowsRouteOptions {
  windowRepo: IWindowRepository;
  projectRepo: IProjectRepository;
  taskRepo: ITaskRepository;
  tmux: TmuxClient;
  muxDriverRegistry: MuxDriverRegistry;
  serverRepo: IServerRepository;
  /** Tells the OS of a server, hence the shell its panes run (the lines typed into them). */
  transportFactory: Pick<TransportFactory, 'hostProfileFor'>;
  respawnService: WindowRespawnService;
  sleepService: WindowSleepService;
  sessionStrategyFactory: ISessionStrategyFactory;
  sessionCaptureService: SessionCaptureService;
  supervisorRegistry: SupervisorRegistry;
  windowActivityStatusService: WindowActivityStatusService;
  notificationBus?: NotificationBus;
  resourceGuard?: ResourceGuard;
  harnessPrefix: string;
  /** What a window without an agent is recorded with, of the folder it was made in (`plainWindowFolder`). */
  plainWindowFolder?: (projectId: number, server: ServerConfig, directory: string) => Promise<string | null>;
  /** Drops the cached GET /sessions list of a server, so a client re-reading it after a respawn sees the new window. */
  invalidateSessionCache?: (serverName: string) => void;
  destroyPrimaryTaskWindow?: KillWindowDeps['destroyPrimaryTaskWindow'];
  /** Operator UI token a manual pane gets on a non-isolated server. */
  uiToken: string;
  /** Masked-only env of a secondary task-owned window; see SessionsRouteOptions. */
  buildSecondaryWindowEnv: (taskId: number, server: ServerConfig) => Record<string, string>;
  /** The shared per-server mutex (the same instance the sessions and servers routes receive). */
  serverIsolationMutex: KeyedMutex;
}

const windowsRoutes: FastifyPluginCallback<WindowsRouteOptions> = (fastify, opts, done) => {
  const { windowRepo, projectRepo, taskRepo, tmux, serverRepo, respawnService, sessionStrategyFactory, sessionCaptureService, supervisorRegistry, windowActivityStatusService } = opts;
  const driverFor = (srv: ServerConfig): IMuxClient => opts.muxDriverRegistry.resolve(srv);
  /** The registered window's mux (its ref's kind) must be able to serve the server right now. */
  const muxUnavailableBody = (srv: ServerConfig, kind: MuxDriverKind): { error: string; kind: MuxDriverKind; reason: MuxDriverUnavailableReason } | null => {
    const availability = opts.muxDriverRegistry.availabilityFor(kind, srv);
    return availability.available ? null : { error: 'mux_driver_unavailable', kind, reason: availability.reason };
  };

  // Issue #471: resolve a task's execution-allowed status for the MCP
  // blocking decision. Delegates to respawnService.isTaskExecutionAllowed()
  // which has the full ExecutionGate dependencies.
  const resolveLinkedTaskForMcp = (taskId: number, serverName: string): { executionAllowed: boolean } | 'unknown' => {
    try {
      const task = taskRepo.findById(taskId);
      if (!task) return 'unknown';
      if (task.inputTrust !== 'untrusted') return { executionAllowed: true };
      return { executionAllowed: respawnService.isTaskExecutionAllowed(task, serverName) };
    } catch {
      return 'unknown';
    }
  };

  // A row whose panes could not be labelled is removed so a retry registers (and labels) it again.
  const labelOrRemoveWindow = (srv: ServerConfig, ref: MuxRef, windowId: number, taskId?: number): Promise<void> =>
    labelAddedWindowOrRemove(driverFor(srv), srv, ref, { windowId, ...(taskId !== undefined ? { taskId } : {}) }, windowRepo);

  // One physical window = one row. The ref is the window's identity (a unique index covers it), the tmux_target is
  // only a display/legacy key that differs between `ws:w_<id>` (ref-only registration) and `ws:<name>`; so a given
  // ref decides first and the target is consulted only when no ref was sent or no row carries it.
  /**
   * The mux of a registration that carries no ref: a registered window's row decides; otherwise the mux of the server
   * that has the window (tmux when none does: the window may not exist yet). A window in both muxes is an error.
   */
  const probe = rawTargetProbeOf(opts.muxDriverRegistry);
  const rawRegistrationKind = async (srv: ServerConfig, target: string): Promise<{ kind: MuxDriverKind } | { error: string } | { unavailable: { error: string; kind: MuxDriverKind; reason: MuxDriverUnavailableReason } }> => {
    const stored = windowRepo.findByServerAndTarget(srv.name, target);
    if (stored) return { kind: kindOfStoredWindow(stored) };
    try {
      const found = await resolveRawTarget(probe, srv, target);
      if (found) return { kind: found.kind };
    } catch (err) {
      if (err instanceof AmbiguousWindowKindError) return { error: 'The target names a window in more than one mux; ref required' };
      // A mux that cannot be asked may hold the window: it is not registered as tmux on a guess.
      if (err instanceof MuxDriverUnavailableError) return { unavailable: { error: 'mux_driver_unavailable', kind: err.kind, reason: err.reason } };
      throw err;
    }
    const kinds = probe.supportedKinds(srv);
    return { kind: kinds.includes('tmux') ? 'tmux' : kinds[0] };
  };

  function findExistingWindow(serverName: string, tmuxTarget: string, givenRef: MuxRef | undefined): Window | undefined {
    return (givenRef ? windowRepo.findByServerAndRef(serverName, givenRef) : undefined)
      ?? windowRepo.findByServerAndTarget(serverName, tmuxTarget);
  }

  function notifyWindowsChanged(serverName: string): void {
    opts.invalidateSessionCache?.(serverName);
    opts.notificationBus?.emit({ type: 'sessions:updated', payload: { serverName } });
  }


  // ── GET /api/projects/:id/windows ──
  registerRoute(fastify, 'GET /api/projects/:id/windows',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      if (!projectRepo.findById(id))
        return reply.status(404).send({ error: 'Project not found' });
      return windowRepo.findByProject(id).map((w) => visibleWindow(request.principal, windowRepo, w.id, w));
    },
  );

  // ── POST /api/projects/:id/windows ──
  registerRoute(fastify, 'POST /api/projects/:id/windows',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      if (!projectRepo.findById(id))
        return reply.status(404).send({ error: 'Project not found' });
      const parsedBody = parseStrictBody(projectWindowBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const body = parsedBody.data;
      const serverName = body.server_name;
      let tmuxTarget = body.tmux_target;
      const refJson = body.ref;
      const srv = serverName ? serverRepo.findByName(serverName) : null;
      let givenRef: MuxRef | undefined;
      if (refJson) {
        try {
          givenRef = parseMuxRef(refJson);
          if (!isRefKindCompatible(givenRef, srv)) throw new Error('ref kind does not match server');
          // A misao window is stored as `<workspace>:<window id>`: a display name or an ordinal sent as the target
          // would name another window once windows are renamed or closed (and could collide with a tmux window).
          if (!tmuxTarget || givenRef.kind === 'misao') tmuxTarget = muxWindowTarget(givenRef);
        } catch {
          return reply.status(400).send({ error: 'Invalid ref' });
        }
      }
      if (!serverName || !tmuxTarget)
        return reply.status(400).send({ error: 'server_name and (tmux_target or ref) required' });
      // A name-only target cannot identify a window on a non-tmux mux; storing it would write a tmux-kind mux_ref.
      // Its mux is the registered row's, else the one that has the window (a local server hosts both; see resolveRawTarget).
      let rawKind: MuxDriverKind | undefined;
      if (!givenRef && srv) {
        const raw = await rawRegistrationKind(srv, tmuxTarget);
        if ('unavailable' in raw) return reply.status(400).send(raw.unavailable);
        if ('error' in raw) return reply.status(400).send({ error: raw.error });
        rawKind = raw.kind;
        if (rawKind !== 'tmux') return reply.status(400).send({ error: 'ref required for this server' });
      }
      const unavailable = srv && (givenRef?.kind ?? rawKind) ? muxUnavailableBody(srv, (givenRef?.kind ?? rawKind)!) : null;
      if (unavailable) return reply.status(400).send(unavailable);

      const existing = findExistingWindow(serverName, tmuxTarget, givenRef);
      if (existing) {
        if (existing.projectId !== id) {
          windowRepo.update(existing.id, { projectId: id });
          notifyWindowsChanged(serverName);
        }
        return { ok: true as const, id: existing.id };
      }

      const workerType = body.worker_type || null;
      const workerModel = body.worker_model || null;
      if (workerModel && !isValidModelId(workerModel)) {
        return reply.code(400).send({ error: 'Invalid worker_model format' });
      }
      let workingDirectory = body.working_directory || null;
      // Without an agent, a folder is kept only where the window can be made again with it: a Windows host refuses that
      // for a plain shell, and so does a folder outside the project's.
      if (workingDirectory && srv && !workerType && body.window_type !== 'agent') {
        if (!opts.plainWindowFolder) throw new Error('plainWindowFolder is not wired');
        workingDirectory = workerStartsAsProgram(opts.transportFactory.hostProfileFor(srv))
          ? null
          : await opts.plainWindowFolder(id, srv, workingDirectory);
      }
      // The session id a Windows host's agent was started with (it is the window's first pane, so no launch-agent call records it).
      const agentSessionId = body.agent_session_id || null;
      if (agentSessionId !== null && !isAgentSessionId(agentSessionId)) {
        return reply.code(400).send({ error: 'Invalid agent_session_id format' });
      }
      const winId = windowRepo.add({
        ownerType: 'project',
        projectId: id,
        taskId: null,
        serverName,
        tmuxTarget,
        ...(givenRef ? { muxRef: givenRef } : {}),
        label: body.label || null,
        isPrimary: false,
        windowType: body.window_type === 'agent' ? 'agent' : 'terminal',
        workerType,
        workerModel,
        agentSessionId,
        launchCommand: body.launch_command || null,
        workingDirectory,
        paneLayout: null,
        sleeping: false,
      });
      if (givenRef && srv) await labelOrRemoveWindow(srv, givenRef, winId);
      sessionCaptureService.scheduleInitialScan(winId, workerType, serverName, workingDirectory);
      notifyWindowsChanged(serverName);
      return { ok: true as const, id: winId };
    },
  );

  // ── POST /api/projects/:id/windows/session ──
  registerRoute(fastify, 'POST /api/projects/:id/windows/session',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      if (!projectRepo.findById(id))
        return reply.status(404).send({ error: 'Project not found' });
      const parsedBody = parseStrictBody(projectSessionBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const body = parsedBody.data;
      const serverName = body.server_name;
      const session = body.session;
      if (!serverName || !session)
        return reply.status(400).send({ error: 'server_name and session required' });
      const srv = serverRepo.findByName(serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      // A tmux and a misao session can share a name: `kind` picks one (omitted = the server's default mux).
      const kindParam = body.kind;
      if (kindParam !== undefined && kindParam !== 'tmux' && kindParam !== 'misao')
        return reply.status(400).send({ error: 'Invalid kind' });
      const kind: MuxDriverKind = kindParam ?? srv.defaultMux;

      const sessions = await driverFor(srv).listWorkspaces(srv);
      const targetSession = sessions.find((s) => s.name === session && (s.kind ?? srv.defaultMux) === kind);
      if (!targetSession)
        return reply.status(404).send({ error: `Session '${session}' not found on server '${serverName}'` });

      const addedIds: number[] = [];
      for (const win of targetSession.windows) {
        // tmux: the window name; misao: the window id (a display name is not an identity, M-023).
        const winTarget = win.ref?.kind === 'misao' ? muxWindowTarget(win.ref) : `${session}:${win.name}`;
        const existing = findExistingWindow(serverName, winTarget, win.ref);
        if (existing) {
          if (existing.projectId !== id) windowRepo.update(existing.id, { projectId: id });
          addedIds.push(existing.id);
          continue;
        }
        const winId = windowRepo.add({
          ownerType: 'project',
          projectId: id,
          taskId: null,
          serverName,
          tmuxTarget: winTarget,
          ...(win.ref ? { muxRef: win.ref } : {}),
          label: win.name || null,
          isPrimary: false,
          windowType: 'terminal',
          workerType: null,
          workerModel: null,
          agentSessionId: null,
          launchCommand: null,
          workingDirectory: null,
          paneLayout: null,
          sleeping: false,
        });
        if (win.ref) await labelOrRemoveWindow(srv, win.ref, winId);
        addedIds.push(winId);
      }
      notifyWindowsChanged(serverName);
      return { ok: true as const, count: addedIds.length, ids: addedIds };
    },
  );

  // ── GET /api/tasks/:id/windows ──
  registerRoute(fastify, 'GET /api/tasks/:id/windows',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      if (!taskRepo.findById(id))
        return reply.status(404).send({ error: 'Task not found' });
      return windowRepo.findByTask(id).map((w) => visibleWindow(request.principal, windowRepo, w.id, w));
    },
  );

  // ── POST /api/tasks/:id/windows ──
  registerRoute(fastify, 'POST /api/tasks/:id/windows',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      if (!taskRepo.findById(id))
        return reply.status(404).send({ error: 'Task not found' });
      const parsedBody = parseStrictBody(taskWindowBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const body = parsedBody.data;
      const serverName = body.server_name;
      let tmuxTarget = body.tmux_target;
      const refJson = body.ref;
      const srv = serverName ? serverRepo.findByName(serverName) : null;
      let givenRef: MuxRef | undefined;
      if (refJson) {
        try {
          givenRef = parseMuxRef(refJson);
          if (!isRefKindCompatible(givenRef, srv)) throw new Error('ref kind does not match server');
          // A misao window is stored as `<workspace>:<window id>`: a display name or an ordinal sent as the target
          // would name another window once windows are renamed or closed (and could collide with a tmux window).
          if (!tmuxTarget || givenRef.kind === 'misao') tmuxTarget = muxWindowTarget(givenRef);
        } catch {
          return reply.status(400).send({ error: 'Invalid ref' });
        }
      }
      if (!serverName || !tmuxTarget)
        return reply.status(400).send({ error: 'server_name and (tmux_target or ref) required' });
      // A name-only target cannot identify a window on a non-tmux mux; storing it would write a tmux-kind mux_ref.
      // Its mux is the registered row's, else the one that has the window (a local server hosts both; see resolveRawTarget).
      let rawKind: MuxDriverKind | undefined;
      if (!givenRef && srv) {
        const raw = await rawRegistrationKind(srv, tmuxTarget);
        if ('unavailable' in raw) return reply.status(400).send(raw.unavailable);
        if ('error' in raw) return reply.status(400).send({ error: raw.error });
        rawKind = raw.kind;
        if (rawKind !== 'tmux') return reply.status(400).send({ error: 'ref required for this server' });
      }
      const unavailable = srv && (givenRef?.kind ?? rawKind) ? muxUnavailableBody(srv, (givenRef?.kind ?? rawKind)!) : null;
      if (unavailable) return reply.status(400).send(unavailable);

      const existing = findExistingWindow(serverName, tmuxTarget, givenRef);
      if (existing) {
        // One physical window = one row (migration 068). The Add Window flow registers the
        // window as a project window first and then attaches it here; returning the row
        // untouched left it project-owned, so the task never got the window (win--qvp6 /
        // task 368, three times). Convert ownership instead.
        if (existing.ownerType === 'task' && existing.taskId != null && existing.taskId !== id) {
          return reply.status(409).send({ error: `Window already belongs to task ${existing.taskId}`, windowId: existing.id, taskId: existing.taskId });
        }
        if (existing.ownerType !== 'task' || existing.taskId !== id) {
          windowRepo.adoptForTask(existing.id, id);
          // A label the user set (rename) outlives the adoption; only an automatic one is replaced.
          const label = existing.labelSource === 'user' ? undefined : body.label || undefined;
          const windowType = body.window_type === 'agent' ? 'agent' as const : undefined;
          if (label || windowType) windowRepo.update(existing.id, { ...(label ? { label } : {}), ...(windowType ? { windowType } : {}) });
          return { ok: true as const, id: existing.id, adopted: true as const, tmuxTarget: existing.tmuxTarget };
        }
        return { ok: true as const, id: existing.id, tmuxTarget: existing.tmuxTarget };
      }

      if (body.worker_model && !isValidModelId(body.worker_model)) {
        return reply.code(400).send({ error: 'Invalid worker_model format' });
      }
      const workerType = body.worker_type || null;
      const workingDirectory = body.working_directory || null;
      const winId = windowRepo.add({
        ownerType: 'task',
        projectId: null,
        taskId: id,
        serverName,
        tmuxTarget,
        ...(givenRef ? { muxRef: givenRef } : {}),
        label: body.label || null,
        isPrimary: false,
        windowType: body.window_type === 'agent' ? 'agent' : 'terminal',
        workerType,
        workerModel: body.worker_model || null,
        agentSessionId: null,
        launchCommand: null,
        workingDirectory,
        paneLayout: null,
        sleeping: false,
      });
      if (givenRef && srv) await labelOrRemoveWindow(srv, givenRef, winId, id);
      sessionCaptureService.scheduleInitialScan(winId, workerType, serverName, workingDirectory);
      notifyWindowsChanged(serverName);
      return { ok: true as const, id: winId, tmuxTarget };
    },
  );

  // ── PUT /api/windows/:id ──
  registerRoute(fastify, 'PUT /api/windows/:id',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const win = windowRepo.findById(id);
      if (!win) return reply.status(404).send({ error: 'Window not found' });

      const parsedBody = parseStrictBody(updateWindowBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const body = parsedBody.data;
      const data: Record<string, unknown> = {};
      if ('label' in body) {
        // The label edit is the user's own; clearing it hands the title back to the automatic sources.
        const label = body.label?.trim() || null;
        data['label'] = label;
        data['labelSource'] = label ? 'user' : 'auto';
      }
      if ('agent_session_id' in body) data['agentSessionId'] = body.agent_session_id;
      if ('launch_command' in body) data['launchCommand'] = body.launch_command;
      if ('worker_model' in body) {
        if (body.worker_model && !isValidModelId(body.worker_model)) {
          return reply.code(400).send({ error: 'Invalid worker_model format' });
        }
        data['workerModel'] = body.worker_model;
      }
      if ('working_directory' in body) data['workingDirectory'] = body.working_directory;

      if ('window_type' in body || 'worker_type' in body) {
        const windowType = 'window_type' in body ? body.window_type : win.windowType;
        if (windowType !== 'terminal' && windowType !== 'agent')
          return reply.status(400).send({ error: `invalid window_type: ${windowType}` });
        const workerType = 'worker_type' in body ? body.worker_type : win.workerType;
        if (windowType === 'agent' && !workerType)
          return reply.status(400).send({ error: 'worker_type is required when window_type is agent' });
        data['windowType'] = windowType;
        data['workerType'] = windowType === 'terminal' ? null : workerType;
      }

      windowRepo.update(id, data);
      notifyWindowsChanged(win.serverName);
      return { ok: true as const };
    },
  );

  // ── DELETE /api/windows/:id ──
  registerRoute(fastify, 'DELETE /api/windows/:id',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const win = windowRepo.findById(id);
      if (!win) return reply.status(404).send({ error: 'Window not found' });
      windowRepo.removeByServerAndTarget(win.serverName, win.tmuxTarget);
      notifyWindowsChanged(win.serverName);
      return { ok: true as const };
    },
  );

  // ── POST /api/windows/:id/launch-agent ──
  // Manual (task-unrelated) window agent launch. Agent windows (windowType === 'agent')
  // are always wrapped with tui-supervisor on agent servers.
  registerRoute(fastify, 'POST /api/windows/:id/launch-agent',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const win = windowRepo.findById(id);
      if (!win) return reply.status(404).send({ error: 'Window not found' });

      const srv = serverRepo.findByName(win.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      // A Windows host starts an agent as the first pane of its window, not by typing into a shell pane (POST /mux/workspaces with `launch`),
      // so an agent cannot be started in a window that already exists: its shell pane would have to be replaced, and what runs in it could be lost.
      if (workerStartsAsProgram(opts.transportFactory.hostProfileFor(srv))) {
        throw new HostProfileError('unsupported_os', 'Launching an agent in an existing window is not available on Windows hosts: an agent is started in a new window (the window is created with the agent as its first pane).');
      }

      const parsedBody = parseStrictBody(launchAgentBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const body = parsedBody.data;
      const command = body.command?.trim();
      if (!command)
        return reply.status(400).send({ error: 'command required' });

      let resourceSkipped: ResourceUnavailable | null = null;
      if (opts.resourceGuard && body.force !== true) {
        const status = await opts.resourceGuard.check(srv);
        if (!status.ok)
          return reply.status(409).send({ error: 'insufficient_resources', resources: status });
        resourceSkipped = status.skipped;
      }

      // Issue #471: enforce MCP blocking for task worker windows, but not
      // user-added windows. The command from the frontend was built without
      // MCP flags (listAgentDefinitions now returns unblocked commands), so
      // we must add them when the window requires blocking.
      const blockMcp = shouldBlockMcp({
        isPrimary: win.isPrimary,
        linkedTask: win.taskId !== null ? resolveLinkedTaskForMcp(win.taskId, win.serverName) : null,
      });

      // A conversation held elsewhere is refused; the one this window holds is started with its own settings.
      const supervised = await sessionStrategyFactory.conversations.launching({ command, windowId: win.id }, async (held) => {
        await held?.assertNotRunning();
        const strategy = sessionStrategyFactory.create(win.workerType);
        let effectiveCommand = held ? renderLaunchLine(await held.launch(), shellDialectFor(opts.transportFactory.hostProfileFor(srv))) : command;

        // Session ID processing first (operates on the original command)
        if (!held && strategy.supportsSession && !strategy.needsPostLaunchScan) {
          const existingId = /(?:^|\s)--session-id\s+(\S+)/.exec(effectiveCommand)?.[1]
            ?? /(?:^|\s)--resume\s+(\S+)/.exec(effectiveCommand)?.[1];
          if (existingId) {
            windowRepo.updateAgentSessionIdByWindow(win.serverName, win.tmuxTarget, existingId);
          } else {
            const sessionId = randomUUID();
            const sessionArgs = strategy.buildNewSessionArgs(sessionId);
            if (sessionArgs.length > 0) {
              effectiveCommand = `${effectiveCommand} ${sessionArgs.join(' ')}`;
              windowRepo.updateAgentSessionIdByWindow(win.serverName, win.tmuxTarget, sessionId);
            }
          }
        }

        // A conversation opened in the window accepts notices from other conversations when messaging is on here and
        // the window can actually receive them (Claude Code on the hub's Linux machine, never a task window).
        if (!held && isClaudeCommand(command)) {
          const wakesBySocket = wakePathOf({
            platform: opts.transportFactory.hostProfileFor(srv)?.platform ?? null,
            serverType: srv.type, workerType: win.workerType, ownerType: win.ownerType,
          }) === 'claude_socket';
          if (wakesBySocket) effectiveCommand = withClaudeMessagingSettings(effectiveCommand, win.messagingEnabled === true);
        }

        // MCP flag injection last (just before supervisor wrapping) so it
        // is never overwritten by the session-id append above.
        if (blockMcp && !held) {
          effectiveCommand = ensureMcpBlockByCommand(effectiveCommand);
        }
        const childEnv = isClaudeCommand(command) ? CLAUDE_LAUNCH_ENV : undefined;

        const supervised = shouldSupervise(srv.type, win.windowType, windowKindOf(win));
        const paneRef = win.muxRef ?? muxRefFromTmuxTarget(win.tmuxTarget);
        const paneHandle = await driverFor(srv).resolvePane(srv, paneRef, 1);
        // What is typed for this command (a codex one asks the shell about `--no-daemon`); the environment is `childEnv`'s.
        const typedCommand = renderLaunchLine({ ...commandLineLaunch(effectiveCommand), env: undefined }, shellDialectFor(opts.transportFactory.hostProfileFor(srv)));
        const cmd = supervised
          ? wrapWithSupervisor(typedCommand, {
              server: srv,
              dialect: shellDialectFor(opts.transportFactory.hostProfileFor(srv)),
              childEnv,
              target: win.tmuxTarget,
              harnessPrefix: opts.harnessPrefix,
              ...supervisorRegistry.issueLaunch({ serverName: srv.name, target: win.tmuxTarget, taskId: null, unitId: null, windowId: win.id, runId: null }),
            })
          : childEnv ? shellDialectFor(opts.transportFactory.hostProfileFor(srv)).withEnv(childEnv, typedCommand) : typedCommand;

        if (supervised) {
          supervisorRegistry.clearExitMarker(srv.name, win.tmuxTarget);
        }
        await driverFor(srv).sendKeysToHandle(srv, paneHandle, [cmd, 'Enter']);
        return supervised;
      });
      return { ok: true as const, supervised, ...resourceCheckBody(resourceSkipped) };
    },
  );

  // ── POST /api/windows/:id/respawn ──
  registerRoute(fastify, 'POST /api/windows/:id/respawn',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const win = windowRepo.findById(id);
      if (!win) return reply.status(404).send({ error: 'Window not found' });

      const srv = serverRepo.findByName(win.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      const parsedBody = parseStrictBody(forceBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const task = win.taskId !== null ? taskRepo.findById(win.taskId) : null;
      if (task) assertLegacyContinuation(task);
      const force = parsedBody.data.force === true;
      let resourceSkipped: ResourceUnavailable | null = null;
      if (opts.resourceGuard && !force) {
        const status = await opts.resourceGuard.check(srv);
        if (!status.ok)
          return reply.status(409).send({ error: 'insufficient_resources', resources: status });
        resourceSkipped = status.skipped;
      }

      // respawnService.respawn() runs the untrusted-input execution gate
      // (Issue #328) itself before touching tmux — this route only needs to
      // translate its errors into a response, same as
      // /api/tasks/:id/recover-session and /api/units/:id/execute|follow-up.
      let result: RespawnResult;
      try {
        result = await respawnService.respawn(id, srv);
      } catch (err) {
        if (err instanceof ThreadError && (err.code === 'parent_archived' || err.code === 'thread_archived')) {
          return reply.status(409).send({ error: err.message, code: err.code });
        }
        if (replyToExecutionGateError(err, reply)) return reply;
        if (err instanceof DuplicateAgentSessionError) {
          return reply.status(409).send({ error: 'session_already_running', windowId: err.windowId, sessionId: err.sessionId, message: err.message });
        }
        throw err;
      } finally {
        // respawn() can fail after it already switched the window (pane labelling), so the cached
        // list is dropped whatever the outcome; only a clean finish is announced below.
        opts.invalidateSessionCache?.(srv.name);
      }
      notifyWindowsChanged(srv.name);
      return { ok: true as const, ...result, windowId: id, ...resourceCheckBody(resourceSkipped) };
    },
  );

  // ── POST /api/windows/:id/sleep ──
  registerRoute(fastify, 'POST /api/windows/:id/sleep',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const win = windowRepo.findById(id);
      if (!win) return reply.status(404).send({ error: 'Window not found' });

      if (!opts.sleepService.canSleep(win))
        return reply.status(400).send({ error: 'Window cannot be put to sleep: requires agent window with captured session ID and session support' });

      await opts.sleepService.sleep(id);
      notifyWindowsChanged(win.serverName);
      return { ok: true as const };
    },
  );

  // ── POST /api/windows/:id/capture-panes ──
  registerRoute(fastify, 'POST /api/windows/:id/capture-panes',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const win = windowRepo.findById(id);
      if (!win) return reply.status(404).send({ error: 'Window not found' });

      const srv = serverRepo.findByName(win.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      const layout = await respawnService.capturePaneLayout(srv, win.tmuxTarget);
      windowRepo.updatePaneLayout(id, layout);
      return { ok: true as const, paneLayout: layout };
    },
  );

  // ── POST /api/windows/:id/capture-session ──
  registerRoute(fastify, 'POST /api/windows/:id/capture-session',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const win = windowRepo.findById(id);
      if (!win) return reply.status(404).send({ error: 'Window not found' });

      const strategy = sessionStrategyFactory.create(win.workerType);
      if (!strategy.supportsSession)
        return reply.status(400).send({ error: `Worker type '${win.workerType}' does not support session scanning` });

      const srv = serverRepo.findByName(win.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      const afterTimestamp = win.createdAt ? new Date(win.createdAt + 'Z') : undefined;
      const sessionId = await strategy.scanSessionId(srv, win.workingDirectory, afterTimestamp);
      if (!sessionId)
        return reply.status(404).send({ error: 'No session found' });

      windowRepo.updateAgentSessionIdByWindow(win.serverName, win.tmuxTarget, sessionId);
      return { ok: true as const, agentSessionId: sessionId };
    },
  );

  // ── GET /api/windows/pane-loading-state ──
  // Backs XTermView's loading overlay (see frontend useSupervisedLoadingOverlay). Agent windows
  // are always supervised on agent servers — derived from windowType, not a persisted flag.
  registerRoute(fastify, 'GET /api/windows/pane-loading-state',
    async (request, reply) => {
      let serverName: string | undefined;
      let tmuxTarget: string | undefined;

      if (request.query.windowId) {
        const win = windowRepo.findById(parseInt(request.query.windowId, 10));
        if (!win) return reply.status(404).send({ error: 'Window not found' });
        serverName = win.serverName;
        tmuxTarget = win.tmuxTarget;
      } else {
        serverName = request.query.server_name;
        tmuxTarget = request.query.tmux_target;
      }

      if (!serverName || !tmuxTarget)
        return reply.status(400).send({ error: 'windowId or server_name+tmux_target required' });

      const win = windowRepo.findByServerAndTarget(serverName, tmuxTarget);
      const srv = serverRepo.findByName(serverName);
      const isSupervised = win !== undefined && srv !== null && shouldSupervise(srv.type, win.windowType, windowKindOf(win));

      const entry = supervisorRegistry
        .snapshot()
        .find((e) => e.serverName === serverName && isSameWindowTarget(e.target, tmuxTarget));
      if (entry) {
        return { supervised: isSupervised, ready: entry.ready, childCommand: entry.childCommand };
      }

      const recentExit = win ? supervisorRegistry.hasRecentChildExit(serverName, win.tmuxTarget) : false;
      const supervised = isSupervised && !recentExit;

      return { supervised, ready: null, childCommand: win?.launchCommand ?? null };
    },
  );

  // ── DELETE /api/windows/:id/kill ──
  registerRoute(fastify, 'DELETE /api/windows/:id/kill',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const { window: win, ref } = resolveWindowById(windowRepo, id);
      const srv = serverRepo.findByName(win.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const deps: KillWindowDeps = {
        muxClient: driverFor(srv),
        windowRepo,
        destroyPrimaryTaskWindow: opts.destroyPrimaryTaskWindow,
        notifySessionsChanged: notifyWindowsChanged,
      };
      const result = await killWindowCore(deps, srv, ref, win);
      return result;
    },
  );

  // ── PUT /api/windows/:id/rename ──
  registerRoute(fastify, 'PUT /api/windows/:id/rename',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const { window: win, ref } = resolveWindowById(windowRepo, id);
      const srv = serverRepo.findByName(win.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const parsedBody = parseStrictBody(nameBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { name } = parsedBody.data;
      if (!name) return reply.status(400).send({ error: 'New name required' });
      const refusal = refuseWindowRename(win, name, (target) => windowRepo.findByServerAndTarget(win.serverName, target));
      if (refusal) return reply.status(refusal.status).send({ error: refusal.error });
      const result = await driverFor(srv).renameWindowByRef(srv, ref, name);
      const err = execResultError(result);
      if (err) return reply.status(err.status).send({ error: err.error });
      if (!persistRenamedWindowLabel(() => windowRepo.update(win.id, renamedWindowUpdate(win, name)), () => notifyWindowsChanged(win.serverName), request.log, win.id)) {
        return reply.status(500).send({ error: 'Window renamed, but saving its label failed' });
      }
      notifyWindowsChanged(win.serverName);
      opts.notificationBus?.emit({ type: 'window:renamed', payload: { serverName: win.serverName, target: win.tmuxTarget, newName: name, windowId: win.id, newTarget: renamedWindowUpdate(win, name).tmuxTarget } });
      return { ok: true as const };
    },
  );

  // ── POST /api/windows/:id/focus ──
  registerRoute(fastify, 'POST /api/windows/:id/focus',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const { window: win, ref } = resolveWindowById(windowRepo, id);
      const srv = serverRepo.findByName(win.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      await driverFor(srv).focusWindow(srv, ref);
      return { ok: true as const };
    },
  );

  // ── POST /api/windows/:id/panes ──
  // The window and server rows, the primary/secondary task-window decision, the env and the split all run inside
  // the per-server lock (see serverIsolationMutex's doc comment on SessionsRouteOptions), against rows fetched in it.
  registerRoute(fastify, 'POST /api/windows/:id/panes',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const serverName = resolveWindowById(windowRepo, id).window.serverName;
      return opts.serverIsolationMutex.withLock(serverName, async () => {
        const { window: win, ref } = resolveWindowById(windowRepo, id);
        const srv = serverRepo.findByName(win.serverName);
        if (!srv) return reply.status(404).send({ error: 'Server not found' });

        const paneEnv = resolvePaneAddEnv(win, srv, { uiToken: opts.uiToken, buildSecondaryWindowEnv: opts.buildSecondaryWindowEnv });
        if (!paneEnv.ok) return reply.status(paneEnv.status).send(paneEnv.body);

        const parsedBody = parseStrictBody(paneBody, request.body);
        if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
        const body = parsedBody.data;
        const direction = (body.direction || 'v') as 'h' | 'v';
        const ordinal = (body.ordinal ?? 1) as PaneOrdinal;
        const handle = await resolvePaneHandle(driverFor(srv), srv, ref, ordinal);
        const { result } = await driverFor(srv).splitPaneByHandle(srv, handle, direction, paneEnv.extraEnv);
        const err = execResultError(result);
        if (err) return reply.status(err.status).send({ error: err.error });
        notifyWindowsChanged(win.serverName);
        return { ok: true as const };
      });
    },
  );

  // ── GET /api/windows/:id/panes/:ordinal/capture ──
  registerRoute(fastify, 'GET /api/windows/:id/panes/:ordinal/capture',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const ordinal = parseInt(request.params.ordinal, 10) as PaneOrdinal;
      const { window: win, ref } = resolveWindowById(windowRepo, id);
      const srv = serverRepo.findByName(win.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const handle = await resolvePaneHandle(driverFor(srv), srv, ref, ordinal);
      const startLine = request.query.start != null ? parseInt(request.query.start, 10) : undefined;
      const endLine = request.query.end != null ? parseInt(request.query.end, 10) : undefined;
      if (startLine == null && endLine == null && request.query.history) {
        const h = parseInt(request.query.history, 10);
        const { stdout } = await driverFor(srv).captureScreen(srv, handle, -h, undefined);
        return { content: stdout };
      }
      const { stdout } = await driverFor(srv).captureScreen(srv, handle, startLine, endLine);
      return { content: stdout };
    },
  );

  // ── POST /api/windows/:id/panes/:ordinal/send-keys ──
  registerRoute(fastify, 'POST /api/windows/:id/panes/:ordinal/send-keys',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const ordinal = parseInt(request.params.ordinal, 10) as PaneOrdinal;
      const { window: win, ref } = resolveWindowById(windowRepo, id);
      const srv = serverRepo.findByName(win.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const handle = await resolvePaneHandle(driverFor(srv), srv, ref, ordinal);
      const parsedBody = parseStrictBody(keysBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { keys } = parsedBody.data;
      if (!keys || !Array.isArray(keys))
        return reply.status(400).send({ error: 'keys array required' });
      await driverFor(srv).sendKeysToHandle(srv, handle, keys);
      return { ok: true as const };
    },
  );

  // ── POST /api/windows/:id/panes/:ordinal/zoom ──
  registerRoute(fastify, 'POST /api/windows/:id/panes/:ordinal/zoom',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const ordinal = parseInt(request.params.ordinal, 10) as PaneOrdinal;
      const { window: win, ref } = resolveWindowById(windowRepo, id);
      const srv = serverRepo.findByName(win.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const handle = await resolvePaneHandle(driverFor(srv), srv, ref, ordinal);
      const result = await driverFor(srv).zoomPaneByHandle(srv, handle);
      const err = execResultError(result);
      if (err) return reply.status(err.status).send({ error: err.error });
      return { ok: true as const };
    },
  );

  // ── POST /api/windows/:id/panes/:ordinal/unzoom ──
  registerRoute(fastify, 'POST /api/windows/:id/panes/:ordinal/unzoom',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const ordinal = parseInt(request.params.ordinal, 10) as PaneOrdinal;
      const { window: win, ref } = resolveWindowById(windowRepo, id);
      const srv = serverRepo.findByName(win.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const handle = await resolvePaneHandle(driverFor(srv), srv, ref, ordinal);
      const result = await driverFor(srv).unzoomPaneByHandle(srv, handle);
      const err = execResultError(result);
      if (err) return reply.status(err.status).send({ error: err.error });
      return { ok: true as const };
    },
  );

  // ── PUT /api/windows/:id/panes/:ordinal/rename ──
  registerRoute(fastify, 'PUT /api/windows/:id/panes/:ordinal/rename',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const ordinal = parseInt(request.params.ordinal, 10) as PaneOrdinal;
      const { window: win, ref } = resolveWindowById(windowRepo, id);
      const srv = serverRepo.findByName(win.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const handle = await resolvePaneHandle(driverFor(srv), srv, ref, ordinal);
      const parsedBody = parseStrictBody(nameBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { name } = parsedBody.data;
      if (!name) return reply.status(400).send({ error: 'New name required' });
      const result = await driverFor(srv).setPaneTitle(srv, handle, name);
      const err = execResultError(result);
      if (err) return reply.status(err.status).send({ error: err.error });
      return { ok: true as const };
    },
  );

  // ── DELETE /api/windows/:id/panes/:ordinal ──
  registerRoute(fastify, 'DELETE /api/windows/:id/panes/:ordinal',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const ordinal = parseInt(request.params.ordinal, 10) as PaneOrdinal;
      const { window: win, ref } = resolveWindowById(windowRepo, id);
      const srv = serverRepo.findByName(win.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      await closePaneInWindow(driverFor(srv), srv, ref, { ordinal, handle: request.query.handle });
      notifyWindowsChanged(win.serverName);
      return { ok: true as const };
    },
  );

  // ── GET /api/windows/activity-status ──
  // プロセス実体検査ベースの軽量な稼働判定（Issue #338 フォロー）。hook/tui-supervisor 接続の
  // 有無に関わらず、全 local エージェントウィンドウの working/idle/offline を返す。
  // **診断専用**: 稼働表示の単一ソースは /api/agent-activity（AgentActivityMonitor）であり、
  // この判定はそのラダーの Tier 4 として内部で consult 済み。UI はこの API を参照しない
  // （フロントの並行ポーリング＋加算マージは、上位 Tier の idle を再点灯させるため撤去した）。
  registerRoute(fastify, 'GET /api/windows/activity-status', async (request) => (
    (await windowActivityStatusService.list()).map((status) => visibleWindow(request.principal, windowRepo, status.windowId, status))
  ));

  done();
};

export default windowsRoutes;
