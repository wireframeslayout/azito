import { formatWindowId, formatWindowTitleLine, HUB_VERSION_HEADER, isSameWindowTarget, resolveWindowTitle } from '@azito/shared';
import type { SupervisorRegisteredEvent } from '../modules/supervisors/SupervisorRegistry';
import { windowKindOf } from '../modules/tmux/windowIdentity';
// ─── Fastify instance assembly ───
//
// Registers plugins, HTTP routes, WebSocket handlers, static files, and the
// event-bridge wiring on an already-created Fastify instance. Mirrors the
// former inline registration block in main.ts.

import { pushKeyForLogEntry } from '../modules/notifications/push/taskStatusPush';
import type { FastifyInstance } from 'fastify';
import { getPushMessage } from '../modules/notifications/push/pushCatalog';
import { taskPushUrl, agentActivityPushUrl, chatPushUrl } from '../modules/notifications/push/pushLinks';
import websocket from '@fastify/websocket';
import multipart from '@fastify/multipart';
import compress from '@fastify/compress';
import fastifyStatic from '@fastify/static';
import cors from '@fastify/cors';
import fs from 'fs';
import path from 'path';
import type { WebSocket } from 'ws';

import { getHubVersion, resolveRoot } from '../shared/releaseInfo';
import { addHubVersionHeader } from '../shared/http/hubVersionHeader';
import type { Wiring } from './wiring';

import type { ServerConfig } from '../modules/servers/Server';
import serversRoutes from '../modules/servers/routes';
import projectsRoutes from '../modules/projects/routes';
import unitsRoutes from '../modules/units/routes';
import operationsRoutes from '../modules/operations/routes';
import runsRoutes from '../modules/runs/routes';
import auditLogRoutes from '../modules/audit/routes';
import tasksRoutes from '../modules/tasks/routes';
import { threadDeletion } from './threadDeletion';
import { visibleEvent } from '../modules/tasks/visibleTo';
import threadNoteRoutes from '../modules/threads/notes/routes';
import threadMarkRoutes from '../modules/threads/marks/routes';
import threadActivityRoutes from '../modules/threads/activity/routes';
import { ThreadActivity } from '../modules/threads/activity/ThreadActivity';
import providersRoutes from '../modules/agents/routes';
import phasePromptsRoutes from '../modules/prompt/routes';
import storageRoutes, { fileBrowseRoutes } from '../modules/files/routes';
import { fileUploadRoutes } from '../modules/files/upload/fileUploadRoutes';
import { MediaService } from '../modules/files/mediaService';
import { ConversationMedia } from '../modules/sessions/ConversationMedia';
import { registerMediaRoutes } from '../modules/files/mediaRoutes';
import { FileSearchService } from '../modules/files/FileSearchService';
import notificationRoutes from '../modules/notifications/routes';
import usageRoutes from '../modules/usage/routes';
import webhookRoutes from '../modules/notifications/webhooks';
import agentSignalRoutes from '../modules/tasks/turns/agentSignalRoutes';
import windowsRoutes from '../modules/windows/routes';
import { plainWindowFolder } from '../modules/windows/plainWindowFolder';
import windowAttachmentRoutes from '../modules/windows/windowAttachmentRoutes';
import windowFileRoutes from '../modules/windows/windowFileRoutes';
import { WindowAttachmentService } from '../modules/windows/WindowAttachmentService';
import { AmbiguousWindowKindError, rawTargetProbeOf } from '../modules/tmux/storedWindowKind';
import { MuxDriverUnavailableError } from '../modules/tmux/MuxCapabilityError';
import { resolveTerminalTarget, terminalPaneOrdinal } from './resolveTerminalTarget';
import hooksRoutes from '../modules/tmux/routes/hooks';
import sessionsRoutes, { invalidateSessionCache } from '../modules/tmux/routes/sessions';
import { planNewWindowProgram } from '../modules/agents/workerProgram';
import { workerStartsAsProgram } from '../shared/os/hostFeature';
import resourceGuardRoutes from '../modules/servers/resources/routes';
import gitRoutes from '../modules/git/routes';
import wikiRoutes from '../modules/wiki/routes';
import workflowsRoutes from '../modules/workflows/routes';
import profilesRoutes from '../modules/profiles/routes';
import { ExecutionProfileService } from '../modules/profiles/ExecutionProfileService';
import actionRoutes from '../modules/actions/routes';
import heldAnswerRoutes from '../modules/held-answers/routes';
import waitingItemRoutes from '../modules/waiting-items/routes';
import sidekicksRoutes from '../modules/sidekicks/routes';
import inputCandidateRoutes from '../modules/input-candidates/routes';
import supervisorsRoutes from '../modules/supervisors/routes';
import healthRoutes from '../modules/health/routes';
import systemRoutes from '../modules/system/routes';
import generationRoutes from '../modules/system/generation/routes';
import { executionGateHook } from '../modules/system/generation/executionGate';
import agentMisaoRoutes from '../modules/system/misao/agentMisaoRoutes';
import agentUninstallRoutes from '../modules/servers/agent-deploy/agentUninstallRoutes';
import transcriptsRoutes from '../modules/transcripts/routes';
import { TRANSCRIPT_SOURCES, claudeTranscriptSource } from '../modules/transcripts/sources/registry';
import { TranscriptPaneService } from '../modules/transcripts/TranscriptPaneService';
import { WindowInputService } from '../modules/transcripts/WindowInputService';

import { createTokenVerifier } from '../modules/servers/auth/tokenAuth';
import { registerAuthHook } from './authHook';
import { admitWebSocket } from './wsAuth';
import clientRoutes from '../modules/clients/routes';
import pairingRoutes from '../modules/clients/pairingRoutes';
import wsTicketRoute from './wsTicketRoute';
import { isOperatorEquivalent } from '../shared/auth/Principal';
import { DEVTOOLS_TICKET_TTL_MS } from '../shared/auth/WsTicketStore';
import { ISOLATION_MASKED_ENV } from '../shared/auth/isolationMaskedEnv';
import { resolveUnitId } from '../modules/tasks/execution/TaskExecutionEnv';
import { destroyPrimaryTaskWindow, destroyPrimaryTaskWindowsForSessionKill } from '../modules/tasks/execution/TaskWindowDestruction';
import { resolvePhaseSidekick } from '../modules/sidekicks/resolvePhaseSidekick';
import type { Principal } from '../shared/auth/Principal';
import type { RouteAuthRequirement } from '../shared/auth/routeAuth';

