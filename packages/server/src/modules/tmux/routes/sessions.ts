import { describeUnavailable } from '../RoutingMuxClient';
import type { IFileOps } from '../../../shared/fs/fileOps';
import { resolveStartDirectory, type StartDirectory } from '../../../shared/os/startDirectory';
import { tmuxErrorReason, tmuxFailureReason } from '../tmuxFailureReason';
import { misaoFailureReason } from '../misao/misaoFailureReason';
import { directionBody, nameBody, titleBody, keysBody, paneBody, refBody, workspaceRenameBody } from './actionBodies';
import { persistRenamedWindowLabel, refuseWindowRename, renamedWindowUpdate } from '../windowIdentity';
import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { resourceCheckBody, type ResourceGuard, type ResourceUnavailable } from '../../servers/resources/ResourceGuard';
import type { IServerRepository, ServerConfig } from '../../servers/Server';
import type { ExecResult } from '../../servers/transport/ServerTransport';
import type { TmuxClient, TmuxSession } from '../TmuxClient';
import { uiTokenEnvForServer } from '../../../shared/auth/uiTokenEnv';
import type { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { isPrimaryTaskWindow } from '../../windows/SqliteWindowRepository';
import type { NotificationBus } from '../../notifications/NotificationBus';
import { resolveKillOutcome, type KillOutcome } from '../killOutcome';
import { killTmuxSession } from '../killTmuxSession';
import { windowNameFromTarget } from '../windowNameFromTarget';
import type { KeyedMutex } from '../../../shared/keyedMutex';
import { formatMuxRef, parseMuxRef, muxRefFromTmuxTarget, tmuxTargetFromMuxRef, asPaneHandle, type MuxDriverKind, type MuxRef, type MuxUnavailableKind, type PaneOrdinal } from '@azito/shared';
import { resolveRefForServer, resolvePaneHandle, closePaneInWindow, resolvePaneAddEnv, killWindowCore, execResultError, type KillWindowDeps } from '../../windows/windowPaneOps';
import type { MuxDriverRegistry } from '../MuxDriverRegistry';
import type { IMuxClient, PaneProgram } from '../IMuxClient';
import { WindowExistsError } from '../WindowExistsError';
import { MuxDriverUnavailableError, MUX_BINARY_MISSING, isMissingBinaryError, isMissingBinaryResult } from '../MuxCapabilityError';
import { AgentUnreachableError } from '../../servers/transport/AgentUnreachableError';
import { HostProfileError } from '../../../shared/os/hostProfile';
import { muxWindowTarget } from '../muxWindowTarget';
import { serverSupportsMux } from '../../servers/muxKinds';
import { createSessionBody, createSessionWindowBody, createMuxWindowBody, createWorkspaceBody, parseStrictBody } from './createBodies';
import { registerRoute } from '../../../shared/http/registerRoute';
import { FolderBeingRemovedError } from '../../../shared/folderBeingRemoved';

/** Generic route failure -> 500; an unreachable agent is rethrown so the app error handler answers 503. */
function replyRouteError(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof AgentUnreachableError) throw err;
  return reply.status(500).send({ error: (err as Error).message });
}

// ─── Types ───

const LAUNCH_NOT_SUPPORTED = { error: 'launch_not_supported', message: "This host types the agent command into the new window's shell: create the window, then launch the agent in it." };

/** What the Add Window form asks a new window to start (a Windows host starts it as the window's first pane). */
export interface NewWindowLaunchRequest {
  command: string;
  workerType: string | null;
  workingDirectory: string | null;
}

export interface PlannedNewWindowProgram {
  program: PaneProgram;
  /** The session id the agent was given at launch, to record on the window's row. */
  agentSessionId: string | null;
}

/** Reads the `launch` of a create-window body: undefined when absent, null when it is not `{ command: string, ... }`. */
function parseNewWindowLaunch(body: unknown): NewWindowLaunchRequest | undefined | null {
  if (body === undefined) return undefined;
  if (typeof body !== 'object' || body === null) return null;
  const { command, workerType, workingDirectory } = body as Record<string, unknown>;
  if (typeof command !== 'string' || command.trim() === '') return null;
  if (workerType !== undefined && workerType !== null && typeof workerType !== 'string') return null;
  if (workingDirectory !== undefined && workingDirectory !== null && typeof workingDirectory !== 'string') return null;
  return { command, workerType: workerType ?? null, workingDirectory: workingDirectory || null };
}

export interface SessionsRouteOptions {
  serverRepo: IServerRepository;
  tmux: TmuxClient;
  uiToken: string;
  muxDriverRegistry?: MuxDriverRegistry;
  /**
   * Plans the program a new window starts with, for a host that starts a worker as a program (Windows, #371): null for a host that
   * types the command into a shell instead. A plain callback (like `destroyPrimaryTaskWindow`): the session strategies and the host's
   * file operations belong to upper layers `tmux` must not import.
   */
  planNewWindowProgram?: (server: ServerConfig, request: NewWindowLaunchRequest) => Promise<PlannedNewWindowProgram | null>;
  /** The files of a server's host, to look at the folder a new window is asked to start in. A callback as above. */
  hostFiles?: (server: ServerConfig) => IFileOps;
  windowRepo?: SqliteWindowRepository;
  notificationBus?: NotificationBus;
  resourceGuard?: ResourceGuard;
  /** Whether Windows refuses to run misao on the server (an application control setting): asked only of a refusal. */
  appControlBlocksMisao?: AppControlProbe;
  /**
   * Issue #28 third-party review finding: kill-window here must revoke a
   * task-owned window's token generation the same way the task-execution
   * rollback paths do (see
   * TaskPaneEnvironmentService.revokeForDestroyedWindow's doc comment) —
   * this is the generic tmux-kill route (terminal UI "close window",
   * ProjectSettings, etc.), so it has no other reason to know a window
   * belongs to a task without this. A plain callback, not a
   * `TaskPaneEnvironmentService`/`TaskWindowDestruction` import, because
   * `tmux` is a base-layer module (.dependency-cruiser.cjs's
   * `base-tmux-limited-upward` rule) and must not depend on `tasks` (an
   * upper-layer module) — buildServer.ts (the composition root) closes over
   * `destroyPrimaryTaskWindow` (modules/tasks/execution/
   * TaskWindowDestruction.ts) and passes just this function.
   *
   * Second-round finding: the kill itself must run INSIDE the same per-task
   * lock the revoke does (`runExclusiveForTask`, via
   * `destroyPrimaryTaskWindow`) — a plain "kill here, then fire a
   * synchronous revoke callback" left a gap between kill success and revoke
   * where a concurrent respawn could issue and persist a newer generation,
   * which the revoke (a blanket revoke-all-for-task) would then wrongly take
   * out. `kill` and `onDestroyed` are supplied per call site (the actual
   * tmux kill call and `windows` table row cleanup differ per route); the
   * callback resolves once the whole locked sequence has settled, so the
   * caller waits for it before building its HTTP reply.
   *
   * Call sites below gate this with `isPrimaryTaskWindow(win)` (Issue #28
   * third-party review finding — multi-window token rotation collision): a
   * task's token generation is bound one-to-one to its PRIMARY worker
   * window, so destroying a secondary window (added via
   * `POST /api/tasks/:id/windows`) must never revoke it — that would 401 the
   * still-live primary pane. See isPrimaryTaskWindow's doc comment
   * (windows/Window.ts) for the shared judgment.
   */
  destroyPrimaryTaskWindow?: (
    taskId: number,
    windowName: string,
    /**
     * Issue #28 third-party review, second round: `serverName`/`target`
     * (the same tmux target the killed window registered its supervisor
     * connection under, if any) are passed through so buildServer.ts's
     * wiring — the only place with a `SupervisorRegistry` in scope — can
     * also expire that launch (`SupervisorRegistry.resolveLaunchForExpiry`/
     * `expireResolvedLaunch`) as part of the same destroy, alongside the
     * task-token revoke. Neither
     * `TaskWindowDestruction.destroyPrimaryTaskWindow` (the underlying
     * function) nor this route needs to know about supervisors at all —
     * this is pure pass-through.
     */
    serverName: string,
    target: string,
    reason: string,
    kill: () => Promise<ExecResult>,
    onDestroyed: () => void,
  ) => Promise<KillOutcome>;