import { handleTerminalConnection } from '../modules/tmux/ws/terminalHandler';
import { handleTaskLogStream } from '../modules/tasks/ws/taskLogHandler';
import { handleNotificationStream } from '../modules/notifications/ws/notificationHandler';
import sessionRoutes from '../modules/sessions/routes';
import threadRoutes from '../modules/threads/routes';
import { closeProjectForDeletion } from './projectClosing';
import { remainingUnitPlaces } from '../modules/tasks/remainingUnitPlaces';
import workflowRunRoutes from '../modules/workflows/start/workflowRunRoutes';
import automationRoutes from '../modules/automations/routes';
import { notifyApprovalWaiting, notifyAutomationPaused, notifyIssuesUnreadable } from '../modules/automations/automationPush';
import threadReferenceRoutes from '../modules/threads/references/routes';
import threadChangeRoutes from '../modules/threads/changes/routes';
import threadArtifactRoutes from '../modules/threads/artifacts/routes';
import sessionBrowseRoutes from '../modules/sessions/browseRoutes';
import subagentRoutes from '../modules/sessions/subagentRoutes';
import { StartFolders } from '../modules/sessions/StartFolders';
import { StartLocationPolicy } from '../modules/sessions/StartLocationPolicy';
import { RememberedLocations } from '../modules/sessions/RememberedLocations';
import mcpRoutes from '../modules/mcp/routes';
import messagesRoutes from '../modules/messages/routes';
import { handleSessionStream } from '../modules/sessions/ws/sessionStreamHandler';
import browserRoutes from '../modules/browser/routes';
import devtoolsRoutes, { handleDevtoolsRelay } from '../modules/browser/devtools';
import { DevtoolsToken } from '../modules/browser/devtoolsToken';
import { handleBrowserConnection } from '../modules/browser/ws/browserHandler';
import { proxyBrowserToAgent } from '../modules/servers/transport/AgentBrowserProxy';
import { handleSupervisorConnection } from '../modules/supervisors/ws/supervisorSocketHandler';
import { RepoDiscoveryService } from '../modules/git/RepoDiscoveryService';
import { LocalRepoCloneService } from '../modules/git/LocalRepoCloneService';
import { RenderSkillPromptUseCase } from '../modules/prompt/RenderSkillPromptUseCase';
import { TaskPromptVarsResolver } from '../modules/prompt/TaskPromptVarsResolver';
import { mapAppError } from './mapAppError';
import { installContractCheck } from '../shared/http/contractCheck';
import { TmuxHookManager, syncTmuxChangeHooks } from '../modules/tmux/TmuxHookManager';
import { AgentEventStream } from '../modules/servers/transport/AgentEventStream';
import { notifyAgentWatchesOnIdle } from '../modules/notifications/agentWatchBridge';
import { notifyFirewallPush } from '../modules/notifications/firewallPush';
import { asPaneHandle, TERMINAL_CLOSE, type PaneOrdinal } from '@azito/shared';
import { agentMisaoUpdateAvailable } from '../modules/system/misao/agentMisaoUpdate';
import { describeMisaoDaemon, syncMisaoNodes } from '../modules/tmux/misao/misaoDriver';
import type { MisaoPaneStateEvents } from '../modules/tmux/misao/misaoPaneStateEvents';
import { buildMisaoObservers } from './misaoObservers';
import { bridgeSupervisorActivityToProgress } from '../modules/tasks/turns/SupervisorProgressBridge';

export interface ServerHandles {
  tmuxHookManager: TmuxHookManager;
  agentEventStreams: AgentEventStream[];
  /** Created but not started: main.ts starts it once the daemon connection is. */
  misaoPaneStates: MisaoPaneStateEvents;
}