  /**
   * Session-wide sibling of {@link destroyPrimaryTaskWindow} (Issue #28
   * third-party review, D-track fix 1) — used by `DELETE
   * /api/servers/:name/sessions/:session` instead of calling `kill` +
   * looping `destroyPrimaryTaskWindow` per window. A whole-session kill can
   * tear down several tasks' primary windows in ONE tmux call, so the kill
   * itself must be serialized against ALL of those tasks' rotation locks at
   * once (`runExclusiveForTasks`, via
   * `TaskWindowDestruction.destroyPrimaryTaskWindowsForSessionKill`) — never
   * against just one, and never outside any lock at all. See that
   * function's doc comment for the race this closes (a concurrent respawn
   * landing a new window generation between this route's pre-kill window
   * listing and the actual `killSession` call, which the session kill then
   * destroys right along with everything else — a per-window-after-the-fact
   * lock can no longer tell that new generation was destroyed too, and
   * leaves its token valid forever).
   *
   * `resolveWindows` re-lists every PRIMARY task-owned window the session
   * CURRENTLY holds (secondary task windows and non-task windows are cleaned
   * up by the route directly — see the route body) — a callback, not a
   * pre-resolved array, because `destroyPrimaryTaskWindowsForSessionKill`
   * calls it again INSIDE the lock, right before the kill, to guard against
   * the pre-lock listing going stale while this call was queued behind an
   * in-flight rotation for one of the same tasks (see that function's doc
   * comment). Returns the `target`s of every window it actually
   * killed/revoked, via `handledTargets`, so the route's own cleanup of
   * secondary/non-task rows can skip them.
   */
  destroySessionWindows?: (
    resolveWindows: () => Array<{ taskId: number; windowName: string; target: string; onDestroyed: () => void }>,
    serverName: string,
    reason: string,
    killSession: () => Promise<ExecResult>,
  ) => Promise<{ outcome: KillOutcome; handledTargets: Set<string> }>;

  /**
   * Issue #28 third-party review finding (manual "add pane" route leaking
   * session env into a secondary task-owned window): mirrors
   * `onTaskWindowDestroyed`'s reasoning for why this is a plain callback and
   * not a `TaskPaneEnvironmentService` import — `tmux` is a base-layer
   * module and must not depend on `tasks` (upper layer). Returns the SAME
   * masked-only env `TaskPaneEnvironmentService.buildEnvForSecondaryWindow`
   * produces for a secondary task window's own (re)creation; never issues
   * or touches a task token. Only called for a window whose `taskId` is
   * non-null and `isPrimaryTaskWindow(win)` is false — buildServer.ts wires
   * this to look up the task and call `buildEnvForSecondaryWindow` on it.
   */
  buildSecondaryWindowEnv: (taskId: number, server: ServerConfig) => Record<string, string>;

  /**
   * Issue #29 review (6th pass), Important finding 3: serializes the
   * session/window/pane creation handlers below (from re-fetching the server
   * row through evaluating `uiTokenEnvForServer` and issuing the tmux
   * create call) against the isolation_intent false->true transition's
   * check-through-commit span in `servers/routes.ts`, keyed by server name.
   * A shared instance (the SAME object both route files receive — wired once
   * in buildServer.ts), not a locally-created fallback: two independent
   * mutex instances would each serialize their own route file against
   * itself but never against the other, leaving the original race open.
   * Required, matching windowRepo above — an unwired dependency here must
   * fail to compile/start rather than silently reopen the race.
   */
  serverIsolationMutex: KeyedMutex;
}

// ─── Helpers ───

/**
 * The `kind` a workspace route was asked for (body or query): undefined when omitted (the driver then uses the
 * server's default mux), null when it is not a mux the server can host (the route answers 400).
 */
function requestedMuxKind(value: unknown, srv: ServerConfig): MuxDriverKind | undefined | null {
  if (value === undefined || value === '') return undefined;
  if (value !== 'tmux' && value !== 'misao') return null;
  return serverSupportsMux(srv, value) ? value : null;
}

/**
 * The mux kind a create request asks for. `undefined` = not given (the server's default mux applies). Only an absent
 * `kind` means "not given": an empty string is a 400. The kind that will run the call (the given one, else the
 * server's default) must be usable now, or the answer is a 409 with the reason.
 */
type AppControlProbe = (server: ServerConfig) => Promise<boolean>;

type CreationKind =
  | { ok: true; kind: MuxDriverKind | undefined }
  | { ok: false; status: 400 | 409; body: { error: string; kind?: MuxDriverKind; reason?: string; created?: false } };

function unavailableBody(kind: MuxDriverKind, reason: string): { error: string; kind: MuxDriverKind; reason: string } {
  return { error: 'mux_kind_unavailable', kind, reason };
}

/**
 * Why the kind cannot be used, asked for a reason that may be told: that Windows refuses to run misao is often known only by
 * asking, as a daemon that does not answer says the same whatever stopped it.
 */
async function refusalReason(kind: MuxDriverKind, reason: string, srv: ServerConfig, appControlBlocksMisao: AppControlProbe | undefined): Promise<string> {
  if (kind !== 'misao' || reason !== 'daemon_unreachable' || !appControlBlocksMisao) return reason;
  try {
    return await appControlBlocksMisao(srv) ? 'app_control_blocked' : reason;
  } catch (err) {
    console.warn(`[sessions] whether Windows refuses to run misao on ${srv.name} could not be told: ${err instanceof Error ? err.message : String(err)}`);
    return reason;
  }
}

async function creationMuxKind(value: unknown, srv: ServerConfig, registry: MuxDriverRegistry | undefined, appControlBlocksMisao: AppControlProbe | undefined): Promise<CreationKind> {
  if (value !== undefined && value !== 'tmux' && value !== 'misao') return { ok: false, status: 400, body: { error: 'Invalid kind' } };
  const effectiveKind: MuxDriverKind = value ?? srv.defaultMux;
  const availability = registry?.availabilityFor(effectiveKind, srv);
  if (availability && !availability.available) {
    const reason = await refusalReason(effectiveKind, availability.reason, srv, appControlBlocksMisao);
    // Refused before anything was asked of the mux: the screen need not wonder whether a window was made.
    return { ok: false, status: 409, body: { ...unavailableBody(effectiveKind, reason), created: false } };
  }
  return { ok: true as const, kind: value };
}

/**
 * How a failed create call is answered. A driver that cannot serve the call (daemon lost mid-call) or a mux binary
 * that is not installed is a 409 `mux_kind_unavailable` with the reason; anything else is a 500 that names only the
 * failure class (fixed wording, never the text it was read from): tmux's output and arguments can carry the pane
 * environment (tokens), and a misao error answers a request that carried that environment, so neither is passed on.
 */
function createFailure(kind: MuxDriverKind, err: unknown, operation: string): { status: 409 | 500; body: Record<string, unknown> } {
  if (err instanceof MuxDriverUnavailableError) return { status: 409, body: unavailableBody(err.kind, err.reason) };
  if (kind === 'tmux' && isMissingBinaryError(err)) return { status: 409, body: unavailableBody(kind, MUX_BINARY_MISSING) };
  return { status: 500, body: { error: `${operation} failed: ${kind === 'misao' ? misaoFailureReason(err) : tmuxErrorReason(err)}` } };
}

/** An agent/ssh transport resolves with a non-zero ExecResult instead of throwing when the remote mux fails. */
// A missing tmux on an agent server stays a 500: the agent turns a spawn ENOENT into code 1 with an empty stderr
// (agent/routes.ts), so there is nothing here to tell it from another failure. An SSH server's code 127 is recognised.
function createResultFailure(kind: MuxDriverKind, result: ExecResult, operation: string): { status: 409 | 500; body: Record<string, unknown> } {
  if (kind === 'tmux' && isMissingBinaryResult(result)) return { status: 409, body: unavailableBody(kind, MUX_BINARY_MISSING) };
  return { status: 500, body: { error: `${operation} failed: ${kind === 'misao' ? misaoFailureReason({ message: `${result.stderr}\n${result.stdout}` }) : tmuxFailureReason(`${result.stderr}\n${result.stdout}`, result.code)}` } };
}

/** A legacy create route's reason: a host / driver refusal names its own fixed code, anything else only its failure class. */
function legacyCreateReason(err: unknown): string {
  if (err instanceof HostProfileError) return err.code;
  if (err instanceof MuxDriverUnavailableError) return err.reason;
  return tmuxErrorReason(err);
}

function replyCreateError(reply: FastifyReply, kind: MuxDriverKind, err: unknown, operation: string): FastifyReply {
  // An operation this host's OS does not support is answered by the error mapper (501 with the reason), not as a failed create.
  if (err instanceof AgentUnreachableError || err instanceof HostProfileError || err instanceof FolderBeingRemovedError) throw err;
  const failure = createFailure(kind, err, operation);
  return reply.status(failure.status).send(failure.body);
}

// ─── Session cache (30 s TTL) ───

/** A listed session, stamped with the mux it lives in (a tmux and a misao session can share a name). */
type ListedSession = TmuxSession & { kind: MuxDriverKind };

/** One merged listing: the sessions of every mux the server could list, and the muxes it could not. */
interface SessionCacheEntry { data: ListedSession[]; unavailable: MuxUnavailableKind[]; ts: number }
const sessionCache = new Map<string, SessionCacheEntry>();
const SESSION_CACHE_TTL = 30000;

export function invalidateSessionCache(serverName: string): void {
  sessionCache.delete(serverName);
}

// ─── Linked-session GC throttle (60 s per server) ───

const lastGcRun = new Map<string, number>();
const GC_INTERVAL = 60000;

// ─── Helpers (enrichment) ───

function enrichSessions(sessions: ListedSession[], serverName: string, windowRepo?: SqliteWindowRepository) {
  return sessions.map(session => ({
    ...session,
    windows: session.windows.map(win => {
      const ref: MuxRef = win.ref ?? { kind: 'tmux', workspace: session.name, window: win.name };
      const dbWin = windowRepo?.findByServerAndRef(serverName, ref);
      return { ...win, ref: formatMuxRef(ref), windowId: dbWin?.id ?? null };
    }),
  }));
}


// ─── Plugin ───