export async function buildServer(app: FastifyInstance, wiring: Wiring, port: number): Promise<ServerHandles> {
  const {
    serverRepo, serverAliasRepo, windowRepo, projectRepo, projectServerRepo, unitRepo, taskRepo, threadRepo, taskTokenRepo, logRepo,
    projectSecretRepo, storageSettingsRepo, storageStatusService, pushSubRepo, agentWatchRepo, resourceGuardSettingsRepo, resourceGuard,
    tmuxClient, transportFactory, worktreeServiceFactory, gitProvider, storageClient,
    agentInstaller, agentBundler, harnessInstaller, tmuxInstaller, muxDriverRegistry,
    executeTaskUseCase, threadArchiveService, threadViews, threadGate, agentActivityMonitor, interactionMonitor, paneHandleResolver, windowRespawnService, windowSleepService, taskRestoreService, sessionStrategyFactory, sessionCaptureService, usageService,
    transcriptSourceProvider, windowSessionResolver, windowActivityStatusService,
    pushService, vapidKeys, notificationBus, sidekickPackageService, sidekickPackageLoader,
    sidekickSyncService, unitTypeLoader, agentSignalService, supervisorRegistry, agentTurnRepo, turnSignalHub,
    browserSessionManager, browserGroupRepo, deployModeDetector, systemUpdateService, channelResolver, confirmationGate, auditLogService,
    originationService, scopedAuthEnabled, taskPaneEnvironmentService,
    clientService, clientConnections, pairingService, wsTickets, workflowLoader,
  } = wiring;

  // ─── Webhook token ───

  const { webhookToken } = wiring;
  const verifyWebhookToken = createTokenVerifier(webhookToken);

  // ─── Global error handler for mux driver errors ───
  const defaultErrorHandler = app.errorHandler;
  app.setErrorHandler((err, request, reply) => {
    const mapped = mapAppError(err);
    if (mapped) return reply.status(mapped.status).send(mapped.body);
    return defaultErrorHandler.call(app, err, request, reply);
  });

  // Development aid: report where the contracted routes and the contract differ (changes no answer).
  if (process.env.AZITO_CONTRACT_CHECK === '1') {
    installContractCheck(app, (violation) => app.log.warn({ violation }, 'API contract violation'));
  }

  // ─── UI token (resolved by main.ts, passed through wiring) ───

  const verifyUiToken = createTokenVerifier(wiring.uiToken);
  const mediaService = new MediaService({ projectRepo, projectServerRepo, serverRepo, transportFactory, storageSettingsRepo, storageClient, key: wiring.mediaSigningKey,
    conversationMedia: new ConversationMedia({
      sessions: wiring.headlessConversations, windowRepo, serverRepo, attachmentFolders: wiring.sessions.attachmentFolders, sourceProvider: transcriptSourceProvider,
    }),
  });

  const { harnessPrefix } = wiring;

  // ─── Push notifications on task status changes ───

  executeTaskUseCase.events.on('log', (entry: { taskId: number; type: string; content: { status?: string } }) => {
    const pushKey = pushKeyForLogEntry(entry);
    if (!pushKey) return;
    const task = taskRepo.findById(entry.taskId);
    if (!task) return;
    const subs = pushSubRepo.findAll();
    pushService.sendToAll(subs, (sub) => ({
      ...getPushMessage(sub.lang, pushKey, { taskTitle: task.title }),
      data: { url: taskPushUrl(task.projectId, task.id), taskId: task.id },
    })).catch(() => {});
  });

  notificationBus.on((event) => {
    if (event.type !== 'server:firewall') return;
    void notifyFirewallPush(event.payload.serverName, event.payload.diagnosis, pushSubRepo, pushService).catch((err: unknown) => app.log.warn({ err }, 'Firewall push failed'));
  });

  notificationBus.on((event) => {
    if (event.type !== 'automation:paused' && event.type !== 'automation:approval_waiting'
      && event.type !== 'automation:issues_unreadable') return;
    // Read now: the event holds no name, which not every holder of a socket may be given.
    const { name } = wiring.automationService.get(event.payload.automationId);
    const to = { push: pushService, subscriptions: pushSubRepo, clients: clientService };
    const sent = event.type === 'automation:paused' ? notifyAutomationPaused(event.payload, name, to)
      : event.type === 'automation:approval_waiting' ? notifyApprovalWaiting(event.payload, name, to)
        : notifyIssuesUnreadable(event.payload, name, to);
    void sent.catch((err: unknown) => app.log.warn({ err }, 'Automation push failed'));
  });

  // ─── A headless conversation waits for the user (question / permission request) ───
  notificationBus.on((event) => {
    if (event.type !== 'agent-session:waiting') return;
    const { sessionId, number, projectId, serverName, title, kind } = event.payload;
    const label = title ?? formatWindowId(number);
    pushService.sendToAll(pushSubRepo.findAll(), (sub) => ({
      ...getPushMessage(sub.lang, kind === 'question' ? 'chat.question' : 'chat.permission', { label, serverName }),
      data: { url: chatPushUrl(projectId, sessionId), serverName, sessionId },
    })).catch((err: unknown) => app.log.warn({ err }, 'Chat push failed'));
  });

  // ─── Idle-watch push notifications (agent:activity → push, one-shot) ───
  // A user can register a one-shot "notify me when this pane goes idle" watch
  // via POST /api/agent-watches. When AgentActivityMonitor later emits
  // `agent:activity` with running:false for that server/target, send a push
  // and consume the watch (see agentWatchBridge.ts for the delete-on-failure
  // rationale).
  notificationBus.on((event) => {
    if (event.type !== 'agent:activity') return;
    // A 'deleted' transition means the window itself is gone (it may not even
    // have been running); that is window bookkeeping, not "the pane went idle",
    // so it must not consume a watch. Every other stop reason still does.
    if (event.payload.reason === 'deleted') return;
    notifyAgentWatchesOnIdle(event.payload, { agentWatchRepo, pushSubRepo, pushService }).catch(() => {});
  });

  // ─── Agent completed/blocked push notifications (replaces the old hook-based
  // agent-done webhook push — see webhooks.ts) ───
  // Sends a push to every subscriber (not just one-shot watches) when an
  // agent transitions to idle (completed) or to a blocked (approval-required)
  // state, so users get notified without having to register a watch first.
  //
  // Only `reason: 'completed'` counts as "finished" (P3): a stop caused by a
  // user interrupt, a deleted window, a vanished process or an unattributable
  // heuristic timeout is not a completion, and pushing "agent finished" for
  // those is exactly the false-completion class this reason field exists to end.
  notificationBus.on((event) => {
    if (event.type !== 'agent:activity') return;
    const { serverName, target, taskId, running, status, reason } = event.payload;
    const label = formatWindowTitleLine(resolveWindowTitle({ ...event.payload, id: event.payload.windowId, tmuxTarget: target }));

    const resolveUrl = (): string => agentActivityPushUrl(event.payload, (id) => taskRepo.findById(id)?.projectId);

    if (running === false && reason === 'completed') {
      const url = resolveUrl();
      const subs = pushSubRepo.findAll();
      pushService.sendToAll(subs, (sub) => ({
        ...getPushMessage(sub.lang, 'agent.finished', { label, serverName }),
        data: { url, serverName, target },
      })).catch(() => {});
      return;
    }

    if (running === true && status === 'blocked') {
      const url = resolveUrl();
      const subs = pushSubRepo.findAll();
      pushService.sendToAll(subs, (sub) => ({
        ...getPushMessage(sub.lang, 'agent.approvalRequired', { label, serverName }),
        data: { url, serverName, target, taskId },
      })).catch(() => {});
    }
  });

  // ─── Supervisor activity bridges (AZITO監視強化 Phase 3b Step 6) ───
  // `tui-supervisor` connections report activity/exit via SupervisorRegistry.
  // Two independent consumers subscribe to the same events:
  // (A) progress bridge — refreshes WorkerWaiter's idle timer for the task's
  //     running turn while the supervised child is actively producing output.
  // (B) AgentActivityMonitor Tier 0 — the highest-priority activity source,
  //     bypassing the hook (Tier 1) and polling heuristic (Tier 2) entirely
  //     for keys with a live supervisor connection.
  // (C) ready bridge — forwards the child TUI's boot-complete signal to the
  //     frontend as a `supervisor:ready` notification (events WS).
  supervisorRegistry.on('activity', (event) => {
    // Issue #28 Phase C (design v3 §8): an `unbound` connection (manual `azs`
    // under scoped auth) is display-only — it must never refresh a task
    // turn's idle timer or override AgentActivityMonitor's Tier 0, since its
    // claimed taskId/unitId were never verified against a persisted launch.
    if (!event.bound) return;
    bridgeSupervisorActivityToProgress(event, { agentTurnRepo, turnSignalHub });
    // Label a "pure supervised" entry (no windows-table row) from the child
    // command's first token (e.g. "claude --dangerously-skip-permissions" →
    // "claude") — AgentActivityMonitor deliberately does not import
    // SupervisorRegistry, so this derivation lives here at the wiring point.
    const label = event.childCommand.trim().split(/\s+/)[0] || null;
    agentActivityMonitor.recordSupervisorSignal(event.serverName, event.target, event.state, event.taskId, label, event.status);
  });
  // Issue #28 third-party review (Important): promotion vs. deletion are
  // asymmetric here on purpose. `activity` above only fires for `bound`
  // connections — an unbound connection's claimed taskId/unitId is
  // unverified, so it must never be allowed to CREATE/refresh Tier 0 state
  // (the "isBoundConnected"-style rule that keeps applying above). `exited`
  // (child_exit/disconnected), by contrast, only DELETES whatever Tier 0
  // state is currently recorded for the key (see
  // AgentActivityMonitor.recordSupervisorSignal's doc comment) — relaying it
  // regardless of `bound` is what actually closes the bug this fixes: after
  // `downgradeToUnbound()` flips a connection's authority off (see
  // SupervisorRegistry's `authority_revoked` handler below), that SAME
  // connection's own eventual child_exit/disconnect must still be able to
  // clear a stale Tier 0 entry it can no longer refresh — deleting stale
  // state is always safe, unlike asserting new state from an unverified
  // source.
  supervisorRegistry.on('child_exit', (event) => {
    agentActivityMonitor.recordSupervisorSignal(event.serverName, event.target, 'exited');
  });
  supervisorRegistry.on('disconnected', (event) => {
    agentActivityMonitor.recordSupervisorSignal(event.serverName, event.target, 'exited');
  });
  // Issue #28 third-party review (Important): a downgrade to unbound
  // (superseded-launch case — see downgradeToUnbound's doc comment) leaves
  // the connection itself alive, so neither child_exit nor disconnected
  // fires to trigger the cleanup above. Without this, a stale Tier 0
  // verdict recorded from this connection's earlier (bound) activity frames
  // would linger — and, worse, downstream consumers would stop receiving
  // even the deletion-only child_exit/disconnected events for it, because
  // (pre-fix) both were gated on `event.bound`. Clear it immediately here.
  supervisorRegistry.on('authority_revoked', (event) => {
    agentActivityMonitor.recordSupervisorSignal(event.serverName, event.target, 'exited');
  });
  supervisorRegistry.on('ready', (event) => {
    notificationBus.emit({
      type: 'supervisor:ready',
      payload: { serverName: event.serverName, target: event.target, ...(event.taskId != null ? { taskId: event.taskId } : {}), windowId: event.windowId },
    });
  });
  supervisorRegistry.on('registered', (event) => {
    agentActivityMonitor.recordSupervisorStart(event.serverName, event.target);
    if (event.muxPaneRef) {
      paneHandleResolver.warm(event.serverName, event.muxPaneRef);
    }
    // Its window may have been renamed since the launch; after a hub restart only the launch still tells which one it was.
    const win = windowRepo.findByServerAndTarget(event.serverName, event.target) ?? (event.bound ? launchedWindow(event) : undefined);
    if (!win) return;
    if (!isSameWindowTarget(win.tmuxTarget, event.target)) recordWindowRename(event.serverName, event.target, win.tmuxTarget);
    supervisorRegistry.setWindowId(event.serverName, event.target, win.id);
  });
  const launchedWindow = (event: SupervisorRegisteredEvent) => {
    const win = event.launchWindowId !== null ? windowRepo.findById(event.launchWindowId)
      : event.taskId !== null ? windowRepo.findByTask(event.taskId).find((w) => w.isPrimary) : undefined;
    return win?.serverName === event.serverName && windowKindOf(win) === 'tmux' ? win : undefined;
  };
  const recordWindowRename = (serverName: string, from: string, to: string): void => {
    supervisorRegistry.recordRename(serverName, from, to);
    agentActivityMonitor.recordRename(serverName, from, to);
  };
  notificationBus.on((event) => {
    if (event.type !== 'window:renamed' || event.payload.newTarget === undefined) return;
    recordWindowRename(event.payload.serverName, event.payload.target, event.payload.newTarget);
  });

  const misaoObservers = buildMisaoObservers(wiring.misao, {
    resolver: paneHandleResolver,
    findWindowByRef: (serverName, ref) => windowRepo.findByServerAndRef(serverName, ref),
    monitor: agentActivityMonitor,
    listLocalServerNames: () => serverRepo.findAll().filter((srv) => srv.type === 'local').map((srv) => srv.name),
    // The daemon connecting or dropping changes what its server lists (its misao sessions, or misao reported
    // unavailable): drop those cached listings and let clients refetch.
    refreshListings: (serverName) => {
      invalidateSessionCache(serverName);
      notificationBus.emit({ type: 'sessions:updated', payload: { serverName } });
    },
    log: app.log,
  });
  const misaoPaneStates = misaoObservers.localPaneStates;

  notificationBus.on((event) => {
    if (event.type === 'sessions:updated') {
      paneHandleResolver.invalidate(event.payload.serverName);
      misaoObservers.handleWindowsChanged();
    }
  });

  // ─── Plugins ───

  const allowedOrigins = (process.env.AZITO_ALLOWED_ORIGINS ?? 'http://localhost:5173,http://localhost:3001')
    .split(',').map((s) => s.trim()).filter(Boolean);
  await app.register(cors, { origin: allowedOrigins, credentials: false, exposedHeaders: [HUB_VERSION_HEADER] });
  addHubVersionHeader(app, getHubVersion());
  await app.register(websocket);
  await app.register(multipart, { limits: { fileSize: 52_428_800 } });
  // Responses are served over Tailscale, often from mobile networks where the
  // task list's size dominates every other cost. `threshold` keeps the small,
  // frequent responses (health, sessions) from paying compression overhead.
  await app.register(compress, { global: true, threshold: 1024, encodings: ['gzip', 'deflate'] });

  // ─── Authorization (Issue #28 Phase A) ───
  //
  // AZITO_SCOPED_AUTH gates whether a route auth declaration's rejection is
  // actually enforced (403) or only audit-logged as "would have been
  // denied" (design v3 §12 staged migration: A~E all merge behind this
  // flag, then it flips on once every stage is deployed). Default off keeps
  // every existing behavior byte-for-byte identical except that task panes
  // now always carry an AZITO_TASK_TOKEN (see TaskPaneEnvironmentService) —
  // a credential nothing recognized before Phase A, so its presence changes
  // nothing observable until AZITO_SCOPED_AUTH=1.
  //
  // Resolved ONCE in app/wiring.ts (shared/auth/scopedAuthFlag.ts) — not
  // read from process.env here — so this file and
  // TaskPaneEnvironmentService (constructed earlier, in wiring.ts) can never
  // disagree about which mode the hub is running in.

  // ── GET /api/sidekicks(/:name) task-principal auth ──
  // Cross-module (task -> project -> unit -> phaseConfig -> Sidekick tags)
  // lookup, so it lives here rather than in modules/sidekicks/routes.ts —
  // sidekicks is a mid-layer module and must not depend on tasks/units
  // (see .dependency-cruiser.cjs's mid-sidekicks-limited rule).
  //
  // Single source of truth for "which Sidekicks is this task's Unit allowed
  // to see" — both the detail route's condition (single-name check) and the
  // list route's response filter (Issue #28 third-party review fix 1+2:
  // GET /api/sidekicks previously had no task-principal auth at all, and
  // GET /api/sidekicks/:name required an explicit task_id even though the
  // task pane's own AZITO_TASK_ID env var already identifies it) derive from
  // this one resolver, never reimplementing the phase-walk themselves.
  function resolveAssignedSidekickNamesForTask(taskId: number): Set<string> {
    const task = taskRepo.findById(taskId);
    if (!task) return new Set();
    const project = projectRepo.findById(task.projectId);
    const resolvedUnitId = resolveUnitId(task, project);
    if (resolvedUnitId === null) return new Set();
    const unit = unitRepo.findById(resolvedUnitId);
    if (!unit) return new Set();
    const unitType = unitTypeLoader.getOrThrow(unit.unitType);
    const names = new Set<string>();
    for (const phaseDef of unitType.phases) {
      try {
        const pkg = resolvePhaseSidekick(sidekickPackageLoader, phaseDef.name, unit.phaseConfig, phaseDef);
        names.add(pkg.name);
      } catch {
        // Phase misconfigured (e.g. assigned package no longer exists) — not
        // a grant for this task, fall through to the next phase.
      }
    }
    return names;
  }

  /** A task may see one Sidekick only as its own render of a Sidekick assigned to its Unit (see the route's contract entry). */
  const sidekickDetailCondition: NonNullable<RouteAuthRequirement['condition']> = (principal, request) => {
    const query = request.query as { render?: string; task_id?: string };
    if (query.render !== '1' || !query.task_id) return false;
    const taskId = Number(query.task_id);
    if (!Number.isInteger(taskId) || principal.id !== taskId) return false;
    const name = (request.params as { name: string }).name;
    return resolveAssignedSidekickNamesForTask(taskId).has(name);
  };

  /**
   * `POST /api/projects/:id/storage/upload`: a task principal may only
   * upload into its OWN task's project (Issue #28 Phase E requirement 5 —
   * this is the upload route `browser-ops` uses to save screenshots/assets).
   * Built here, not in modules/files/routes.ts, for the same
   * cross-module-lookup reason `sidekickDetailCondition` above is (files is an
   * upper-layer module and must not depend on tasks, another upper-layer
   * module — `.dependency-cruiser.cjs`). `:id` is a route PARAM (unlike
   * `close-group`'s body-only `group` — see browserCloseGroupAuth's own doc
   * comment), so it IS available at the onRequest stage this condition runs
   * at, and a `condition` (not an in-handler check) is the right shape here.
   */
  const storageUploadCondition: NonNullable<RouteAuthRequirement['condition']> = (principal, request) => {
    const projectId = Number((request.params as { id: string }).id);
    if (!Number.isInteger(projectId)) return false;
    const task = principal.id !== undefined ? taskRepo.findById(principal.id) : undefined;
    return task !== undefined && task !== null && task.projectId === projectId;
  };

  // Before any route is registered; authentication (onRequest) has already run when a preHandler does.
  app.addHook('preHandler', executionGateHook(confirmationGate));

  const devtoolsToken = new DevtoolsToken(wiring.mediaSigningKey);
  registerAuthHook(app, {
    verifyUiToken,
    taskTokenRepo,
    clients: clientService,
    sessionKeys: wiring.mcp.keys,
    connections: clientConnections,
    isDevtoolsPath: (path) => devtoolsToken.accepts(path),
    isMediaToken: (token) => Boolean(mediaService.parse(token)),
    auditLogService,
    scopedAuthEnabled,
  });

  // ─── HTTP routes ───

  // Issue #29 review (6th pass), Important finding 3: ONE shared instance
  // passed to both serversRoutes and sessionsRoutes below — the isolation
  // false->true transition (serversRoutes) and the session/window/pane
  // creation routes (sessionsRoutes) must serialize against EACH OTHER, keyed
  // by server name, not just against themselves. See serverIsolationMutex's
  // doc comment on ServersRouteOptions.
  // Issue #29 review (7th pass), Important finding 1: now constructed in
  // app/wiring.ts (SharedInfra), not here — WindowRespawnService/
  // TaskRestoreService/ExecuteTaskUseCase (built inside buildWiring, ahead of
  // this function) need the SAME instance too, so task-window (re)creation
  // serializes against this exact mutex as well. `wiring.serverIsolationMutex`
  // is that one shared instance; reused below, never re-constructed.
  const { serverIsolationMutex, distributionStateRepo, fetchDistributionService } = wiring;
  // Constructed here (before serversRoutes registration) rather than down
  // near projectsRoutes below, so both the project-independent scan route
  // (servers/routes.ts) and the project-scoped one (projects/routes.ts)
  // share this exact instance.
  const repoDiscovery = new RepoDiscoveryService(transportFactory);
  const localRepoCloneService = new LocalRepoCloneService(wiring.hubGitSupport);
  await app.register(serversRoutes, {
    firewallStatus: (server) => wiring.agentRecoveryWatchdog.firewallStatus(server),
    serverRepo, serverAliasRepo, tmux: tmuxClient, transportFactory, hasStepRunsAtWork: (name) => wiring.stepExecution.runner.atWorkOn(name), conversations: wiring.sessions.servers, agentHostRecorder: wiring.agentHostRecorder, agentInstaller, agentBundler, harnessInstaller, tmuxInstaller, projectRepo, projectServerRepo, windowRepo, webhookToken, uiToken: wiring.uiToken, harnessPrefix, harnessHash: wiring.harnessUpdater.getHarnessHash(), harnessUpdater: wiring.harnessUpdater, auditLogService, serverIsolationMutex, scopedAuthEnabled, muxDriverRegistry, repoDiscovery,
    misaoDaemonStatus: async (srv) => {
      if (srv.type === 'local') return describeMisaoDaemon(wiring.misao.connection);
      // An agent server's row also says whether this hub can install misao there, and when its daemon is another release.
      const bundled = wiring.misaoAgentInstaller.bundledVersion;
      const installable = { installable: bundled !== undefined, ...(bundled ? { bundledVersion: bundled } : {}) };
      // The release the agent's managed layout points at: known even when the daemon cannot be connected to.
      const installedVersion = bundled
        ? await transportFactory.getAgentTransport(srv).fetchMisaoStatus().then((status) => status.installedVersion, () => undefined)
        : undefined;
      const installedRow = installedVersion !== undefined ? { installedVersion } : {};
      const updateOffer = (daemon?: { daemonVersion?: string; detail?: string }): { updateAvailable?: true } =>
        (agentMisaoUpdateAvailable({ bundledVersion: bundled, daemon, installedVersion }) ? { updateAvailable: true } : {});
      try {
        // An agent that has a daemon socket but no node yet (set up by hand) gets one here.
        await wiring.misao.servers.discoverAgentNode(srv);
      } catch (err) {
        return { installed: false, detail: err instanceof Error ? err.message : String(err), ...installable, ...installedRow, ...updateOffer() };
      }
      const node = wiring.misao.servers.agentNode(srv.name);
      if (!node) return { installed: false, detail: 'not_installed', ...installable, ...installedRow, ...updateOffer() };
      const daemon = await describeMisaoDaemon(node.connection);
      return { ...daemon, ...installable, ...installedRow, ...updateOffer(daemon) };
    },
    onMuxChanged: ({ previous, next }) => {
      transportFactory.invalidate(next.name);
      // The session cache is shared across mux kinds; drop the previous runtime's listing.
      invalidateSessionCache(next.name);
      paneHandleResolver.clearServer(next.name);
      supervisorRegistry.clearServerPaneRefs(next.name);
      // Serialized: uninstall must complete before install (both may target the same tmux server).
      void tmuxHookManager.uninstall(previous)
        .catch((err: unknown) => { app.log.warn(`Failed to uninstall tmux hooks on ${previous.name}: ${err}`); })
        .then(() => syncTmuxChangeHooks(tmuxHookManager, next, app.log));
    },
    onServerChanged: ({ previous, next }) => {
      // Connections to its conversations were made with what the server was: dropped, and made again.
      if (previous) wiring.sessions.serverChanged(previous);
      // An agent server's misao node is bound to the endpoint and token it was made with: any edit, reinstall or delete
      // drops it, and a server that still uses misao gets a fresh one.
      if (next === null) {
        if (previous) wiring.misao.servers.discardAgentNode(previous);
        return;
      }
      if (previous === null) {
        // A new agent server may already have a daemon (set up by hand, or by the install that just ran).
        if (next.type === 'agent') {
          wiring.misao.servers.discoverAgentNode(next).catch((err) => app.log.debug(`misao discovery on ${next.name}: ${err}`));
        }
        return;
      }
      syncMisaoNodes(wiring.misao, previous, next, next.defaultMux === 'misao' || wiring.misao.servers.hosts(previous), app.log);
    },
  });
  const buildSecondaryWindowEnv = (taskId: number, server: ServerConfig): Record<string, string> => {
    const task = taskRepo.findById(taskId);
    // Should be unreachable in practice (the caller only reaches here for
    // a `windowRow.taskId` pulled from the same `windows` table row that
    // references this task), but a task that no longer exists must not
    // fall back to a legacy/empty env — mask both credentials exactly as
    // buildEnvForSecondaryWindow's else-branch does. (The webhook token is not
    // in this mask; on an isolated server the mux driver blanks it as well.)
    if (!task) return { ...ISOLATION_MASKED_ENV };
    return taskPaneEnvironmentService.buildEnvForSecondaryWindow(task, server);
  };
  await app.register(sessionsRoutes, {
    serverRepo, tmux: tmuxClient, uiToken: wiring.uiToken, muxDriverRegistry, windowRepo, notificationBus, resourceGuard, serverIsolationMutex,
    appControlBlocksMisao: wiring.appControlBlocksMisao,
    // A host that starts a worker as a program (Windows) gets the agent as its new window's first pane; any other types it into a shell.
    hostFiles: (server) => transportFactory.getFileOps(server),
    planNewWindowProgram: async (server, request) => (
      workerStartsAsProgram(transportFactory.hostProfileFor(server))
        ? planNewWindowProgram(sessionStrategyFactory, () => transportFactory.getFileOps(server), (spec) => transportFactory.getTransport(server).run(spec), request)
        : null
    ),
    destroyPrimaryTaskWindow: (taskId, windowName, serverName, target, reason, kill, onDestroyed) => {
      // Issue #28 third-party review, D-track fix 2: resolve (and hold) the
      // launch BEFORE the kill runs — not a live-connection lookup at
      // cleanup time (`markLaunchExpired`'s original behavior), which misses
      // every case where the supervisor's connection already died along with
      // the pane being killed. See SupervisorRegistry.resolveLaunchForExpiry's
      // doc comment.
      const launchId = supervisorRegistry.resolveLaunchForExpiry(serverName, target);
      return destroyPrimaryTaskWindow(taskId, windowName, taskRepo, taskPaneEnvironmentService, reason, kill, () => {
        onDestroyed();
        supervisorRegistry.expireResolvedLaunch(launchId);
      });
    },
    destroySessionWindows: (resolveWindows, serverName, reason, killSession) => {
      return destroyPrimaryTaskWindowsForSessionKill(
        () => resolveWindows().map((w) => {
          // Same resolve-before-kill pattern as destroyPrimaryTaskWindow
          // above, applied per window — each window may belong to a launch
          // registered under its own target. `resolveWindows` (and so this
          // whole mapping) is re-invoked by destroyPrimaryTaskWindowsForSessionKill
          // right before the kill actually runs (see its doc comment), so
          // `resolveLaunchForExpiry` is resolved at that same authoritative
          // moment — never against a snapshot taken before the lock.
          const launchId = supervisorRegistry.resolveLaunchForExpiry(serverName, w.target);
          return {
            ...w,
            onDestroyed: () => {
              w.onDestroyed();
              supervisorRegistry.expireResolvedLaunch(launchId);
            },
          };
        }),
        taskRepo,
        taskPaneEnvironmentService,
        reason,
        killSession,
      );
    },
    buildSecondaryWindowEnv,
  });
  const fileSearchService = new FileSearchService(transportFactory);
  await app.register(fileBrowseRoutes, { serverRepo, projectServerRepo, transportFactory, searchService: fileSearchService });
  await app.register(fileUploadRoutes, { serverRepo, projectServerRepo, transportFactory, uploadSettingsRepo: wiring.uploadSettingsRepo, stagingRepo: wiring.uploadStagingRepo });
  registerMediaRoutes(app, mediaService);
  await app.register(gitRoutes, { serverRepo, transportFactory, taskRepo, projectServerRepo, worktreeServiceFactory, projectRepo, gitProvider });
  await app.register(projectsRoutes, { closeProject: closeProjectForDeletion({
    gate: threadGate, runner: wiring.stepExecution.runner, tasks: taskRepo, threads: threadRepo, executions: executeTaskUseCase, conversations: wiring.sessions.putAway, worktrees: wiring.taskCleanupService,
    unitPlaces: (taskId) => remainingUnitPlaces({ taskRepo, serverRepo, transportFactory, muxDriverRegistry, windowRepo, projectServerRepo }, taskId),
  }), projectRepo, projectServerRepo, taskRepo, gitProvider, tmux: tmuxClient, muxDriverRegistry, serverRepo, transportFactory, projectSecretRepo, originationService, serverIsolationMutex, repoDiscovery, localRepoCloneService, distributionStateRepo, fetchDistributionService, movableToChat: (window) => wiring.sessions.adoption.movable(window) });
  await app.register(unitsRoutes, { unitRepo, taskRepo, logRepo, executeTaskUseCase, projectRepo, projectServerRepo, serverRepo, sidekickLoader: sidekickPackageLoader, unitTypeLoader, muxDriverRegistry });
  await app.register(operationsRoutes, { executeTaskUseCase, agentActivityMonitor, supervisorRegistry, windowRepo, taskRepo, paneHandleResolver });
  await app.register(auditLogRoutes, { auditLogService });
  await app.register(clientRoutes, { clientService });
  await app.register(pairingRoutes, { pairingService });
  await app.register(wsTicketRoute, { tickets: wsTickets });
  await app.register(runsRoutes, { runRepo: wiring.runRepo, taskExists: (id) => taskRepo.findById(id) !== null });
  await app.register(threadReferenceRoutes, {
    referenceRepo: wiring.threadReferenceRepo,
    changed: (threadId) => notificationBus.emit({ type: 'thread-references:updated', payload: { threadId } }),
  });
  await app.register(threadActivityRoutes, {
    activity: new ThreadActivity(wiring.threadActivityRepo, (sessionIds, before, limit) => wiring.wiki.queries.sessionActivityProposals({ role: 'operator' }, sessionIds, before, limit)),
  });
  await app.register(threadMarkRoutes, { threadRepo, markRepo: wiring.threadMarkRepo });
  await app.register(threadArtifactRoutes, { artifacts: wiring.threadArtifacts });
  await app.register(tasksRoutes, {
    muxDriverRegistry,
    taskRepo, taskCleanupService: wiring.taskCleanupService, threadArchiveService, stopStepRuns: (taskId) => wiring.stepExecution.runner.stopAndLetGo(taskId), threadGate, deleteThread: threadDeletion(wiring.automationService, threadRepo, notificationBus), auditLogService, projectRepo, projectServerRepo, logRepo, executeTaskUseCase, unitRepo, serverRepo, worktreeServiceFactory, transportFactory, windowRepo, respawnService: windowRespawnService, taskRestoreService, unitTypeLoader, sidekickLoader: sidekickPackageLoader, projectSecretRepo, originationService, taskTokenRepo, scopedAuthEnabled, taskTempFiles: wiring.taskTempFiles, threadConversations: wiring.threadConversations,
    destroyPrimaryTaskWindow: (taskId, windowName, serverName, target, reason, kill, onDestroyed) => {
      // Issue #28 third-party review, D-track fix 2 — see the identical
      // wiring on sessionsRoutes above for the rationale.
      const launchId = supervisorRegistry.resolveLaunchForExpiry(serverName, target);
      return destroyPrimaryTaskWindow(taskId, windowName, taskRepo, taskPaneEnvironmentService, reason, kill, () => {
        onDestroyed();
        supervisorRegistry.expireResolvedLaunch(launchId);
      });
    },
  });
  await app.register(threadChangeRoutes, { threadRepo, threadChanges: wiring.threadChanges });
  await app.register(threadNoteRoutes, { notes: wiring.threadNoteService });
  await app.register(windowsRoutes, {
    windowRepo, projectRepo, taskRepo, tmux: tmuxClient, muxDriverRegistry, serverRepo, transportFactory,
    respawnService: windowRespawnService, sleepService: windowSleepService,
    plainWindowFolder: (projectId, server, directory) =>
      plainWindowFolder(transportFactory.getFileOps(server), projectServerRepo.find(projectId, server.name)?.workingDirectory || null, directory),
    sessionStrategyFactory, sessionCaptureService, supervisorRegistry,
    windowActivityStatusService, notificationBus, resourceGuard, harnessPrefix, invalidateSessionCache,
    uiToken: wiring.uiToken, buildSecondaryWindowEnv, serverIsolationMutex,
    destroyPrimaryTaskWindow: (taskId, windowName, serverName, target, reason, kill, onDestroyed) => {
      const launchId = supervisorRegistry.resolveLaunchForExpiry(serverName, target);
      return destroyPrimaryTaskWindow(taskId, windowName, taskRepo, taskPaneEnvironmentService, reason, kill, () => {
        onDestroyed();
        supervisorRegistry.expireResolvedLaunch(launchId);
      });
    },
  });
  await app.register(windowAttachmentRoutes, {
    attachmentService: new WindowAttachmentService(windowRepo, serverRepo, transportFactory, wiring.headlessConversations),
  });
  const searchLocations = new RememberedLocations(new StartLocationPolicy({ serverRepo, projectServerRepo, transportFactory, worktreeServiceFactory }));
  await app.register(windowFileRoutes, { windowRepo, folders: { ...wiring.windowFolderDeps, locations: searchLocations }, searchService: fileSearchService });
  await app.register(wikiRoutes, { wiki: wiring.wiki });
  await app.register(workflowsRoutes, { loader: workflowLoader });
  await app.register(profilesRoutes, { service: new ExecutionProfileService(wiring.executionProfileRepo) });
  await app.register(actionRoutes, { actionService: wiring.actionService });
  // Settles what the last run left unfinished; not awaited, so that the wiki never delays the start. It does not throw.
  void wiring.wiki.init();
  await app.register(heldAnswerRoutes, { heldAnswerService: wiring.heldAnswers });
  await app.register(waitingItemRoutes, { waitingItems: wiring.waitingItems });
  await app.register(providersRoutes, { providerRepo: wiring.providerRepo });
  const renderSkillPromptUseCase = new RenderSkillPromptUseCase(
    taskRepo,
    projectRepo,
    unitRepo,
    projectServerRepo,
    sidekickPackageLoader,
    serverRepo,
    transportFactory,
    sidekickSyncService,
    unitTypeLoader,
  );

  await app.register(phasePromptsRoutes, { sidekickLoader: sidekickPackageLoader, renderSkillPromptUseCase, unitTypeLoader });
  await app.register(storageRoutes, { projectRepo, storageSettingsRepo, storageClient, storageStatusService, uploadCondition: storageUploadCondition });
  await app.register(resourceGuardRoutes, { settingsRepo: resourceGuardSettingsRepo, resourceGuard, serverRepo, transportFactory, muxDriverRegistry });
  await app.register(notificationRoutes, { pushSubRepo, pushService, vapidKeys, agentWatchRepo, windowRepo });
  await app.register(usageRoutes, { usageService });
  await app.register(webhookRoutes, {
    taskRepo,
    verifyToken: verifyWebhookToken,
    resolveServerName: (name) => serverAliasRepo.resolve(name),
    recordAgentActivity: (signal) => agentActivityMonitor.recordHookSignal(signal),
    recordInteractionSignal: (signal) => interactionMonitor.recordSignal(signal),
    releaseInteraction: (signal) => { interactionMonitor.releaseOnAgentProgress(signal); },
    recordSubagentSignal: async (serverName, paneId, sessionId) => {
      try {
        const resolved = await paneHandleResolver.resolveWindowByPaneHandle(serverName, asPaneHandle(paneId));
        if (!resolved || resolved.ordinal !== 1) return;
        const win = windowRepo.findById(resolved.windowId);
        if (win?.agentSessionId?.toLowerCase() !== sessionId.toLowerCase()) return;
        notificationBus.emit({ type: 'subagents:updated', payload: { windowId: win.id, sessionId: win.agentSessionId } });
      } catch (err) {
        app.log.warn(`Could not resolve subagent hook pane: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    misao: {
      recordClaudeSessionHook: (serverName, paneId, sessionId, configDir, timestamp, explicit, claudePid) => agentActivityMonitor.recordClaudeSessionHook(serverName, paneId, sessionId, configDir, timestamp, explicit, claudePid),
      // A hook is fire-and-forget: an unreachable daemon is answered like an unknown pane (200, nothing recorded).
      resolvePane: async (serverName, paneId) => {
        const srv = serverRepo.findByName(serverName);
        if (!srv || !wiring.misao.servers.hosts(srv)) return null;
        try {
          return await paneHandleResolver.resolveWindowByPaneHandle(serverName, asPaneHandle(paneId));
        } catch (err) {
          app.log.warn(`[misao] could not resolve hook pane ${paneId} on ${serverName}: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        }
      },
      recordAgentActivity: (serverName, tmuxTarget, event, sessionId, claudeConfigDir, paneOrdinal, explicit, hook) => agentActivityMonitor.recordResolvedHookSignal(serverName, tmuxTarget, event, sessionId, claudeConfigDir, paneOrdinal, explicit, hook),
    },
  });
  await app.register(agentSignalRoutes, { agentSignalService, verifyToken: verifyWebhookToken, auditLogService });
  await app.register(hooksRoutes, { notificationBus, verifyToken: verifyWebhookToken });
  const taskPromptVarsResolver = new TaskPromptVarsResolver(
    taskRepo,
    projectRepo,
    unitRepo,
    projectServerRepo,
    serverRepo,
    transportFactory,
    sidekickPackageLoader,
    sidekickSyncService,
  );
  await app.register(sidekicksRoutes, {
    sidekickService: sidekickPackageService,
    taskPromptVarsResolver,
    unitTypeLoader,
    detailCondition: sidekickDetailCondition,
    resolveAssignedSidekickNames: resolveAssignedSidekickNamesForTask,
    scopedAuthEnabled,
  });
  await app.register(sessionRoutes, { sessionService: wiring.sessions.service, handoff: wiring.sessions.handoff, adoption: wiring.sessions.adoption, forks: wiring.sessions.forks, transcript: wiring.sessions.transcript });
  await app.register(threadRoutes, {
    threadArchiveService,
    threadRepo,
    threadViews,
    sessionService: wiring.sessions.service,
    notificationBus,
    referenceRepo: wiring.threadReferenceRepo,
    projectRepo,
  });
  await app.register(workflowRunRoutes, { starter: wiring.workflowRunStarter });
  await app.register(automationRoutes, { service: wiring.automationService, preview: wiring.automationPreview, trial: wiring.automationTrial });
  await app.register(subagentRoutes, { sessionService: wiring.sessions.service, serverRepo, sourceProvider: transcriptSourceProvider });
  await app.register(sessionBrowseRoutes, {
    sessionService: wiring.sessions.service,
    searchService: fileSearchService,
    startFolders: new StartFolders({
      transportFactory, worktreeServiceFactory, assertServerReady: (name) => wiring.sessions.assertServerReady(name),
      locations: new StartLocationPolicy({ serverRepo, projectServerRepo, transportFactory, worktreeServiceFactory }),
    }),
  });
  await app.register(mcpRoutes, { protocol: wiring.mcp.protocol, keys: wiring.mcp.keys });
  await app.register(messagesRoutes, {
    messages: wiring.messages.service,
    paneHandleResolver,
    auditLogService,
    resolveServerName: (name) => serverAliasRepo.resolve(name),
  });
  // Before every `onClose` (they run last registered first, so the wiki's would come before one here): a held answer that
  // fails because of the stop is not returned, but sent at the next start.
  app.addHook('preClose', async () => {
    wiring.heldAnswers.stop();
    wiring.actionDelivery.stop();
  });
  app.addHook('onClose', async () => {
    wiring.messages.dispatcher.stop();
    // Before the conversations: what stopping them makes fail is not written on a step, nor on a fire.
    wiring.automationSchedule.close();
    wiring.automationIssueWatch.close();
    wiring.automationFires.close();
    wiring.stepExecution.close();
    wiring.waitingItemsWatcher.stop();
    await wiring.sessions.stop();
  });
  await app.register(inputCandidateRoutes, {
    service: wiring.inputCandidateService,
    resolver: wiring.inputCandidateResolver,
  });
  await app.register(supervisorsRoutes, { supervisorRegistry });
  await app.register(healthRoutes, { deployModeDetector, scopedAuthEnabled });
  await app.register(transcriptsRoutes, {
    sources: TRANSCRIPT_SOURCES,
    sourceProvider: transcriptSourceProvider,
    serverRepo,
    transcriptPaneService: new TranscriptPaneService(claudeTranscriptSource, muxDriverRegistry, serverRepo),
    windowSessionResolver,
    windowInputService: new WindowInputService(windowRepo, muxDriverRegistry, serverRepo, transportFactory),
    windowRepo,
    interactionMonitor,
    attachmentFoldersOfWindow: (windowId) => wiring.sessions.attachmentFolders.ofWindow(windowId),
    composeReferences: (text, windowId) => wiring.composeReferences(text, { windowId }),
    isNotice: (commandId) => wiring.sessions.service.isNoticeTurn(commandId),
  });
  await app.register(systemRoutes, { systemUpdateService, channelResolver, misaoService: wiring.misaoService });
  await app.register(generationRoutes, { gate: confirmationGate, cliWrapper: wiring.cliWrapperState });
  await app.register(agentUninstallRoutes, { serverRepo, agentInstaller, serverIsolationMutex, conversations: wiring.sessions.servers, hubId: wiring.sessions.hubId });
  await app.register(agentMisaoRoutes, {
    serverRepo,
    transportFactory,
    installer: wiring.misaoAgentInstaller,
    misaoServers: wiring.misao.servers,
    serverIsolationMutex,
    onInstalled: (srv) => {
      invalidateSessionCache(srv.name);
      notificationBus.emit({ type: 'sessions:updated', payload: { serverName: srv.name } });
    },
  });
  await app.register(browserRoutes, {
    browserSessionManager,
    serverRepo,
    browserGroupRepo,
    auditLogService,
    onTabOpened: (payload) => {
      notificationBus.emit({ type: 'browser:opened', payload });
    },
  });
  await app.register(devtoolsRoutes, {
    serverRepo,
    browserSessionManager,
    devtoolsToken,
    // A task token in compat mode reaches the route; only a caller that could open the socket itself gets a ticket for it.
    issueWsTicket: (principal) => (principal && isOperatorEquivalent(principal) ? wsTickets.issue(principal, 'devtools', DEVTOOLS_TICKET_TTL_MS) : null),
  });

  // ─── WebSocket ───

  await app.register(async (fastify) => {
    fastify.get('/ws', { websocket: true }, async (socket: WebSocket, request) => {
      const origin = request.headers.origin;
      if (origin && !allowedOrigins.includes(origin)) {
        socket.close(1008, 'Forbidden origin');
        return;
      }
      const wsUrl = new URL(request.url, 'http://localhost');
      const principal = admitWebSocket(socket, wsUrl, { verifyUiToken, clients: clientService, connections: clientConnections, tickets: wsTickets });
      if (!principal) return;

      const serverName = wsUrl.searchParams.get('server');
      const target = wsUrl.searchParams.get('target');
      const mode = wsUrl.searchParams.get('mode');
      const cols = parseInt(wsUrl.searchParams.get('cols') || '120', 10);
      const rows = parseInt(wsUrl.searchParams.get('rows') || '40', 10);

      if (mode === 'events') {
        handleNotificationStream(socket, notificationBus, (event) => visibleEvent(principal, taskRepo, windowRepo, event));
        return;
      }

      if (mode === 'session') {
        handleSessionStream(socket, wiring.sessions.events, wiring.sessions.requests, Number(wsUrl.searchParams.get('sessionId')));
        return;
      }

      if (mode === 'task-logs') {
        const taskId = parseInt(wsUrl.searchParams.get('taskId') || '0', 10);
        if (taskId) {
          handleTaskLogStream(socket, taskId, executeTaskUseCase, logRepo);
          return;
        }
      }

      if (mode === 'browser') {
        if (!serverName) {
          socket.send(JSON.stringify({ error: 'server parameter required' }));
          socket.close();
          return;
        }
        const srv = serverRepo.findByName(serverName);
        if (!srv) {
          socket.send(JSON.stringify({ error: 'Server not found' }));
          socket.close();
          return;
        }
        const rawGroupId = wsUrl.searchParams.get('group');
        const groupId = rawGroupId && /^[A-Za-z0-9_-]{1,64}$/.test(rawGroupId) ? rawGroupId : 'default';
        const rawTabId = wsUrl.searchParams.get('page');
        const tabId = rawTabId && /^[A-Za-z0-9_-]{1,64}$/.test(rawTabId) ? rawTabId : 't1';
        const resume = wsUrl.searchParams.get('resume') === '1';
        if (srv.type === 'agent') {
          proxyBrowserToAgent(socket, srv, 'browser', `page=${encodeURIComponent(tabId)}&group=${encodeURIComponent(groupId)}${resume ? '&resume=1' : ''}`);
          return;
        }
        const hubOrigin = `http://localhost:${port}`;
        handleBrowserConnection(socket, browserSessionManager, serverName, groupId, tabId, hubOrigin, resume);
        return;
      }

      if (mode === 'devtools') {
        if (!target) {
          socket.send(JSON.stringify({ error: 'target parameter required' }));
          socket.close();
          return;
        }
        if (serverName) {
          const srv = serverRepo.findByName(serverName);
          if (srv?.type === 'agent') {
            proxyBrowserToAgent(socket, srv, 'devtools', `target=${encodeURIComponent(target)}`);
            return;
          }
        }
        handleDevtoolsRelay(socket, target);
        return;
      }

      // ── Terminal mode: resolve ref from windowId → ref → target (fallback) ──
      const windowIdParam = wsUrl.searchParams.get('windowId');
      const refParam = wsUrl.searchParams.get('ref');
      const paneParam = wsUrl.searchParams.get('pane');

      const resolvedOrdinal = terminalPaneOrdinal(paneParam, target) as PaneOrdinal;
      let resolved: Awaited<ReturnType<typeof resolveTerminalTarget>>;
      try {
        resolved = await resolveTerminalTarget(
          { serverName, windowId: windowIdParam, ref: refParam, target },
          { serverRepo, windowRepo, probe: rawTargetProbeOf(muxDriverRegistry) },
        );
      } catch (err) {
        if (err instanceof MuxDriverUnavailableError) {
          socket.send(JSON.stringify({ error: `${err.message}; connect by windowId or ref` }));
          socket.close();
          return;
        }
        if (!(err instanceof AmbiguousWindowKindError)) throw err;
        socket.send(JSON.stringify({ error: 'The target names a window in more than one mux; connect by windowId or ref' }));
        socket.close();
        return;
      }
      // Closed (revoked, or gone) while the target was being resolved: attaching now would leave a terminal nobody closes.
      if (socket.readyState !== socket.OPEN) return;
      if (resolved === 'window_not_found') {
        socket.close(TERMINAL_CLOSE.windowNotFound.code, TERMINAL_CLOSE.windowNotFound.reason);
        return;
      }
      if (!resolved) {
        socket.send(JSON.stringify({ error: 'Invalid server or target' }));
        socket.close();
        return;
      }

      handleTerminalConnection(socket, resolved.server, resolved.ref, resolvedOrdinal, cols, rows, muxDriverRegistry, undefined, () => confirmationGate.terminalRefusal(),
        wsUrl.searchParams.get('frames') === 'split' ? 'split' : 'mixed');
    });
  });

  // ─── Supervisor WebSocket (tui-supervisor outbound connections) ───

  await app.register(async (fastify) => {
    fastify.get('/ws/supervisor', { websocket: true }, (socket: WebSocket, request) => {
      if (!verifyWebhookToken(request.headers.authorization)) {
        socket.close(1008, 'Unauthorized');
        return;
      }
      handleSupervisorConnection(socket, supervisorRegistry, (name) => serverAliasRepo.resolve(name));
    });
  });

  // ─── Static files (production build) ───

  const publicDir = path.join(resolveRoot(), 'public');
  if (fs.existsSync(publicDir)) {
    await app.register(fastifyStatic, { root: publicDir, wildcard: false });
    app.setNotFoundHandler((request, reply) => {
      const accepts = request.headers.accept ?? '';
      if (
        request.method !== 'GET' ||
        request.url.startsWith('/api') ||
        request.url.startsWith('/ws') ||
        request.url.startsWith('/devtools-fe') ||
        !accepts.includes('text/html')
      ) {
        reply.code(404).send({ error: 'Not Found' });
        return;
      }
      reply.sendFile('index.html');
    });
  }

  // ─── Task status → NotificationBus bridge ───

  executeTaskUseCase.events.on('log', (entry: { taskId: number; type: string; content: { status?: string; reason?: string } }) => {
    if (entry.type !== 'status_change' || !entry.content.status) return;
    const task = taskRepo.findById(entry.taskId);
    const waitNo = wiring.waitNumberOfTask(entry.taskId, entry.content.status);
    notificationBus.emit({
      type: 'task:status',
      payload: {
        taskId: entry.taskId,
        status: entry.content.status,
        title: task?.title,
        projectId: task?.projectId,
        // Notification-only statuses (e.g. worker_launch_failed, #639) carry a short reason code (not shown in the
        // UI; the sentence comes from the frontend i18n); real status transitions have none and the field stays absent.
        ...(entry.content.reason ? { reason: entry.content.reason } : {}),
        ...(waitNo !== undefined && { waitNo }),
      },
    });
  });

  // ─── Phase completion → NotificationBus bridge ───
  // PhaseLoopRunner がフェーズ完了時に出す phase_completed ログをライフサイクル
  // イベントとして中継する。購読側（push 通知・将来のフェーズ完了フック等）は
  // NotificationBus 側にぶら下げる。
  executeTaskUseCase.events.on('log', (entry: {
    taskId: number;
    unitId: number;
    type: string;
    content: { type?: string; phase?: string; summary?: Record<string, unknown> | null };
  }) => {
    if (entry.type !== 'command' || entry.content.type !== 'phase_completed' || !entry.content.phase) return;
    notificationBus.emit({
      type: 'phase:completed',
      payload: {
        taskId: entry.taskId,
        unitId: entry.unitId,
        phase: entry.content.phase,
        summary: entry.content.summary ?? null,
      },
    });
  });

  // ─── Shutdown cleanup (must register before listen) ───

  const tmuxHookManager = new TmuxHookManager(transportFactory, port, webhookToken);
  const agentEventStreams: AgentEventStream[] = [];

  agentActivityMonitor.start();
  app.addHook('onClose', async () => {
    // stopAll() first: playwright's own SIGTERM/SIGINT/SIGHUP handlers are disabled
    // (see BrowserSession.ts), so a Chromium session must be closed here before the
    // 8s hard cap in main.ts's graceful shutdown can starve it in favor of later steps.
    await browserSessionManager.stopAll();
    agentActivityMonitor.stop();
    const localServers = serverRepo.findAll().filter((s) => s.type === 'local');
    await tmuxHookManager.uninstallAll(localServers);
    misaoObservers.stopLocal();
    for (const srv of localServers) await wiring.misao.driver.uninstallChangeHooks(srv);
    wiring.misao.servers.closeAgentNodes();
    wiring.misao.connection.close();
    for (const stream of agentEventStreams) stream.stop();
    notificationBus.destroy();
    await wiring.wiki.close();
  });

  return { tmuxHookManager, agentEventStreams, misaoPaneStates };
}