const sessionsRoutes: FastifyPluginCallback<SessionsRouteOptions> = (fastify, opts, done) => {
  const { serverRepo, tmux, serverIsolationMutex } = opts;

  // Invalidate the hub-side cache AND push a sessions:updated notification, so clients
  // refresh immediately after a hub-initiated mutation. Remote (ssh/agent) servers have
  // no reliable tmux-hook path back to the hub, so relying on hooks alone leaves the UI
  // stale for up to SESSION_CACHE_TTL.
  /** The program a new window starts with: undefined without a `launch`, `'unsupported'` for a host that types the command into a shell. */
  async function planLaunch(launch: NewWindowLaunchRequest | undefined, server: ServerConfig): Promise<PlannedNewWindowProgram | 'unsupported' | undefined> {
    if (launch === undefined) return undefined;
    if (!opts.planNewWindowProgram) throw new Error('planNewWindowProgram is not wired');
    return (await opts.planNewWindowProgram(server, launch)) ?? 'unsupported';
  }

  /** The folder of a new window: `cwd`, or the `launch`'s own where the program is the window's first pane. They are one folder. */
  async function planStartDirectory(server: ServerConfig, cwd: string | undefined, launch: NewWindowLaunchRequest | undefined): Promise<StartDirectory | { ok: true; directory: undefined }> {
    if (cwd && launch && launch.workingDirectory !== cwd) return { ok: false, reason: 'cwd and launch.workingDirectory must name the same folder' };
    const asked = launch?.workingDirectory ?? cwd;
    if (!asked) return { ok: true, directory: undefined };
    if (!opts.hostFiles) throw new Error('hostFiles is not wired');
    return resolveStartDirectory(opts.hostFiles(server), asked);
  }

  function notifySessionsChanged(serverName: string): void {
    sessionCache.delete(serverName);
    opts.notificationBus?.emit({ type: 'sessions:updated', payload: { serverName } });
  }

  // ── GET /api/servers/:name/sessions ──
  // The sessions of every mux the server can use, each stamped with its `kind`. `?detail=1` answers
  // `{ sessions, unavailable }` instead of the bare array: `unavailable` lists the muxes that could not be listed
  // (the rest are still returned). A server that can use tmux only is listed exactly as before (tmux, then the
  // linked-session GC); only the `kind` stamp is added.
  registerRoute(fastify, 'GET /api/servers/:name/sessions',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const detail = request.query.detail === '1';
      const respond = (entry: Pick<SessionCacheEntry, 'data' | 'unavailable'>, noneListed = false) => {
        const sessions = enrichSessions(entry.data, request.params.name, opts.windowRepo);
        return detail ? { sessions, unavailable: entry.unavailable, listedKinds: noneListed ? [] : kinds.filter((kind) => !entry.unavailable.some((item) => item.kind === kind)) } : sessions;
      };

      const registry = opts.muxDriverRegistry;
      const kinds: MuxDriverKind[] = registry ? registry.supportedKinds(srv) : ['tmux'];
      const tmuxOnly = kinds.length === 1 && kinds[0] === 'tmux';
      // Resolved before the cache is read so a lost daemon is a 503 (global handler), not a stale 200 list.
      let routing;
      try {
        routing = registry && !tmuxOnly ? registry.resolve(srv) : undefined;
      } catch (err) {
        if (!detail || !(err instanceof MuxDriverUnavailableError)) throw err;
        return respond({ data: [], unavailable: [{ kind: srv.defaultMux, reason: err.reason, detail: err.message }] }, true);
      }

      const cached = sessionCache.get(request.params.name);
      if (cached && Date.now() - cached.ts < SESSION_CACHE_TTL) return respond(cached);

      try {
        let entry: SessionCacheEntry;
        if (routing) {
          const { workspaces, unavailable } = await routing.listWorkspacesDetailed(srv, detail);
          entry = { data: workspaces, unavailable, ts: Date.now() };
        } else {
          const sessions = await tmux.listSessions(srv);
          entry = { data: sessions.map((s) => ({ ...s, kind: 'tmux' as const })), unavailable: [], ts: Date.now() };
        }
        if (!(detail && entry.unavailable.length > 0 && entry.data.length === 0)) sessionCache.set(request.params.name, entry);

        // Linked-session GC is tmux work: only while tmux answered this listing.
        const tmuxListed = kinds.includes('tmux') && !entry.unavailable.some((u) => u.kind === 'tmux');
        const now = Date.now();
        const lastRun = lastGcRun.get(request.params.name) ?? 0;
        if (tmuxListed && now - lastRun > GC_INTERVAL) {
          lastGcRun.set(request.params.name, now);
          tmux.cleanupLinkedSessions(srv).then((n) => {
            if (n > 0) fastify.log.info(`GC: cleaned ${n} linked session(s) on ${request.params.name}`);
          }).catch(() => {});
        }

        return respond(entry);
      } catch (err: unknown) {
        if (detail && tmuxOnly) {
          return respond({ data: [], unavailable: [describeUnavailable('tmux', err)] });
        }
        return replyRouteError(reply, err);
      }
    },
  );

  /** The name-based routes below act on tmux sessions/windows: fine on any server that can host tmux, whatever its default mux. */
  function requireTmuxDriver(srv: ServerConfig, reply: any): boolean {
    if (!serverSupportsMux(srv, 'tmux')) {
      reply.status(409).send({ error: 'tmux_only_route' });
      return false;
    }
    return true;
  }

  // ── POST /api/servers/:name/sessions ──
  registerRoute(fastify, 'POST /api/servers/:name/sessions',
    async (request, reply) => {
      const parsedBody = parseStrictBody(createSessionBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { name, command, windowName: reqWindowName, force } = parsedBody.data;
      if (!name) return reply.status(400).send({ error: 'Session name required' });
      // Issue #29 review, Important finding 2: server fetch, the resource
      // check, and the tmux mutation now run in ONE span inside the
      // per-server-name lock, against a single freshly re-fetched server row
      // — not a `srv` resolved BEFORE queuing for the lock. A pre-lock
      // resourceGuard check let an in-flight isolation/connection transition
      // (host, agent token, ...) commit in the gap between that check and
      // the lock actually being acquired, so the check ran against a host
      // that was no longer the one the tmux call (inside the lock) actually
      // targeted. See serverIsolationMutex's doc comment on
      // SessionsRouteOptions.
      return serverIsolationMutex.withLock(request.params.name, async () => {
        const freshSrv = serverRepo.findByName(request.params.name);
        if (!freshSrv) return reply.status(404).send({ error: 'Server not found' });
        if (!requireTmuxDriver(freshSrv, reply)) return reply;
        let resourceSkipped: ResourceUnavailable | null = null;
        if (opts.resourceGuard && force !== true) {
          const status = await opts.resourceGuard.check(freshSrv);
          if (!status.ok)
            return reply.status(409).send({ error: 'insufficient_resources', resources: status });
          resourceSkipped = status.skipped;
        }
        try {
          // Manual, human-facing terminal session — intentionally uses
          // `uiTokenEnvForServer` (injects the operator UI token for a
          // non-isolated server), unlike task-owned session bootstrap in
          // `WindowRotation.ensureSessionWithLock`, which uses the
          // mask-only `isolationMaskForServer` (Issue #29 review, 11th
          // pass, Critical finding 1).
          const { result, windowName } = await tmux.createSession(freshSrv, name, { command, windowName: reqWindowName, extraEnv: uiTokenEnvForServer(opts.uiToken, freshSrv) });
          // Agent/SSH transports resolve with a non-zero code instead of throwing — surface it.
          if (result.code !== 0)
            return reply.status(500).send({ error: `new-session failed: ${tmuxFailureReason(`${result.stderr}\n${result.stdout}`, result.code)}` });
          notifySessionsChanged(request.params.name);
          return { ok: true as const, windowName, ...resourceCheckBody(resourceSkipped) };
        } catch (err: unknown) {
          if (err instanceof AgentUnreachableError) throw err;
          return reply.status(500).send({ error: `new-session failed: ${legacyCreateReason(err)}` });
        }
      });
    },
  );

  // ── POST /api/servers/:name/sessions/:session/windows ──
  registerRoute(fastify, 'POST /api/servers/:name/sessions/:session/windows',
    async (request, reply) => {
      const parsedBody = parseStrictBody(createSessionWindowBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { name: reqName, force } = parsedBody.data;
      // Issue #29 review, Important finding 2: see the identical comment on
      // POST /api/servers/:name/sessions above — the server fetch, the
      // resource check, and the tmux mutation all now run in ONE span
      // inside the lock.
      return serverIsolationMutex.withLock(request.params.name, async () => {
        const freshSrv = serverRepo.findByName(request.params.name);
        if (!freshSrv) return reply.status(404).send({ error: 'Server not found' });
        if (!requireTmuxDriver(freshSrv, reply)) return reply;
        let resourceSkipped: ResourceUnavailable | null = null;
        if (opts.resourceGuard && force !== true) {
          const status = await opts.resourceGuard.check(freshSrv);
          if (!status.ok)
            return reply.status(409).send({ error: 'insufficient_resources', resources: status });
          resourceSkipped = status.skipped;
        }
        try {
          // Manual, human-facing window creation — see the `uiTokenEnvForServer`
          // vs. `isolationMaskForServer` note on POST /api/servers/:name/sessions above.
          const { result, windowName } = await tmux.createWindow(freshSrv, request.params.session, reqName || undefined, { extraEnv: uiTokenEnvForServer(opts.uiToken, freshSrv) });
          if (result.code !== 0)
            return reply.status(500).send({ error: `new-window failed: ${tmuxFailureReason(`${result.stderr}\n${result.stdout}`, result.code)}` });
          notifySessionsChanged(request.params.name);
          const createdRef: MuxRef = { kind: 'tmux', workspace: request.params.session, window: windowName };
          return { ok: true as const, windowName, windowId: null, ref: formatMuxRef(createdRef), ...resourceCheckBody(resourceSkipped) };
        } catch (err: unknown) {
          if (err instanceof AgentUnreachableError) throw err;
          return reply.status(500).send({ error: `new-window failed: ${legacyCreateReason(err)}` });
        }
      });
    },
  );

  // ── POST /api/servers/:name/sessions/:session/windows/:window/panes ──
  registerRoute(fastify, 'POST /api/servers/:name/sessions/:session/windows/:window/panes',
    async (request, reply) => {
      reply.header('Deprecation', 'true');
      const parsedBody = parseStrictBody(directionBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const direction = parsedBody.data.direction || 'v';
      const target = `${request.params.session}:${request.params.window}`;
      try {
        // Issue #29 review, Important finding 2: identity resolution, the
        // primary-task-window classification (which decides the 409 below),
        // extraEnv resolution, and the actual splitPane call now ALL run in
        // ONE span inside the per-server-name lock, against a single freshly
        // re-fetched server row — never a `srv` resolved BEFORE queuing for
        // the lock. A pre-lock classification let an in-flight isolation/
        // connection transition commit in the gap before the lock was
        // actually acquired, so the classification/env decision ran against
        // a server row the tmux call (inside the lock) no longer targeted.
        // See serverIsolationMutex's doc comment on SessionsRouteOptions.
        return await serverIsolationMutex.withLock(request.params.name, async () => {
          const freshSrv = serverRepo.findByName(request.params.name);
          if (!freshSrv) return reply.status(404).send({ error: 'Server not found' });
          if (!requireTmuxDriver(freshSrv, reply)) return reply;

          // Resolve whether the target window belongs to a task BEFORE
          // splitting (Issue #28 third-party review finding: this generic
          // "add pane" route previously always split with no extraEnv at
          // all, so the new pane silently inherited whatever the tmux
          // SESSION's own environment happened to carry — a lingering
          // AZITO_UI_TOKEN on an older session grants the new pane
          // operator-level credentials it was never issued, and a
          // task-owned window's new pane never got AZITO_TASK_TOKEN).
          // Mirrors the identity-fallback lookup the kill-window route above
          // uses, since this route's `target` is likewise constructed from
          // URL params rather than resolved via tmux first.
          const resolvedRef = await tmux.resolveRef(freshSrv, target);
          const windowRow = resolvedRef
            ? opts.windowRepo?.findByServerAndRef(request.params.name, resolvedRef)
            : opts.windowRepo?.findByServerAndTarget(request.params.name, target);

          // 409 for a task's primary window, the task's masked env for a secondary one, the manual-window env otherwise.
          const paneEnv = resolvePaneAddEnv(windowRow, freshSrv, { uiToken: opts.uiToken, buildSecondaryWindowEnv: opts.buildSecondaryWindowEnv });
          if (!paneEnv.ok) return reply.status(paneEnv.status).send(paneEnv.body);

          await tmux.splitPane(freshSrv, target, direction as 'h' | 'v', paneEnv.extraEnv);
          notifySessionsChanged(request.params.name);
          return { ok: true as const };
        });
      } catch (err: unknown) {
        return replyRouteError(reply, err);
      }
    },
  );

  // ── DELETE /api/servers/:name/sessions/:session ──
  registerRoute(fastify, 'DELETE /api/servers/:name/sessions/:session',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      if (!requireTmuxDriver(srv, reply)) return reply;
      try {
        const { failure } = await killTmuxSession({
          tmux, windowRepo: opts.windowRepo, destroySessionWindows: opts.destroySessionWindows, notifySessionsChanged,
        }, srv, request.params.name, request.params.session);
        if (failure) return reply.status(500).send({ error: failure });
        return { ok: true as const };
      } catch (err: unknown) {
        return replyRouteError(reply, err);
      }
    },
  );

  // ── DELETE /api/servers/:name/windows/:target ──
  registerRoute(fastify, 'DELETE /api/servers/:name/windows/:target',
    async (request, reply) => {
      reply.header('Deprecation', 'true');
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      if (!requireTmuxDriver(srv, reply)) return reply;
      try {
        const target = decodeURIComponent(request.params.target);
        // Resolve identity before killing — once the window is gone, tmux can no longer tell us
        // its canonical name/index, and the sidebar's index-form target ("session:2") won't match
        // the name-form target ("session:win--xxxx") the DB row was stored under.
        const identity = await tmux.getWindowIdentity(srv, target);
        // Resolved before the DB cleanup below removes the row(s) — this is
        // the only chance to learn whether the window being destroyed
        // belonged to a task (Issue #28 third-party review finding: this
        // generic kill route must revoke that task's token generation the
        // same as the task-execution rollback paths, since a destroyed
        // window can never again be resumed onto).
        const resolvedRef = identity
          ? { kind: 'tmux' as const, workspace: identity.sessionName, window: identity.windowName }
          : null;
        const windowRow = resolvedRef
          ? opts.windowRepo?.findByServerAndRef(request.params.name, resolvedRef)
          : opts.windowRepo?.findByServerAndTarget(request.params.name, target);

        const cleanupWindowRows = () => {
          if (windowRow) {
            opts.windowRepo?.remove(windowRow.id);
          } else {
            opts.windowRepo?.removeByServerAndTarget(request.params.name, target);
          }
        };

        const windowName = identity ? identity.windowName : windowNameFromTarget(target);
        let outcome: KillOutcome;
        if (windowRow && windowRow.taskId !== null && isPrimaryTaskWindow(windowRow) && windowName && opts.destroyPrimaryTaskWindow) {
          // Task-owned primary window: the kill itself, the reread-gated
          // revoke, and the row cleanup all run inside ONE per-task lock
          // (Issue #28 third-party review, second round) — see
          // `destroyPrimaryTaskWindow`'s doc comment for the race this
          // closes vs. a concurrent respawn.
          outcome = await opts.destroyPrimaryTaskWindow(
            windowRow.taskId,
            windowName,
            request.params.name,
            // Issue #28 third-party review, D-track fix 2: pass the
            // CANONICAL `windows` table target (always `session:windowName`
            // — see windowNameFromTarget's doc comment), not the raw
            // (possibly index-form, e.g. "session:2") URL param. This is the
            // same form `wrapWithSupervisor`/`issueLaunch` register the
            // supervisor launch under, so buildServer.ts's launch-expiry
            // pass-through can actually find it.
            windowRow.tmuxTarget,
            'window_killed_via_sessions_route',
            () => tmux.closeWindow(srv, muxRefFromTmuxTarget(target)),
            cleanupWindowRows,
          );
        } else {
          // resolveKillOutcome normalizes local (throws on failure) vs agent
          // (resolves with a non-zero code) transports into one verdict —
          // see its doc comment.
          outcome = await resolveKillOutcome(tmux.closeWindow(srv, muxRefFromTmuxTarget(target)));
          if (outcome.success) cleanupWindowRows();
        }
        if (!outcome.success) {
          return reply.status(500).send({ error: `kill-window failed: ${outcome.result.stderr || outcome.result.stdout}` });
        }
        notifySessionsChanged(request.params.name);
        // Clients hold terminal tabs under both name-form and index-form targets;
        // return the resolved identity so they can close every matching tab.
        return { ok: true as const, identity };
      } catch (err: unknown) {
        return replyRouteError(reply, err);
      }
    },
  );

  // ── DELETE /api/servers/:name/panes/:target ──
  registerRoute(fastify, 'DELETE /api/servers/:name/panes/:target',
    async (request, reply) => {
      reply.header('Deprecation', 'true');
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      if (!requireTmuxDriver(srv, reply)) return reply;
      try {
        const target = decodeURIComponent(request.params.target);
        const result = await tmux.killPane(srv, target)
          .catch((err: Error) => ({ stdout: '', stderr: err.message, code: 1 }));
        if (result.code !== 0) {
          const output = `${result.stderr || ''}${result.stdout || ''}`;
          const alreadyGone = output.includes("can't find");
          if (!alreadyGone)
            return reply.status(500).send({ error: `kill-pane failed: ${result.stderr || result.stdout}` });
          // Already gone — fall through to DB cleanup below. Note: the window itself may still be
          // alive (only this pane was removed), so we do not resolve/clean up window identities here.
        }
        notifySessionsChanged(request.params.name);
        opts.windowRepo?.removeByServerAndTarget(request.params.name, target);
        return { ok: true as const };
      } catch (err: unknown) {
        return replyRouteError(reply, err);
      }
    },
  );

  // ── PUT /api/servers/:name/sessions/:session/rename ──
  registerRoute(fastify, 'PUT /api/servers/:name/sessions/:session/rename',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      if (!requireTmuxDriver(srv, reply)) return reply;
      const parsedBody = parseStrictBody(nameBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { name } = parsedBody.data;
      if (!name) return reply.status(400).send({ error: 'New name required' });
      try {
        await tmux.renameSession(srv, request.params.session, name);
        notifySessionsChanged(request.params.name);
        return { ok: true as const };
      } catch (err: unknown) {
        return replyRouteError(reply, err);
      }
    },
  );

  // ── PUT /api/servers/:name/windows/:target/rename ──
  registerRoute(fastify, 'PUT /api/servers/:name/windows/:target/rename',
    async (request, reply) => {
      reply.header('Deprecation', 'true');
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      if (!requireTmuxDriver(srv, reply)) return reply;
      const parsedBody = parseStrictBody(nameBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { name } = parsedBody.data;
      if (!name) return reply.status(400).send({ error: 'New name required' });
      const target = decodeURIComponent(request.params.target);
      const windowRow = opts.windowRepo?.findByServerAndTarget(request.params.name, target);
      try {
        const refusal = windowRow && refuseWindowRename(windowRow, name, (next) => opts.windowRepo!.findByServerAndTarget(request.params.name, next));
        if (refusal) return reply.status(refusal.status).send({ error: refusal.error });
        const result = await tmux.renameWindow(srv, target, name);
        const err = execResultError(result);
        if (err) return reply.status(err.status).send({ error: err.error });
        if (!persistRenamedWindowLabel(() => { if (windowRow) opts.windowRepo!.update(windowRow.id, renamedWindowUpdate(windowRow, name)); }, () => notifySessionsChanged(request.params.name), request.log, windowRow?.id)) {
          return reply.status(500).send({ error: 'Window renamed, but saving its label failed' });
        }
        notifySessionsChanged(request.params.name);
        opts.notificationBus?.emit({ type: 'window:renamed', payload: { serverName: request.params.name, target, newName: name, windowId: windowRow?.id, newTarget: windowRow && renamedWindowUpdate(windowRow, name).tmuxTarget } });
        return { ok: true as const };
      } catch (err: unknown) {
        return replyRouteError(reply, err);
      }
    },
  );

  // ── PUT /api/servers/:name/panes/:target/rename ──
  registerRoute(fastify, 'PUT /api/servers/:name/panes/:target/rename',
    async (request, reply) => {
      reply.header('Deprecation', 'true');
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      if (!requireTmuxDriver(srv, reply)) return reply;
      const parsedBody = parseStrictBody(titleBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { title } = parsedBody.data;
      if (!title) return reply.status(400).send({ error: 'New title required' });
      try {
        await tmux.renamePane(srv, decodeURIComponent(request.params.target), title);
        notifySessionsChanged(request.params.name);
        return { ok: true as const };
      } catch (err: unknown) {
        return replyRouteError(reply, err);
      }
    },
  );

  // ── GET /api/servers/:name/panes/:target/capture ──
  registerRoute(fastify, 'GET /api/servers/:name/panes/:target/capture',
    async (request, reply) => {
      reply.header('Deprecation', 'true');
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      if (!requireTmuxDriver(srv, reply)) return reply;

      const startLine = request.query.start != null ? parseInt(request.query.start, 10) : undefined;
      const endLine = request.query.end != null ? parseInt(request.query.end, 10) : undefined;
      const decodedTarget = decodeURIComponent(request.params.target);

      // Legacy: ?history=N
      if (startLine == null && endLine == null && request.query.history) {
        const h = parseInt(request.query.history, 10);
        try {
          const { stdout } = await tmux.captureScreen(srv, asPaneHandle(decodedTarget), -h, undefined);
          return { content: stdout };
        } catch (err: unknown) {
          return replyRouteError(reply, err);
        }
      }

      try {
        const { stdout } = await tmux.captureScreen(srv, asPaneHandle(decodedTarget), startLine, endLine);
        return { content: stdout };
      } catch (err: unknown) {
        return replyRouteError(reply, err);
      }
    },
  );

  // ── POST /api/servers/:name/panes/:target/send-keys ──
  registerRoute(fastify, 'POST /api/servers/:name/panes/:target/send-keys',
    async (request, reply) => {
      reply.header('Deprecation', 'true');
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      if (!requireTmuxDriver(srv, reply)) return reply;
      const parsedBody = parseStrictBody(keysBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { keys } = parsedBody.data;
      if (!keys || !Array.isArray(keys))
        return reply.status(400).send({ error: 'keys array required' });
      try {
        await tmux.sendKeysToHandle(srv, asPaneHandle(decodeURIComponent(request.params.target)), keys);
        return { ok: true as const };
      } catch (err: unknown) {
        return replyRouteError(reply, err);
      }
    },
  );

  // ── POST /api/servers/:name/panes/:target/zoom ──
  registerRoute(fastify, 'POST /api/servers/:name/panes/:target/zoom',
    async (request, reply) => {
      reply.header('Deprecation', 'true');
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      if (!requireTmuxDriver(srv, reply)) return reply;
      try {
        await tmux.zoomPane(srv, decodeURIComponent(request.params.target));
        return { ok: true as const };
      } catch (err: unknown) {
        return replyRouteError(reply, err);
      }
    },
  );

  // ── POST /api/servers/:name/panes/:target/unzoom ──
  registerRoute(fastify, 'POST /api/servers/:name/panes/:target/unzoom',
    async (request, reply) => {
      reply.header('Deprecation', 'true');
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      if (!requireTmuxDriver(srv, reply)) return reply;
      try {
        await tmux.unzoomPane(srv, decodeURIComponent(request.params.target));
        return { ok: true as const };
      } catch (err: unknown) {
        return replyRouteError(reply, err);
      }
    },
  );

  // ═══════════════════════════════════════════════════════════════════
  // Ref-based routes: /api/servers/:name/mux/windows/:ref/*
  // For unregistered windows (no DB row) and as a ref-first alternative.
  // When a registered window is targeted by ref, its DB row is also
  // operated on (kill deletes it, etc.).
  // ═══════════════════════════════════════════════════════════════════

  // ── POST /api/servers/:name/mux/windows/:ref/kill ──
  registerRoute(fastify, 'POST /api/servers/:name/mux/windows/:ref/kill',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const ref = resolveRefForServer(request.params.ref, srv);
      if (!opts.windowRepo) return reply.status(500).send({ error: 'windowRepo not configured' });
      const dbWindow = opts.windowRepo.findByServerAndRef(request.params.name, ref);
      const muxClient = opts.muxDriverRegistry?.resolve(srv) ?? tmux;
      const deps: KillWindowDeps = {
        muxClient,
        windowRepo: opts.windowRepo,
        destroyPrimaryTaskWindow: opts.destroyPrimaryTaskWindow,
        notifySessionsChanged,
      };
      return killWindowCore(deps, srv, ref, dbWindow);
    },
  );

  // ── PUT /api/servers/:name/mux/windows/:ref/rename ──
  registerRoute(fastify, 'PUT /api/servers/:name/mux/windows/:ref/rename',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const ref = resolveRefForServer(request.params.ref, srv);
      const parsedBody = parseStrictBody(nameBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { name } = parsedBody.data;
      if (!name) return reply.status(400).send({ error: 'New name required' });
      const windowRow = opts.windowRepo?.findByServerAndRef(request.params.name, ref);
      const muxClient = opts.muxDriverRegistry?.resolve(srv) ?? tmux;
      const refusal = windowRow && refuseWindowRename(windowRow, name, (target) => opts.windowRepo!.findByServerAndTarget(request.params.name, target));
      if (refusal) return reply.status(refusal.status).send({ error: refusal.error });
      const result = await muxClient.renameWindowByRef(srv, ref, name);
      const err = execResultError(result);
      if (err) return reply.status(err.status).send({ error: err.error });
      if (!persistRenamedWindowLabel(() => { if (windowRow) opts.windowRepo!.update(windowRow.id, renamedWindowUpdate(windowRow, name)); }, () => notifySessionsChanged(request.params.name), request.log, windowRow?.id)) {
        return reply.status(500).send({ error: 'Window renamed, but saving its label failed' });
      }
      notifySessionsChanged(request.params.name);
      opts.notificationBus?.emit({ type: 'window:renamed', payload: { serverName: request.params.name, target: muxWindowTarget(ref), newName: name, windowId: windowRow?.id, newTarget: windowRow && renamedWindowUpdate(windowRow, name).tmuxTarget } });
      return { ok: true as const };
    },
  );

  // ── POST /api/servers/:name/mux/windows/:ref/panes ──
  // The server row, the task-window classification and the env are resolved inside the per-server lock
  // (see serverIsolationMutex's doc comment), like the legacy add-pane route and `panes/open`.
  registerRoute(fastify, 'POST /api/servers/:name/mux/windows/:ref/panes',
    async (request, reply) => {
      return serverIsolationMutex.withLock(request.params.name, async () => {
        const freshSrv = serverRepo.findByName(request.params.name);
        if (!freshSrv) return reply.status(404).send({ error: 'Server not found' });
        const ref = resolveRefForServer(request.params.ref, freshSrv);
        const windowRow = opts.windowRepo?.findByServerAndRef(request.params.name, ref);

        const paneEnv = resolvePaneAddEnv(windowRow, freshSrv, { uiToken: opts.uiToken, buildSecondaryWindowEnv: opts.buildSecondaryWindowEnv });
        if (!paneEnv.ok) return reply.status(paneEnv.status).send(paneEnv.body);

        const parsedBody = parseStrictBody(paneBody, request.body);
        if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
        const body = parsedBody.data;
        const direction = (body.direction || 'v') as 'h' | 'v';
        const ordinal = (body.ordinal ?? 1) as PaneOrdinal;
        const muxClient = opts.muxDriverRegistry?.resolve(freshSrv) ?? tmux;
        const handle = await resolvePaneHandle(muxClient, freshSrv, ref, ordinal);
        const { result } = await muxClient.splitPaneByHandle(freshSrv, handle, direction, paneEnv.extraEnv);
        const err = execResultError(result);
        if (err) return reply.status(err.status).send({ error: err.error });
        notifySessionsChanged(request.params.name);
        return { ok: true as const };
      });
    },
  );

  // ── POST /api/servers/:name/mux/windows/:ref/panes/open ──
  // Opens a new shell pane in an existing window (misao: also the way back from an empty window).
  // It hands the pane a credential env, so — like the legacy add-pane route — the server row, the task-window
  // classification and the env are resolved inside the per-server lock (see serverIsolationMutex's doc comment).
  registerRoute(fastify, 'POST /api/servers/:name/mux/windows/:ref/panes/open',
    async (request, reply) => {
      const command = (request.body as { command?: string } | undefined)?.command;
      if (command !== undefined && (typeof command !== 'string' || command.trim() === '')) {
        return reply.status(400).send({ error: 'command must be a non-empty string' });
      }
      return serverIsolationMutex.withLock(request.params.name, async () => {
        const freshSrv = serverRepo.findByName(request.params.name);
        if (!freshSrv) return reply.status(404).send({ error: 'Server not found' });
        const ref = resolveRefForServer(request.params.ref, freshSrv);
        const windowRow = opts.windowRepo?.findByServerAndRef(request.params.name, ref);
        const paneEnv = resolvePaneAddEnv(windowRow, freshSrv, { uiToken: opts.uiToken, buildSecondaryWindowEnv: opts.buildSecondaryWindowEnv });
        if (!paneEnv.ok) return reply.status(paneEnv.status).send(paneEnv.body);
        // A registered window's panes carry its windowId / task labels (labelWindowPanes); a new pane must too.
        const labels = windowRow ? { windowId: windowRow.id, ...(windowRow.taskId !== null ? { taskId: windowRow.taskId } : {}) } : undefined;
        const muxClient = opts.muxDriverRegistry?.resolve(freshSrv) ?? tmux;
        await muxClient.openPaneInWindow(freshSrv, ref, { command, extraEnv: paneEnv.extraEnv, labels });
        notifySessionsChanged(request.params.name);
        return { ok: true as const };
      });
    },
  );

  // ── GET /api/servers/:name/mux/windows/:ref/panes/:ordinal/capture ──
  registerRoute(fastify, 'GET /api/servers/:name/mux/windows/:ref/panes/:ordinal/capture',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const ref = resolveRefForServer(request.params.ref, srv);
      const muxClient = opts.muxDriverRegistry?.resolve(srv) ?? tmux;
      const ordinal = parseInt(request.params.ordinal, 10) as PaneOrdinal;
      const handle = await resolvePaneHandle(muxClient, srv, ref, ordinal);
      const startLine = request.query.start != null ? parseInt(request.query.start, 10) : undefined;
      const endLine = request.query.end != null ? parseInt(request.query.end, 10) : undefined;
      if (startLine == null && endLine == null && request.query.history) {
        const h = parseInt(request.query.history, 10);
        const { stdout } = await muxClient.captureScreen(srv, handle, -h, undefined);
        return { content: stdout };
      }
      const { stdout } = await muxClient.captureScreen(srv, handle, startLine, endLine);
      return { content: stdout };
    },
  );

  // ── POST /api/servers/:name/mux/windows/:ref/panes/:ordinal/send-keys ──
  registerRoute(fastify, 'POST /api/servers/:name/mux/windows/:ref/panes/:ordinal/send-keys',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const ref = resolveRefForServer(request.params.ref, srv);
      const muxClient = opts.muxDriverRegistry?.resolve(srv) ?? tmux;
      const ordinal = parseInt(request.params.ordinal, 10) as PaneOrdinal;
      const handle = await resolvePaneHandle(muxClient, srv, ref, ordinal);
      const parsedBody = parseStrictBody(keysBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { keys } = parsedBody.data;
      if (!keys || !Array.isArray(keys))
        return reply.status(400).send({ error: 'keys array required' });
      await muxClient.sendKeysToHandle(srv, handle, keys);
      return { ok: true as const };
    },
  );

  // ── POST /api/servers/:name/mux/windows/:ref/panes/:ordinal/zoom ──
  registerRoute(fastify, 'POST /api/servers/:name/mux/windows/:ref/panes/:ordinal/zoom',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const ref = resolveRefForServer(request.params.ref, srv);
      const muxClient = opts.muxDriverRegistry?.resolve(srv) ?? tmux;
      const ordinal = parseInt(request.params.ordinal, 10) as PaneOrdinal;
      const handle = await resolvePaneHandle(muxClient, srv, ref, ordinal);
      const result = await muxClient.zoomPaneByHandle(srv, handle);
      const err = execResultError(result);
      if (err) return reply.status(err.status).send({ error: err.error });
      return { ok: true as const };
    },
  );

  // ── POST /api/servers/:name/mux/windows/:ref/panes/:ordinal/unzoom ──
  registerRoute(fastify, 'POST /api/servers/:name/mux/windows/:ref/panes/:ordinal/unzoom',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const ref = resolveRefForServer(request.params.ref, srv);
      const muxClient = opts.muxDriverRegistry?.resolve(srv) ?? tmux;
      const ordinal = parseInt(request.params.ordinal, 10) as PaneOrdinal;
      const handle = await resolvePaneHandle(muxClient, srv, ref, ordinal);
      const result = await muxClient.unzoomPaneByHandle(srv, handle);
      const err = execResultError(result);
      if (err) return reply.status(err.status).send({ error: err.error });
      return { ok: true as const };
    },
  );

  // ── PUT /api/servers/:name/mux/windows/:ref/panes/:ordinal/rename ──
  registerRoute(fastify, 'PUT /api/servers/:name/mux/windows/:ref/panes/:ordinal/rename',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const ref = resolveRefForServer(request.params.ref, srv);
      const muxClient = opts.muxDriverRegistry?.resolve(srv) ?? tmux;
      const ordinal = parseInt(request.params.ordinal, 10) as PaneOrdinal;
      const handle = await resolvePaneHandle(muxClient, srv, ref, ordinal);
      const parsedBody = parseStrictBody(nameBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { name } = parsedBody.data;
      if (!name) return reply.status(400).send({ error: 'New name required' });
      const result = await muxClient.setPaneTitle(srv, handle, name);
      const err = execResultError(result);
      if (err) return reply.status(err.status).send({ error: err.error });
      return { ok: true as const };
    },
  );

  // ── DELETE /api/servers/:name/mux/windows/:ref/panes/:ordinal ──
  registerRoute(fastify, 'DELETE /api/servers/:name/mux/windows/:ref/panes/:ordinal',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const ref = resolveRefForServer(request.params.ref, srv);
      const muxClient = opts.muxDriverRegistry?.resolve(srv) ?? tmux;
      const ordinal = parseInt(request.params.ordinal, 10) as PaneOrdinal;
      await closePaneInWindow(muxClient, srv, ref, { ordinal, handle: request.query.handle });
      notifySessionsChanged(request.params.name);
      return { ok: true as const };
    },
  );

  // ── POST /api/servers/:name/mux/focus ──
  registerRoute(fastify, 'POST /api/servers/:name/mux/focus',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const parsedBody = parseStrictBody(refBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { ref: refParam } = parsedBody.data;
      if (!refParam) return reply.status(400).send({ error: 'ref is required' });
      const ref = resolveRefForServer(refParam, srv);
      const muxClient = opts.muxDriverRegistry?.resolve(srv) ?? tmux;
      await muxClient.focusWindow(srv, ref);
      return { ok: true as const };
    },
  );

  // ═══════════════════════════════════════════════════════════════════
  // Driver-based workspace/window creation routes.
  // Work for ALL mux drivers via MuxDriverRegistry.
  // ═══════════════════════════════════════════════════════════════════

  // ── POST /api/servers/:name/mux/workspaces ──
  registerRoute(fastify, 'POST /api/servers/:name/mux/workspaces',
    async (request, reply) => {
      const parsedBody = parseStrictBody(createWorkspaceBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { name, windowName, force, kind: kindParam, cwd, launch: launchParam } = parsedBody.data;
      if (!name) return reply.status(400).send({ error: 'Workspace name required' });
      const launch = parseNewWindowLaunch(launchParam);
      if (launch === null) return reply.status(400).send({ error: 'launch must be { command: string, workerType?: string, workingDirectory?: string }' });
      return serverIsolationMutex.withLock(request.params.name, async () => {
        const freshSrv = serverRepo.findByName(request.params.name);
        if (!freshSrv) return reply.status(404).send({ error: 'Server not found' });
        const requested = await creationMuxKind(kindParam, freshSrv, opts.muxDriverRegistry, opts.appControlBlocksMisao);
        if (!requested.ok) return reply.status(requested.status).send(requested.body);
        const kind = requested.kind;
        const driver: IMuxClient = opts.muxDriverRegistry?.resolve(freshSrv) ?? tmux;
        let resourceSkipped: ResourceUnavailable | null = null;
        if (opts.resourceGuard && force !== true) {
          const status = await opts.resourceGuard.check(freshSrv);
          if (!status.ok)
            return reply.status(409).send({ error: 'insufficient_resources', resources: status });
          resourceSkipped = status.skipped;
        }
        try {
          const start = await planStartDirectory(freshSrv, cwd, launch);
          if (!start.ok) return reply.status(400).send({ error: start.reason });
          const planned = await planLaunch(launch, freshSrv);
          if (planned === 'unsupported') return reply.status(400).send(LAUNCH_NOT_SUPPORTED);
          const { ref, result, windowName: createdName } = await driver.openWorkspace(freshSrv, name, { ...(start.directory !== undefined && !planned ? { cwd: start.directory } : {}), windowName, extraEnv: uiTokenEnvForServer(opts.uiToken, freshSrv), ...(kind ? { kind } : {}), ...(planned ? { program: planned.program } : {}) });
          if (result.code !== 0) {
            const failure = createResultFailure(kind ?? freshSrv.defaultMux, result, 'create workspace');
            return reply.status(failure.status).send(failure.body);
          }
          notifySessionsChanged(request.params.name);
          // `target` is the canonical window target; `windowName` is the display name only (a misao ref.window is an id).
          return { ok: true as const, ref: formatMuxRef(ref), workspaceName: name, target: muxWindowTarget(ref), windowName: createdName ?? ref.window, ...(planned ? { agentSessionId: planned.agentSessionId } : {}), ...resourceCheckBody(resourceSkipped) };
        } catch (err: unknown) {
          if (err instanceof WindowExistsError) return reply.status(409).send({ error: 'window_exists', windowName: err.windowName });
          return replyCreateError(reply, kind ?? freshSrv.defaultMux, err, 'create workspace');
        }
      });
    },
  );

  // ── POST /api/servers/:name/mux/workspaces/:workspace/windows ──
  registerRoute(fastify, 'POST /api/servers/:name/mux/workspaces/:workspace/windows',
    async (request, reply) => {
      const parsedBody = parseStrictBody(createMuxWindowBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { name, force, kind: kindParam, cwd, launch: launchParam } = parsedBody.data;
      const launch = parseNewWindowLaunch(launchParam);
      if (launch === null) return reply.status(400).send({ error: 'launch must be { command: string, workerType?: string, workingDirectory?: string }' });
      return serverIsolationMutex.withLock(request.params.name, async () => {
        const freshSrv = serverRepo.findByName(request.params.name);
        if (!freshSrv) return reply.status(404).send({ error: 'Server not found' });
        const requested = await creationMuxKind(kindParam, freshSrv, opts.muxDriverRegistry, opts.appControlBlocksMisao);
        if (!requested.ok) return reply.status(requested.status).send(requested.body);
        const kind = requested.kind;
        const driver: IMuxClient = opts.muxDriverRegistry?.resolve(freshSrv) ?? tmux;
        let resourceSkipped: ResourceUnavailable | null = null;
        if (opts.resourceGuard && force !== true) {
          const status = await opts.resourceGuard.check(freshSrv);
          if (!status.ok)
            return reply.status(409).send({ error: 'insufficient_resources', resources: status });
          resourceSkipped = status.skipped;
        }
        try {
          const workspace = decodeURIComponent(request.params.workspace);
          const start = await planStartDirectory(freshSrv, cwd, launch);
          if (!start.ok) return reply.status(400).send({ error: start.reason });
          const planned = await planLaunch(launch, freshSrv);
          if (planned === 'unsupported') return reply.status(400).send(LAUNCH_NOT_SUPPORTED);
          const created = await driver.openWindow(freshSrv, workspace, name, { ...(start.directory !== undefined && !planned ? { cwd: start.directory } : {}), extraEnv: uiTokenEnvForServer(opts.uiToken, freshSrv), ...(kind ? { kind } : {}), ...(planned ? { program: planned.program } : {}) });
          if (created.result.code !== 0) {
            const failure = createResultFailure(kind ?? freshSrv.defaultMux, created.result, 'create window');
            return reply.status(failure.status).send(failure.body);
          }
          notifySessionsChanged(request.params.name);
          return { ok: true as const, ref: formatMuxRef(created.ref), target: muxWindowTarget(created.ref), windowName: created.windowName ?? created.ref.window, ...(planned ? { agentSessionId: planned.agentSessionId } : {}), ...resourceCheckBody(resourceSkipped) };
        } catch (err: unknown) {
          if (err instanceof WindowExistsError) return reply.status(409).send({ error: 'window_exists', windowName: err.windowName });
          return replyCreateError(reply, kind ?? freshSrv.defaultMux, err, 'create window');
        }
      });
    },
  );

  // ── PUT /api/servers/:name/mux/workspaces/:workspace/rename ──
  registerRoute(fastify, 'PUT /api/servers/:name/mux/workspaces/:workspace/rename',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const parsedBody = parseStrictBody(workspaceRenameBody, request.body);
      if (!parsedBody.ok) return reply.status(400).send(parsedBody.body);
      const { name, kind: kindParam } = parsedBody.data;
      if (!name) return reply.status(400).send({ error: 'New name required' });
      const kind = requestedMuxKind(kindParam, srv);
      if (kind === null) return reply.status(400).send({ error: 'Invalid kind' });
      const driver: IMuxClient = opts.muxDriverRegistry?.resolve(srv) ?? tmux;
      const workspace = decodeURIComponent(request.params.workspace);
      await driver.renameWorkspace(srv, workspace, name, kind ? { kind } : undefined);
      notifySessionsChanged(request.params.name);
      return { ok: true as const };
    },
  );

  // ── DELETE /api/servers/:name/mux/workspaces/:workspace ──
  registerRoute(fastify, 'DELETE /api/servers/:name/mux/workspaces/:workspace',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const kind = requestedMuxKind(request.query.kind, srv);
      if (kind === null) return reply.status(400).send({ error: 'Invalid kind' });
      const workspace = decodeURIComponent(request.params.workspace);
      const driver: IMuxClient = opts.muxDriverRegistry?.resolve(srv) ?? tmux;

      // Snapshot captured inside resolvePrimaryTaskWindows (re-invoked under lock
      // by destroySessionWindows) — same pattern as DELETE /sessions/:session.
      let rowSnapshot: Array<{ id: number; tmuxTarget: string }> = [];
      let handledTargets = new Set<string>();

      const resolvePrimaryTaskWindows = (): Array<{ taskId: number; windowName: string; target: string; onDestroyed: () => void }> => {
        const freshRows = opts.windowRepo?.findByServerAndSession(request.params.name, workspace, kind ?? srv.defaultMux) ?? [];
        rowSnapshot = freshRows.map((win) => ({ id: win.id, tmuxTarget: win.tmuxTarget }));
        const out: Array<{ taskId: number; windowName: string; target: string; onDestroyed: () => void }> = [];
        for (const win of freshRows) {
          if (win.taskId === null || !isPrimaryTaskWindow(win)) continue;
          const windowName = windowNameFromTarget(win.tmuxTarget);
          if (windowName) {
            out.push({
              taskId: win.taskId,
              windowName,
              target: win.tmuxTarget,
              onDestroyed: () => opts.windowRepo?.removeByServerAndTarget(request.params.name, win.tmuxTarget),
            });
          }
        }
        return out;
      };

      if (opts.destroySessionWindows) {
        const result = await opts.destroySessionWindows(
          resolvePrimaryTaskWindows,
          request.params.name,
          'window_killed_via_workspace_delete',
          () => driver.closeWorkspace(srv, workspace, kind ? { kind } : undefined),
        );
        if (!result.outcome.success) {
          return reply.status(500).send({ error: `close-workspace failed: ${result.outcome.result.stderr || result.outcome.result.stdout}` });
        }
        handledTargets = result.handledTargets;
      } else {
        resolvePrimaryTaskWindows();
        const outcome = await resolveKillOutcome(driver.closeWorkspace(srv, workspace, kind ? { kind } : undefined));
        if (!outcome.success) {
          return reply.status(500).send({ error: `close-workspace failed: ${outcome.result.stderr || outcome.result.stdout}` });
        }
      }

      for (const win of rowSnapshot) {
        if (handledTargets.has(win.tmuxTarget)) continue;
        opts.windowRepo?.remove(win.id);
      }
      notifySessionsChanged(request.params.name);
      return { ok: true as const };
    },
  );

  done();
};

export default sessionsRoutes;
