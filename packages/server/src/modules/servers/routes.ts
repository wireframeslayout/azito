import type { FastifyPluginCallback } from 'fastify';
import { runningConversationsRefusal, type ServerConversationsPort } from './ServerConversationsPort';
import { execFileSync } from 'child_process';
import os from 'os';
import fs from 'fs';
import type { IServerRepository, ServerConfig } from './Server';
import type { IServerAliasRepository } from './SqliteServerAliasRepository';
import { parseMuxInput } from './muxInput';
import { redactSecrets } from './redactSecrets';
import type { TmuxClient } from '../tmux/TmuxClient';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import { MuxDriverUnavailableError, type MuxDriverUnavailableReason } from '../tmux/MuxCapabilityError';
import { supportedMuxKinds } from './muxKinds';
import { updateServer } from './updateServer';
import type { RouteResponse } from '@azito/contract';
import type { MuxCapabilities, MuxDriverKind, MuxStatusItem, MuxWorkspace } from '@azito/shared';
import { checkTmuxStatus, describeDefaultMuxProblem, misaoStatusItem } from './muxStatus';
import { probeOutput, resolveOsName } from './installProbe';
import { buildCommandSpec } from '../../shared/exec/commandSpec';
import type { AgentInstaller, InstallProgress } from './agent-deploy/AgentInstaller';
import type { AgentBundler } from './agent-deploy/AgentBundler';
import type { AgentHostRecorder } from './agent-deploy/AgentHostRecorder';
import type { FirewallDiagnosis } from './agent-deploy/AgentRecoveryWatchdog';
import type { TransportFactory } from './transport/TransportFactory';
import { AgentLocalNetworkPermissionError, AgentUnreachableError } from './transport/AgentUnreachableError';
import type { HarnessInstaller, HarnessInstallProgress, HarnessInstallResult } from './agent-deploy/HarnessInstaller';
import type { HarnessUpdater } from './agent-deploy/HarnessUpdater';
import { buildHarnessInstallOptions } from './agent-deploy/harnessInstallOptions';
import type { IProjectRepository } from '../projects/Project';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import type { IWindowRepository } from '../windows/SqliteWindowRepository';
import { parseTmuxVersion, parseNodeVersion, parseHarnessCheck, parseTailscaleCheck, parseChromiumInstall } from './installStatusParsers';
import { readHarnessCheck } from './harnessCheck';
import { buildBaseUrlCandidates } from './baseUrlCandidates';
import { getPlaywrightChromiumRevision, probeChromium } from './agent-deploy/BrowserRuntimeInstaller';
import { stripTerminalArtifacts } from '../../shared/utils/stripTerminalArtifacts';
import { powershellEncodedArgs } from '../../shared/os/shellDialect';
import type { TmuxInstaller } from './agent-deploy/TmuxInstaller';
import type { AuditLogService } from '../../shared/audit/AuditLogService';
import { recordAuditBestEffort } from '../../shared/audit/recordAuditBestEffort';
import { OPERATOR_PRINCIPAL, type Principal } from '../../shared/auth/Principal';
import type { KeyedMutex } from '../../shared/keyedMutex';
import { runIsolationDoctor } from './isolationDoctor';
import { assertPosixHost, platformOfProfile } from '../../shared/os/hostProfile';
import { invalidWorkingDirectoryReason, isHomeRelativePath } from '../../shared/os/hostPath';
import { assertHostFeature } from '../../shared/os/hostFeature';
import { getVerifiedHubCanary } from './hubCanary';
import { assertServerIdentityUnchanged, ServerSnapshotMismatchError } from './ServerIsolationLock';
import { runGit } from '../git/runGit';
import { GitNotFoundError } from '../../shared/exec/commandSpec';
import { toDiscoveryResponse, type RepoDiscoveryService } from '../git/RepoDiscoveryService';
import { registerRoute } from '../../shared/http/registerRoute';
import { requireOperator } from '../../shared/auth/requireOperator';

// ─── Hub identity helpers ───

/**
 * Security fix (isolation doctor `same_host` check, boot_id-based
 * same-host detection): the Linux kernel boot id
 * (`/proc/sys/kernel/random/boot_id`) is generated once per kernel boot and
 * is shared by every process running under that kernel — including a
 * container/chroot on the SAME physical host, which can freely set its own
 * UTS hostname (defeating the old hostname/uid heuristic) but cannot fake a
 * different kernel. Read once at the route boundary (Resolve at the
 * Boundary — this module owns `fs`/`os` access; `isolationDoctor.ts` only
 * ever receives the already-resolved value).
 *
 * NOTE the boot id only ever produces a FAIL (equal ids = same kernel =
 * same host). It is never evidence of SEPARATION: container managers such
 * as systemd-nspawn/LXC can hand a container its own boot id, so a
 * DIFFERING id proves nothing. The only pass path is the canary
 * measurement in checkFsAndHostBoundary ("the target cannot read the
 * hub's data dir"), which is also why a `null` here (non-Linux hub,
 * permission error) does not block verification — see that function's
 * decision table.
 */
function readHubBootId(): string | null {
  try {
    const raw = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    return raw || null;
  } catch {
    return null;
  }
}

// ─── Tailscale / network helpers ───

function getTailscaleDnsName(): string | null {
  try {
    const tsJson = execFileSync('tailscale', ['status', '--self', '--json'], { timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    const tsData = JSON.parse(tsJson);
    const dnsName = (tsData.Self?.DNSName || '').replace(/\.$/, '');
    return dnsName || null;
  } catch {
    return null;
  }
}

function getTailscaleIp(): string | null {
  try {
    return execFileSync('tailscale', ['ip', '-4'], { timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null;
  } catch {
    return null;
  }
}

function getLanIps(): string[] {
  const results: string[] = [];
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const iface of ifaces ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) results.push(iface.address);
    }
  }
  return results;
}


// ─── Types ───

/** The misao row of a server's status / install-status. The last three are for an agent server's row (its install is run from here). */
export interface MisaoDaemonRow {
  installed: boolean;
  version?: string;
  daemonVersion?: string;
  detail?: string;
  /** This hub can put its bundled misao on the server. */
  installable?: boolean;
  /** The release this hub would install. */
  bundledVersion?: string;
  /** The release the agent's managed layout (`current`) points at: known even when the daemon cannot be connected to. */
  installedVersion?: string;
  /** The daemon runs another release than the bundled one (left as it is: switching it ends every pane). */
  updateAvailable?: boolean;
}

interface MuxKindStatus {
  kind: MuxDriverKind;
  driverAvailable: boolean;
  caps: MuxCapabilities | null;
  reason?: MuxDriverUnavailableReason;
}

function describeMuxKind(registry: MuxDriverRegistry, srv: ServerConfig, kind: MuxDriverKind): MuxKindStatus {
  try {
    return { kind, driverAvailable: true, caps: registry.resolveKind(kind, srv).caps };
  } catch (err) {
    if (!(err instanceof MuxDriverUnavailableError)) throw err;
    return { kind, driverAvailable: false, caps: null, reason: err.reason };
  }
}

/**
 * `kind`/`driverAvailable`/`caps`/`reason` describe the default mux. A server that can host more than one mux (a local
 * server) also gets `kinds`, one entry per mux; a tmux-only server keeps its former shape.
 */
function describeMux(registry: MuxDriverRegistry, srv: ServerConfig): RouteResponse<'GET /api/servers/:name'>['mux'] {
  const kinds = supportedMuxKinds(srv).map((kind) => describeMuxKind(registry, srv, kind));
  const { kind, driverAvailable, caps, reason } = kinds.find((k) => k.kind === srv.defaultMux)!;
  return { runtime: srv.muxRuntime, kind, driverAvailable, caps, ...(reason ? { reason } : {}), ...(kinds.length > 1 ? { kinds } : {}) };
}

export interface ServersRouteOptions {
  /** The watchdog's firewall diagnosis of an agent that does not answer (shown next to the unreachable reason, never instead of it). */
  firewallStatus?: (server: ServerConfig) => FirewallDiagnosis | undefined;
  serverAliasRepo: IServerAliasRepository;
  serverRepo: IServerRepository;
  tmux: TmuxClient;
  transportFactory: TransportFactory;
  /** Records an agent's OS / architecture from its own report when it is reached with none recorded. */
  agentHostRecorder: AgentHostRecorder;
  agentInstaller?: AgentInstaller;
  agentBundler?: AgentBundler;
  harnessInstaller?: HarnessInstaller;
  tmuxInstaller?: TmuxInstaller;
  projectRepo?: IProjectRepository;
  projectServerRepo?: IProjectServerRepository;
  // Used by GET /api/servers/:name/discover-repositories — the
  // project-independent repository scan the create-project wizard calls
  // before any project/environment exists. Optional to match the other
  // deploy/scan collaborators above (a server without it simply omits the
  // route); required at the one call site that actually registers it
  // (buildServer.ts).
  repoDiscovery?: RepoDiscoveryService;
  // Issue #29 review, Critical finding 1: used by the isolation_intent
  // false->true gate to detect windows that may already hold injected
  // credentials (window_type='agent', or any task-owned window) on the
  // target server before declaring it isolated. Required (not optional,
  // unlike most other cross-module deps in this bag) — this is a security
  // gate, and an unwired dependency here must fail to compile/start rather
  // than silently fail open by skipping the check.
  windowRepo: IWindowRepository;
  webhookToken: string;
  uiToken: string;
  harnessPrefix: string;
  harnessHash: string;
  harnessUpdater: HarnessUpdater;
  // Issue #29 review (6th pass), Important finding 3: serializes the
  // isolation_intent false->true check-through-commit span below against the
  // sessions/windows/panes creation routes' server-refetch-through-tmux-create
  // span (see modules/tmux/routes/sessions.ts), both keyed by server name —
  // a shared instance wired once in buildServer.ts, not a locally-created
  // fallback, or the two route files would each serialize against themselves
  // only and the race between them would remain open. Required (not
  // optional) for the same reason windowRepo above is: an unwired dependency
  // here must fail to compile/start rather than silently reopen the race.
  serverIsolationMutex: KeyedMutex;
  // Best-effort (Issue #29 review, Important finding 1): records the
  // isolation_intent auto-clear PUT /api/servers/:name performs when a
  // server's effective type moves off 'agent'. Optional — matches every
  // other recordAuditBestEffort() call site in this codebase (see that
  // function's own doc comment).
  auditLogService?: AuditLogService;
  // Issue #29 Step 2 C-1: false->true isolation_intent declarations (and a
  // true->true retry that re-enters the cleanup attempt) are rejected
  // outright while the hub is still in scoped-auth compat mode — in compat
  // mode, layer 3's API authorization gate (buildServer.ts's onRequest hook)
  // only AUDIT-LOGS what it would have denied (`route_auth.would_deny`)
  // instead of actually enforcing it, so a task principal remains
  // operator-equivalent for every route. Declaring a server "isolated"
  // under those conditions would describe a stronger guarantee than the
  // system actually provides — see the PUT handler's own comment at the
  // gate. Required (not optional), matching windowRepo/serverIsolationMutex
  // above: this is a security gate, and an unwired dependency here must fail
  // to compile/start rather than silently accept every isolation
  // declaration as if scoped auth were already on.
  scopedAuthEnabled: boolean;
  muxDriverRegistry: MuxDriverRegistry;
  /** Reports the misao daemon of a server for its status / install-status rows. */
  misaoDaemonStatus: (server: ServerConfig) => Promise<MisaoDaemonRow>;
  onMuxChanged?: (change: { previous: ServerConfig; next: ServerConfig }) => void;
  /**
   * A server was created (`previous` is null), edited, had its agent reinstalled, or was deleted (`next` is null):
   * per-server state bound to its endpoint / token (the misao connection) is made, replaced or dropped here.
   */
  onServerChanged?: (change: { previous: ServerConfig | null; next: ServerConfig | null }) => void;
  /** Ended or waited for before a server goes away, and counted before it is declared isolated. */
  conversations?: ServerConversationsPort;
  /** Whether a workflow run works on the server. */
  hasStepRunsAtWork(serverName: string): boolean;
}

// ─── Plugin ───

const serversRoutes: FastifyPluginCallback<ServersRouteOptions> = (fastify, opts, done) => {
  const { serverRepo, serverAliasRepo, tmux, transportFactory, agentHostRecorder, agentInstaller, agentBundler, harnessInstaller, tmuxInstaller, projectRepo, projectServerRepo, windowRepo, webhookToken, uiToken, harnessPrefix, harnessHash, harnessUpdater, auditLogService, serverIsolationMutex, scopedAuthEnabled, muxDriverRegistry, repoDiscovery, onMuxChanged, onServerChanged, misaoDaemonStatus, conversations } = opts;

  function notifyServerCreated(name: string): void {
    if (!onServerChanged) return;
    const next = serverRepo.findByName(name);
    if (next) onServerChanged({ previous: null, next });
  }

  /** Tells the hub that `previous` was edited or reinstalled, with the row as it is stored now. */
  function notifyServerChanged(previous: ServerConfig): void {
    if (!onServerChanged) return;
    const next = serverRepo.findByName(previous.name);
    if (next) onServerChanged({ previous, next });
  }

  // ── GET /api/servers ──
  registerRoute(fastify, 'GET /api/servers', async () => {
    // Bundle content hash (what deployed agents report at /health) — not the hub git
    // SHA. Read-only accessor: never triggers a build; null until the bundle exists.
    const hubBundleHash = agentBundler ? agentBundler.getBundleHashIfBuilt() : null;
    // isolationReport / isolationCleanupReport are detail-only fields (full
    // JSON verification/cleanup outcome — see Server.ts's doc comments on
    // both, split per review round Important finding 4) — the list endpoint
    // exposes only the intent flag and last-check timestamp.
    // `aliases`: old names of servers merged into this one by migration 079, so saved browser tabs can be
    // re-pointed. TODO(#313): compatibility for one release; remove with the `server_aliases` table.
    const aliases = serverAliasRepo.findAll();
    return serverRepo.findAll().map(({ agentToken, isolationReport, isolationCleanupReport, ...rest }) => ({
      ...rest,
      hostProfile: transportFactory.hostProfileFor(rest),
      hasAgentToken: agentToken != null,
      hubVersion: hubBundleHash,
      aliases: aliases.filter((a) => a.newName === rest.name).map((a) => a.oldName),
    }));
  });

  // ── GET /api/servers/:name ──
  // Issue #29 review, Important finding 2: the detail-only counterpart to
  // the list route above — this is the one place isolationReport (the
  // cleanup/verification outcome JSON, see Server.ts's doc comment) is ever
  // returned over the API. Access control is the same default-deny the rest
  // of this route file relies on (no per-route principal check here matches
  // every other route in this file); nothing operator-sensitive beyond what
  // PUT/DELETE on the same path already exposes to the same caller class.
  registerRoute(fastify, 'GET /api/servers/:name', async (request, reply) => {
    const srv = serverRepo.findByName(request.params.name);
    if (!srv) return reply.status(404).send({ error: 'Server not found' });
    const hubBundleHash = agentBundler ? agentBundler.getBundleHashIfBuilt() : null;
    const { agentToken, ...rest } = srv;
    const mux = describeMux(muxDriverRegistry, srv);
    return { ...rest, hostProfile: transportFactory.hostProfileFor(rest), hasAgentToken: agentToken != null, hubVersion: hubBundleHash, mux };
  });

  // ── POST /api/servers ──
  // Isolation doctor review (Important finding 3): this route's own
  // existence-check-then-create span, and DELETE /api/servers/:name below,
  // now both run inside the SAME per-server-name serverIsolationMutex that
  // PUT/installer/doctor already serialize on (see that mutex's doc comment
  // on ServersRouteOptions above). Without this, a name freed by a
  // concurrent DELETE could be recreated here while the isolation doctor's
  // (also-locked) probe/persist span for the SAME name was still running
  // against the OLD row — closing that race is the whole point of taking the
  // lock here, not just validating input.
  registerRoute(fastify, 'POST /api/servers', async (request, reply) => {
    const { name, type, host, agentPort, agentToken, autoInstall, muxRuntime, defaultMux } = request.body as {
      name?: string;
      type?: string;
      host?: string;
      agentPort?: number;
      agentToken?: string;
      autoInstall?: boolean;
      muxRuntime?: string;
      defaultMux?: string;
    };
    const muxInput = parseMuxInput({ defaultMux, muxRuntime });
    if (!muxInput.ok) return reply.status(400).send({ error: muxInput.error });
    const { muxRuntime: validMuxRuntime, defaultMux: validDefaultMux } = muxInput;
    if (!name) return reply.status(400).send({ error: 'Server name required' });
    if (!/^[\w.@ -]{1,64}$/.test(name)) return reply.status(400).send({ error: 'Invalid server name' });

    return serverIsolationMutex.withLock(name, async () => {
      if (autoInstall && agentInstaller) {
        if (!host) return reply.status(400).send({ error: 'Host (user@host) required' });
        if (serverRepo.findByName(name))
          return reply.status(409).send({ error: 'Server already exists' });

        const steps: InstallProgress[] = [];
        const result = await agentInstaller.install(host, (p) => steps.push(p), validMuxRuntime);

        if (result.success) {
          // A host without tmux can only run misao (the installer fails when misao is not there either): unless the request chose, that is the default.
          const defaultMux = validDefaultMux ?? (result.tmuxFound === false ? 'misao' : undefined);
          serverRepo.create(name, 'agent', result.host, result.port, result.token, result.version, host, validMuxRuntime, defaultMux, result.hostProfile);
          notifyServerCreated(name);
          return { ok: true as const, type: 'agent', steps, startMethod: result.startMethod, ...(result.misaoError ? { misaoError: result.misaoError } : {}) };
        }

        return reply.status(500).send({ error: result.error, steps, ...(result.code ? { code: result.code, detail: result.detail } : {}) });
      }

      if (!type || !['local', 'agent'].includes(type))
        return reply.status(400).send({ error: 'Type must be "local" or "agent"' });
      if (type === 'agent') {
        if (!host) return reply.status(400).send({ error: 'Host required for agent servers' });
        if (!agentPort) return reply.status(400).send({ error: 'Port required for agent servers' });
        if (!agentToken) return reply.status(400).send({ error: 'Token required for agent servers' });
      }
      if (serverRepo.findByName(name))
        return reply.status(409).send({ error: 'Server already exists' });
      if (type === 'local' && serverRepo.findAll().some((s) => s.type === 'local'))
        return reply.status(409).send({ error: 'local_server_exists', message: 'Only one local server is allowed' });
      try {
        serverRepo.create(name, type, host, agentPort, agentToken, undefined, undefined, validMuxRuntime, validDefaultMux);
        notifyServerCreated(name);
        return { ok: true as const };
      } catch (err: unknown) {
        return reply.status(500).send({ error: (err as Error).message });
      }
    });
  });

  // ── PUT /api/servers/:name ──
  registerRoute(fastify, 'PUT /api/servers/:name',
    async (request, reply) => serverIsolationMutex.withLock(request.params.name, async () => {
      const answer = await updateServer({
        serverRepo, transportFactory, agentHostRecorder, harnessInstaller, windowRepo, muxDriverRegistry, webhookToken, uiToken,
        harnessPrefix, auditLogService, scopedAuthEnabled, onMuxChanged, notifyServerChanged, conversations,
      }, request.params.name, request.body, request.principal);
      return answer.saved ?? reply.status(answer.refusal.status).send(answer.refusal.body);
    }),
  );

  // ── PUT /api/servers/:name/max-chats ──
  registerRoute(fastify, 'PUT /api/servers/:name/max-chats', async (request, reply) => {
    const srv = serverRepo.findByName(request.params.name);
    if (!srv) return reply.status(404).send({ error: 'Server not found' });
    serverRepo.setMaxChats(srv.name, request.body.maxChats);
    return { ok: true as const };
  }, { preHandler: requireOperator('servers.maxChats') });

  // ── POST /api/servers/:name/agent/install ──
  registerRoute(fastify, 'POST /api/servers/:name/agent/install',
    // Issue #29 review, Important finding 2 (this pass): this route reads
    // `srv` (for `sshHost`/`muxRuntime`) and, on success, writes the fresh
    // `host`/`agentPort`/`agentToken` connection snapshot straight back to
    // the row — the exact same "fresh read -> remote work -> write back
    // connection info" shape the harness/install route above was already
    // fixed to run inside serverIsolationMutex (see that route's doc
    // comment). Left unwrapped, this route could race a concurrent
    // isolation PUT the same way harness/install could: read a
    // pre-isolation-flip row, run a slow remote (re)install, and then write
    // a NEW host/port/token snapshot back onto a row the isolation PUT
    // already committed and audited as isolated/cleaned — the isolation
    // gate's window/session check and attemptIsolationCleanup's purge would
    // both have inspected/acted on the OLD endpoint, while this install
    // silently overwrites it with connection info the isolation flow never
    // saw. Wrapping the fresh read through the write-back in the same
    // per-server-name mutex closes that window the same way it was closed
    // for harness/install.
    async (request, reply) => serverIsolationMutex.withLock(request.params.name, async () => {
      if (!agentInstaller) return reply.status(501).send({ error: 'Agent installer not available' });

      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      // Issue #29 review, 14th pass, Important finding 2: `PUT /api/servers/:name`
      // rejects ANY connection-info change while `isolationIntent` is (or
      // would remain) true (see that handler's `connectionInfoChanged` gate
      // above) — but this route writes a fresh host/port/token snapshot back
      // onto the SAME row on install success (below) via the exact same
      // "read -> remote work -> write connection info" shape, with no such
      // check. An isolated server's agent-install therefore bypassed the
      // PUT invariant entirely: an operator (or a script) could reinstall
      // the agent on an isolated server and have this route silently
      // overwrite `host`/`agentPort`/`agentToken` with whatever the fresh
      // install produced, even though isolation was never disabled first.
      // Rejecting here, before any remote work starts, mirrors the PUT
      // handler's own policy — the isolation lock (acquired above) already
      // serializes this against a concurrent isolation PUT, so `srv` here is
      // never stale relative to that transition.
      if (srv.isolationIntent === true) {
        return reply.status(409).send({
          error: 'isolation_intent_blocks_agent_install',
          message: '隔離が有効なサーバーではエージェントの再インストールができません。先に隔離を無効化（isolationIntent: false のみを指定した PUT）してから再インストールしてください。',
        });
      }

      const sshHost = srv.sshHost || srv.host;
      if (!sshHost) return reply.status(400).send({ error: 'No SSH host configured for this server' });

      const steps: InstallProgress[] = [];
      const result = await agentInstaller.install(sshHost, (p) => steps.push(p), srv.muxRuntime);

      if (result.success) {
        serverRepo.update(srv.name, 'agent', result.host, result.port, result.token, sshHost, srv.muxRuntime);
        serverRepo.updateAgentVersion(srv.name, result.version);
        if (result.hostProfile) serverRepo.updateHostProfile(srv.name, result.hostProfile);
        transportFactory.invalidate(srv.name);
        notifyServerChanged(srv);
        return { ok: true as const, steps, startMethod: result.startMethod, ...(result.misaoError ? { misaoError: result.misaoError } : {}) };
      }

      return reply.status(500).send({ error: result.error, steps, ...(result.code ? { code: result.code, detail: result.detail } : {}) });
    }),
  );

  // ── POST /api/servers/:name/harness/install ──
  registerRoute(fastify, 'POST /api/servers/:name/harness/install',
    // Issue #29 review, Important finding 1: this route reads
    // `srv.isolationIntent` and threads it into `installOptions` (it decides
    // whether the remote install withholds --ui-token / forces
    // --purge-operator-token — see HarnessInstaller.ts / setup.sh) without
    // holding serverIsolationMutex. A normal harness-install kicked off
    // while `srv.isolationIntent` is still false could read that stale
    // `false` here, then race a concurrent isolation PUT
    // (false->true, which itself takes the lock — see the PUT handler
    // above) to completion: the PUT's own cleanup finishes first (purging
    // the remote token), and only afterwards does this already-in-flight
    // install — using the stale non-isolated `installOptions` it read
    // before the lock existed — write --ui-token back to the very server
    // the PUT just tried to isolate. Wrapping the server refetch through
    // install completion in the same per-server-name mutex closes that
    // window: this route now only ever acts on a freshly-read row, and is
    // serialized against isolation transitions and session/window/pane
    // creation on the same server (see serverIsolationMutex's doc comment
    // on ServersRouteOptions above). A harness install can take a while,
    // but serializing it against isolation transitions on the SAME server
    // is exactly the safe-by-default behavior intended — it never blocks
    // installs on other servers.
    async (request, reply) => serverIsolationMutex.withLock(request.params.name, async () => {
      if (!harnessInstaller) return reply.status(501).send({ error: 'Harness installer not available' });

      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      // Without the hub URL setup.sh / setup.mjs skip writing azitoctl's env and still succeed, so the
      // task CLI and hooks never reach the hub and nothing says so (#498): refuse here instead.
      const { azito_url } = (request.body ?? {}) as { azito_url?: unknown };
      if (typeof azito_url !== 'string' || azito_url.trim() === '') {
        return reply.status(400).send({ error: 'azito_url is required', code: 'azito_url_required' });
      }
      if (!/^https?:\/\/[\w.:\-[\]]+\/?$/.test(azito_url)) {
        return reply.status(400).send({ error: 'Invalid azito_url format', code: 'azito_url_invalid' });
      }

      const steps: HarnessInstallProgress[] = [];
      let result: HarnessInstallResult;
      const installOptions = buildHarnessInstallOptions(srv, transportFactory.hostProfileFor(srv), { webhookToken, uiToken, harnessPrefix }, { azitoUrl: azito_url, version: harnessHash });

      if (srv.type === 'local') {
        result = await harnessInstaller.installLocal(installOptions);
      } else if (installOptions.hostProfile?.platform === 'win32') {
        // A Windows agent: the files and `node setup.mjs` go through the agent itself (no SSH, no setup.sh).
        result = await harnessInstaller.installOnAgent(transportFactory.getAgentTransport(srv), installOptions, (p) => steps.push(p));
      } else {
        const sshHost = srv.sshHost || srv.host;
        if (!sshHost) return reply.status(400).send({ error: 'No SSH host configured for this server' });
        result = await harnessInstaller.install(sshHost, installOptions, (p) => steps.push(p));
      }

      if (!result.success) {
        return reply.status(500).send({ ok: false, steps: result.steps, error: result.error });
      }

      return { ok: true as const, steps: result.steps };
    }),
  );

  // ── POST /api/servers/:name/isolation/doctor ──
  // Issue #29 Step 2 B: layer 2 ("検証") of the isolation profile — probes a
  // declared-isolated agent server for actual evidence that no
  // operator-equivalent credential is reachable there (see
  // isolationDoctor.ts's own module doc comment for the fail-closed
  // contract and the TOCTOU/snapshot caveat). No `auth` config is declared
  // on this route, so it defaults to operator-only (routeAuth.ts's
  // default-deny — see RouteAuthRequirement's doc comment): only an
  // operator principal can ever reach it, exactly like every other route in
  // this file.
  //
  // Step 2 review, Important #2: the lookup->probe->persist span used to run
  // OUTSIDE serverIsolationMutex — a concurrent PUT (isolationIntent flip,
  // connection-info change) could commit between this route's initial
  // `findByName` and its final `updateIsolationVerification`/
  // `updateIsolationReport` write, so a probe that ran against the OLD
  // connection/isolation state could still persist a "verified" report
  // describing a server that no longer looks like what was probed. This now
  // wraps the whole span in the SAME per-server-name mutex the PUT/installer
  // routes use (see ServersRouteOptions's own doc comment on
  // serverIsolationMutex), and re-fetches + re-validates the agent/isolated
  // precondition INSIDE the lock — the pre-lock `findByName` above is gone;
  // only the post-lock one is authoritative.
  registerRoute(fastify, 'POST /api/servers/:name/isolation/doctor',
    async (request, reply) => serverIsolationMutex.withLock(request.params.name, async () => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      if (srv.type !== 'agent' || srv.isolationIntent !== true) {
        return reply.status(400).send({
          error: 'isolation_doctor_requires_isolated_agent_server',
          message: 'isolation doctor は隔離実行（isolationIntent: true）を宣言済みの agent 型サーバーに対してのみ実行できます。',
        });
      }
      // Issue #29 review (5th pass), Important finding 1 (C-1 裁定の穴): C-1
      // gates the isolationIntent false->true *declaration* PUT behind
      // scoped auth (see the PUT handler above), but a doctor run against an
      // ALREADY-isolated row never checked `scopedAuthEnabled` at all — a
      // compat-mode hub could still persist a fresh `isolation_verified_at`
      // and render "検証済み" for a server whose declared isolation the
      // system as a whole does not actually enforce (in compat mode a task
      // principal is operator-equivalent for every route — see the PUT
      // handler's own comment). Mirror the same gate here: a doctor run is
      // just as misleading as the declaration it would otherwise validate.
      if (!scopedAuthEnabled) {
        return reply.status(409).send({
          error: 'isolation_doctor_requires_scoped_auth',
          message:
            '隔離実行を宣言するには scoped auth（AZITO_SCOPED_AUTH）の有効化が必要です。互換モードのままでは、' +
            'この隔離宣言が実態より安全であるかのように見えてしまいます。手順: 1) `azito auth doctor` を実行しすべての検査が ' +
            'green になることを確認する → 2) `AZITO_SCOPED_AUTH=1` を設定してハブを再起動する → 3) `azito token rotate` を実行する。' +
            'この手順を終えてから、改めて isolation doctor を実行してください。',
        });
      }

      const transport = transportFactory.getTransport(srv);
      // Issue #29 isolation doctor review, Critical finding 1 / review round
      // Important finding 2: `canary` is the hub's own FS-boundary marker
      // file (see hubCanary.ts). The file itself is written once at startup
      // (main.ts), but its continued EXISTENCE is re-verified locally right
      // here, immediately before each doctor run — `getVerifiedHubCanary()`
      // re-reads it from disk (regenerating on mismatch) instead of trusting
      // whatever was cached at startup, so a canary deleted after boot
      // degrades the FS-boundary check to 'unknown' rather than letting a
      // stale in-memory value read as proof of separation.
      const hub = {
        hostname: os.hostname(),
        uid: typeof process.getuid === 'function' ? process.getuid() : null,
        canary: getVerifiedHubCanary(),
        bootId: readHubBootId(),
      };
      const { verified, checks } = await runIsolationDoctor(transport, hub);
      const probedAt = new Date().toISOString();

      // Isolation doctor review (Important finding 3): defense in depth on
      // top of serverIsolationMutex (see POST/DELETE /api/servers's doc
      // comments — they now take this same per-name lock, which already
      // makes a same-name delete+recreate impossible while this probe holds
      // it). `runIsolationDoctor` above made many slow remote round-trips;
      // right before writing its result, re-read the row ONE more time
      // (still inside this lock) and confirm it is still the exact row
      // (identity, not just current isolation state) the probe started
      // against. A mismatch here means something raced the lock (a bug, not
      // an expected path today) — abort without persisting rather than write
      // a verification report that no longer describes what was probed.
      const rowAtPersist = serverRepo.findByName(request.params.name);
      if (!rowAtPersist) {
        recordAuditBestEffort(auditLogService, {
          actorClass: (request.principal ?? OPERATOR_PRINCIPAL).class,
          actorId: (request.principal ?? OPERATOR_PRINCIPAL).id,
          event: 'server.isolation_intent.doctor_run_aborted',
          detail: { serverName: request.params.name, reason: 'server_deleted_during_probe' },
        });
        return reply.status(409).send({
          error: 'server_deleted_during_probe',
          message: 'isolation doctor の実行中にサーバーが削除されたため、結果を保存せずに中止しました。再実行してください。',
        });
      }
      try {
        assertServerIdentityUnchanged(srv, rowAtPersist);
      } catch (err) {
        if (!(err instanceof ServerSnapshotMismatchError)) throw err;
        recordAuditBestEffort(auditLogService, {
          actorClass: (request.principal ?? OPERATOR_PRINCIPAL).class,
          actorId: (request.principal ?? OPERATOR_PRINCIPAL).id,
          event: 'server.isolation_intent.doctor_run_aborted',
          detail: { serverName: request.params.name, reason: 'server_identity_changed_during_probe' },
        });
        return reply.status(409).send({ error: 'server_identity_changed_during_probe', message: err.message });
      }

      // Issue #29 Step 2 B: `kind: 'verification'` distinguishes this report
      // from the `kind: 'cleanup'` writer above (attemptIsolationCleanup) —
      // see Server.ts's isolationReport doc comment. Only a fully-passing
      // run advances `isolation_verified_at`; a failing/unverifiable run
      // still records what it found (so the UI can show which checks
      // failed) but leaves the previous verifiedAt untouched — fail-closed:
      // a stale "verified" timestamp must never be extended by a run that
      // didn't actually confirm isolation.
      const report = JSON.stringify({ kind: 'verification', verified, checks, probedAt });
      if (verified && serverRepo.updateIsolationVerification) {
        serverRepo.updateIsolationVerification(request.params.name, report, probedAt);
      } else if (serverRepo.updateIsolationFailure) {
        // Issue #29 review Step 3a, Critical finding 1: a failing/
        // unverifiable run must invalidate whatever a PRIOR passing run
        // proved, not just record what THIS run found — otherwise a stale
        // isolation_verified_at from an earlier pass stays within its TTL
        // window and 'allow' silently stays in effect for up to
        // ISOLATION_VERIFICATION_TTL_MS after isolation actually broke. See
        // IServerRepository.updateIsolationFailure's doc comment.
        serverRepo.updateIsolationFailure(request.params.name, report);
      } else {
        serverRepo.updateIsolationReport?.(request.params.name, report);
      }
      recordAuditBestEffort(auditLogService, {
        actorClass: (request.principal ?? OPERATOR_PRINCIPAL).class,
        actorId: (request.principal ?? OPERATOR_PRINCIPAL).id,
        event: 'server.isolation_intent.doctor_run',
        detail: { serverName: request.params.name, verified, checks },
      });

      return { verified, checks, probedAt };
    }),
  );

  // ── DELETE /api/servers/:name ──
  // Isolation doctor review (Important finding 3): serialized on the same
  // per-server-name serverIsolationMutex as POST /api/servers above and the
  // isolation doctor route below — see POST's doc comment for the race this
  // closes (a delete racing a concurrent doctor probe/persist on the same
  // name).
  registerRoute(fastify, 'DELETE /api/servers/:name',
    async (request, reply) => serverIsolationMutex.withLock(request.params.name, async () => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      // Before the conversations are let go of: a removal that is refused changes nothing of them.
      if (opts.hasStepRunsAtWork(srv.name)) {
        return reply.status(409).send({ error: 'A workflow run works on this server: stop it before removing the server', code: 'steps_still_running' });
      }
      try {
        const working = await conversations?.release(srv) ?? [];
        if (working.length > 0) return reply.status(409).send(runningConversationsRefusal(working));
        serverRepo.delete(request.params.name);
        agentHostRecorder.forget(request.params.name);
        transportFactory.invalidate(request.params.name);
        onServerChanged?.({ previous: srv, next: null });
        return { ok: true as const };
      } catch (err: unknown) {
        return reply.status(500).send({ error: (err as Error).message });
      }
    }),
  );

  // ── GET /api/servers/:name/status ──
  // One entry per mux kind the server can host (`mux`), each checked on its own terms: tmux by running the binary,
  // misao by asking its daemon. A kind that is down is reported on its entry — it does not make the server offline,
  // and a missing tmux is not an error on a server whose default mux is misao.
  registerRoute(fastify, 'GET /api/servers/:name/status',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      try {
        const checkMuxKind = (kind: MuxDriverKind): Promise<MuxStatusItem> => (
          kind === 'misao'
            ? misaoDaemonStatus(srv).then(misaoStatusItem)
            : checkTmuxStatus(transportFactory.getTransport(srv))
        );
        const checkMuxes = async (): Promise<Partial<Record<MuxDriverKind, MuxStatusItem>>> => {
          const kinds = supportedMuxKinds(srv);
          const items = await Promise.all(kinds.map(checkMuxKind));
          return Object.fromEntries(kinds.map((kind, i) => [kind, items[i]]));
        };

        if (srv.type === 'agent') {
          // Bundle content hash (what agents report at /health), read without triggering
          // a build — this route is polled frequently and must stay cheap. Null (bundle
          // not built yet) keeps the pre-existing "unknown hub version" semantics.
          const hubBundleHash = agentBundler ? agentBundler.getBundleHashIfBuilt() : null;
          try {
            const health = await transportFactory.getAgentTransport(srv).fetchHealth() as { version: string; pid: number; uptime: number };
            // Reached with no host recorded (a server registered before it was kept, or pointed at another machine): ask the agent once.
            await agentHostRecorder.recordIfUnknown(srv);
            const versionMatch = hubBundleHash ? health.version === hubBundleHash : true;
            const mux = await checkMuxes();
            return {
              status: 'online' as const,
              mux,
              agentVersion: health.version,
              hubVersion: hubBundleHash,
              versionMatch,
              message: describeDefaultMuxProblem(srv, mux),
            };
          } catch (err: unknown) {
            if (!(err instanceof AgentUnreachableError)) return { status: 'offline' as const, mux: {}, message: `Agent returned an error: ${(err as Error).message}` };
            const firewall = opts.firewallStatus?.(srv);
            return { status: 'offline' as const, mux: {}, message: `Agent unreachable: ${err.reason}`, ...(firewall ? { firewall } : {}) };
          }
        }
        const mux = await checkMuxes();
        return { status: 'online' as const, mux, message: describeDefaultMuxProblem(srv, mux) };
      } catch (err: unknown) {
        return { status: 'error' as const, mux: {}, message: (err as Error).message };
      }
    },
  );

  // ── GET /api/servers/:name/install-status ──
  registerRoute(fastify, 'GET /api/servers/:name/install-status',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      const transport = transportFactory.getTransport(srv);
      const agentTransport = srv.type === 'agent' ? transportFactory.getAgentTransport(srv) : null;

      const checkMisao = async () => misaoDaemonStatus(srv);

      const checkTmux = async () => {
        try {
          // The transport's own tmux (it knows the runtime and where the managed binary lives on its host).
          const r = await transport.execMux({ kind: 'tmux', args: ['-V'] });
          return { ...parseTmuxVersion(stripTerminalArtifacts(r.stdout), r.code), mode: srv.muxRuntime };
        } catch (err: unknown) {
          return { installed: false, detail: (err as Error).message, mode: srv.muxRuntime };
        }
      };

      const checkNode = async () => {
        try {
          return parseNodeVersion(stripTerminalArtifacts(await probeOutput(transport, 'node', ['--version'])));
        } catch (err: unknown) {
          return { installed: false, detail: (err as Error).message };
        }
      };

      const checkHarness = async () => {
        try {
          const autoUpdate = harnessUpdater.getLastResult(srv.name);
          return parseHarnessCheck(await readHarnessCheck(transport.files(), harnessPrefix), harnessHash, autoUpdate);
        } catch (err: unknown) {
          return { installed: false, detail: (err as Error).message };
        }
      };

      const checkTailscale = async () => {
        try {
          return parseTailscaleCheck(stripTerminalArtifacts(await probeOutput(transport, 'tailscale', ['ip', '-4'])));
        } catch (err: unknown) {
          return { installed: false, detail: (err as Error).message };
        }
      };

      // `sameRelease`: the host runs the Playwright this hub ships (its own, or an agent of the same bundle). Another agent may
      // carry another Playwright, and with it need another Chromium.
      const checkChromium = async (osName: string, sameRelease: boolean) => {
        try {
          const revision = sameRelease ? getPlaywrightChromiumRevision() : null;
          // A Windows host has no sh: the probe is PowerShell, started as a program.
          const probe = osName === 'Windows_NT'
            ? async (script: string) => {
              const result = await transport.run(buildCommandSpec('powershell.exe', powershellEncodedArgs(script), { timeoutMs: 20_000, maxOutputBytes: 64 * 1024 }));
              // A probe that failed says nothing about whether a browser is there.
              if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `the probe ended with code ${result.exitCode}`);
              return result;
            }
            : (command: string) => transport.exec(command);
          const stdout = await probeChromium(probe, osName, revision);
          return parseChromiumInstall(stripTerminalArtifacts(stdout), revision);
        } catch (err: unknown) {
          return { installed: false, detail: (err as Error).message, code: 'check_failed' as const };
        }
      };

      const checkAgent = async () => {
        try {
          if (!agentTransport) throw new Error(`Server "${srv.name}" is not an agent server`);
          const health = await agentTransport.fetchHealth() as { version: string };
          // Bundle content hash comparison (see /status route); undefined when the
          // local bundle hasn't been built — matches the previous null-hubSha handling.
          const hubBundleHash = agentBundler ? agentBundler.getBundleHashIfBuilt() : null;
          const versionMatch = hubBundleHash ? health.version === hubBundleHash : undefined;
          return { installed: true, version: health.version, versionMatch };
        } catch (err: unknown) {
          return { installed: false, detail: (err as Error).message };
        }
      };

      const isRemote = srv.type === 'agent';
      let osName: string;
      try {
        // An agent that cannot be reached is answered here, before any row is built (the OS probe used to be the first
        // contact). Any other health failure is left to the agent row below to report.
        if (agentTransport) await agentTransport.fetchHealth().catch((err: unknown) => { if (err instanceof AgentUnreachableError) throw err; });
        osName = await resolveOsName(transport, transportFactory.hostProfileFor(srv));
      } catch (err: unknown) {
        if (err instanceof AgentUnreachableError) {
          return reply.status(503).send({ error: 'agent_unreachable', server: err.serverName, reason: err.reason, status: 'offline', ...(err instanceof AgentLocalNetworkPermissionError ? { code: err.code, detail: err.detail } : {}) });
        }
        throw err;
      }

      // One row per mux the server can use: its default mux always (missing = to be set up), another mux marked optional.
      const checkMux = (kind: MuxDriverKind) => (kind === 'misao' ? checkMisao() : checkTmux());
      // Every server lists misao (even on a tmux default and with no daemon): its row carries the install / update
      // controls (a local server's bundled service, an agent server's install).
      const muxKinds = supportedMuxKinds(srv).filter((kind) => kind === srv.defaultMux || kind === 'misao' || muxDriverRegistry.availabilityFor(kind, srv).available);
      const agentCheck = srv.type === 'agent' ? checkAgent() : null;
      const [muxResults, nodeResult, harnessResult, tailscaleResult, agentResult, chromiumResult] = await Promise.all([
        Promise.all(muxKinds.map(checkMux)),
        checkNode(),
        checkHarness(),
        isRemote ? checkTailscale() : null,
        agentCheck,
        (async () => checkChromium(osName, agentCheck === null || (await agentCheck).versionMatch === true))(),
      ]);

      const result: Record<string, unknown> = {};
      // A kind that is not the default is optional, and still listed: tmux's row tells how to add it, misao's carries the
      // service controls.
      muxKinds.forEach((kind, i) => {
        result[kind] = kind === srv.defaultMux ? muxResults[i] : { ...muxResults[i], optional: true };
      });
      result.node = nodeResult;
      result.aztHarness = harnessResult;
      if (tailscaleResult) result.tailscale = tailscaleResult;
      if (agentResult) result.agent = agentResult;
      if (chromiumResult) result.chromium = chromiumResult;

      // `node` and `aztHarness` are always set above, the rest by what the server is.
      return result as RouteResponse<'GET /api/servers/:name/install-status'>;
    },
  );

  // ── POST /api/servers/:name/install-tmux ──
  registerRoute(fastify, 'POST /api/servers/:name/install-tmux',
    async (request, reply) => {
      if (!tmuxInstaller) return reply.status(501).send({ error: 'Tmux installer not available' });
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      // First, so a host without tmux gets its reason (501 unsupported_os) rather than a hint about the runtime setting.
      assertHostFeature(transportFactory.hostProfileFor(srv), 'tmux', 'Installing tmux');
      if (srv.muxRuntime !== 'managed') return reply.status(400).send({ error: 'Only managed mode supports tmux installation' });
      const transport = transportFactory.getTransport(srv);
      const result = await tmuxInstaller.install(transport);
      if (!result.success) return reply.status(500).send({ error: result.error });
      return { ok: true as const, version: result.version };
    },
  );

  // ── POST /api/servers/:name/install-browser-runtime ──
  registerRoute(fastify, 'POST /api/servers/:name/install-browser-runtime',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const transport = transportFactory.getTransport(srv);
      const { BrowserRuntimeInstaller } = await import('./agent-deploy/BrowserRuntimeInstaller.js');
      const installer = new BrowserRuntimeInstaller();
      const result = await installer.install(transport);
      if (!result.success) return reply.status(500).send({ error: result.error, warning: result.warning });
      return { ok: true as const, chromiumVersion: result.chromiumVersion, fontInstalled: result.fontInstalled, warning: result.warning };
    },
  );

  // ── POST /api/servers/:name/apply-tmux-config ──
  registerRoute(fastify, 'POST /api/servers/:name/apply-tmux-config',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const transport = transportFactory.getTransport(srv);
      assertPosixHost(transport.hostProfile, `server "${srv.name}"`, 'applying the tmux config');
      const { buildApplyTmuxConfigCommands } = await import('./agent-deploy/TmuxInstaller.js');
      const commands = buildApplyTmuxConfigCommands('$HOME');
      for (const cmd of commands) {
        await transport.exec(cmd);
      }
      return { ok: true as const, applied: true as const };
    },
  );

  // ── GET /api/servers/:name/branches ──
  registerRoute(fastify, 'GET /api/servers/:name/branches',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      const q = (request.query.q || '').trim().toLowerCase();
      const projectId = request.query.project_id ? parseInt(request.query.project_id, 10) : NaN;

      const platform = platformOfProfile(transportFactory.hostProfileFor(srv));
      let workingDir: string | null | undefined = request.query.working_directory || undefined;
      if (workingDir && invalidWorkingDirectoryReason(platform, workingDir)) {
        return reply.status(400).send({ error: 'Invalid working_directory' });
      }
      if (!workingDir && !isNaN(projectId) && projectRepo && projectServerRepo) {
        const projectServer = projectServerRepo.find(projectId, request.params.name);
        workingDir = projectServer?.workingDirectory;
      }

      if (!workingDir) return { branches: [] };

      try {
        const result = await runGit(transportFactory.getTransport(srv), workingDir, ['branch', '-a', '--format=%(refname)']);
        if (result.exitCode !== 0) return { branches: [] };
        const lines = stripTerminalArtifacts(result.stdout).trim().split('\n').filter(Boolean);

        const seen = new Set<string>();
        const branches: string[] = [];
        for (const line of lines) {
          const trimmed = line.trim();
          // Names are made from full refs: git's short form writes `heads/x` for some branches, and a branch may really be named so.
          // A detached HEAD is listed too, and is no ref.
          if (!trimmed.startsWith('refs/') || trimmed.endsWith('/HEAD')) continue;
          const name = trimmed.replace(/^refs\/(heads\/|remotes\/origin\/|remotes\/)/, '');
          if (seen.has(name)) continue;
          seen.add(name);
          if (!q || name.toLowerCase().startsWith(q)) branches.push(name);
          if (branches.length >= 20) break;
        }

        return { branches };
      } catch (err) {
        // Git for Windows missing is a reason to show (mapAppError -> 501 git_not_found), not an empty list.
        if (err instanceof GitNotFoundError) throw err;
        return { branches: [] };
      }
    },
  );

  // ── GET /api/servers/:name/discover-repositories ──
  // Project-independent repository scan used by the create-project wizard
  // (Step: "既存のディレクトリを使う") to inspect a path BEFORE any
  // project/environment row exists. `GET /api/projects/:id/servers/
  // :serverName/discover-repositories` (projects/routes.ts) cannot serve
  // this: it requires a `project_servers` row, which the wizard has not
  // created yet at this point. Both routes share the actual scan
  // (`RepoDiscoveryService.discover`) and response shaping
  // (`toDiscoveryResponse`) — only the path resolution and the
  // "alreadyRegistered" set differ (this route always has an empty set:
  // there is no project yet for anything to already be registered
  // against).
  //
  // Path status (`exists`/`isGitRepository`) is folded into the SAME
  // response rather than a separate endpoint: the wizard needs both
  // pieces of information for the same debounced keystroke, and computing
  // them from one shared `discover()` call (a repo at `path` itself shows
  // up as `relativePath: '.'`) avoids a second round-trip and a second
  // place that could disagree about whether `path` is a git repo.
  registerRoute(fastify, 'GET /api/servers/:name/discover-repositories',
    async (request, reply) => {
      if (!repoDiscovery) return reply.status(501).send({ error: 'Repository discovery not available' });

      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      const path = request.query.path;
      const platform = platformOfProfile(transportFactory.hostProfileFor(srv));
      // An absolute path of the host: the rules of a stored working directory, minus the `~` form (it is not expanded here).
      if (!path || isHomeRelativePath(platform, path) || invalidWorkingDirectoryReason(platform, path)) {
        return reply.status(400).send({ error: 'An absolute path query parameter is required' });
      }

      let status: { exists: boolean; isGitRepository: boolean };
      try {
        status = await repoDiscovery.checkPathStatus(srv, path);
      } catch (err) {
        fastify.log.warn({ err, serverName: request.params.name }, 'repository path status check failed');
        return reply.status(502).send({ error: 'Failed to check the working directory on the server' });
      }

      if (!status.exists) {
        // Not existing is not an error here: the wizard's "use an existing
        // directory" step treats a not-yet-created path as "this path will
        // be created" rather than a failure.
        return { exists: false, isGitRepository: false, repositories: [] };
      }

      let discovered;
      try {
        discovered = await repoDiscovery.discover(srv, path);
      } catch (err) {
        // Same distinction as the project-scoped endpoint: a scan that
        // could not run must never be reported the same way as a scan
        // that genuinely found nothing.
        if (err instanceof GitNotFoundError) throw err;
        fastify.log.warn({ err, serverName: request.params.name }, 'repository discovery scan failed');
        return reply.status(502).send({ error: 'Failed to scan the working directory for git repositories' });
      }

      // No project exists yet at this point in the wizard, so nothing can
      // already be "registered" — every remote comes back
      // `alreadyRegistered: false` (see toDiscoveryResponse's doc comment).
      const repositories = toDiscoveryResponse(discovered, new Set());

      return {
        exists: true,
        isGitRepository: status.isGitRepository,
        repositories,
      };
    },
  );

  // ── GET /api/servers/:name/editor-uri ──
  registerRoute(fastify, 'GET /api/servers/:name/editor-uri',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      const filePath = (request.query.path || '').trim();
      if (!filePath) return reply.status(400).send({ error: 'path query parameter required' });

      const editor = (request.query.editor || '').trim();
      if (!editor || !['vscode', 'zed'].includes(editor)) {
        return reply.status(400).send({ error: 'editor must be "vscode" or "zed"' });
      }

      // Resolve SSH host: for SSH servers use configured host, for local use Tailscale hostname
      let sshHost: string;
      if (srv.type === 'agent' && srv.host) {
        sshHost = srv.host.replace(/:.*$/, '');
      } else {
        const tsHost = await getTailscaleDnsName();
        try {
          if (!tsHost) throw new Error('tailscale DNS name unavailable');
          const user = os.userInfo().username;
          sshHost = `${user}@${tsHost}`;
        } catch {
          sshHost = `${process.env.USER || 'user'}@${os.hostname()}`;
        }
      }

      const pathMod = await import('path');
      const folderPath = pathMod.dirname(filePath);

      let uri: string;
      if (editor === 'vscode') {
        uri = `vscode://vscode-remote/ssh-remote+${sshHost}${folderPath}`;
      } else {
        uri = `zed://ssh/${sshHost}${folderPath}`;
      }

      return { uri };
    },
  );

  // ── GET /api/server-info/base-urls ──
  registerRoute(fastify, 'GET /api/server-info/base-urls', async () => {
    const port = process.env.PORT || '3001';
    return {
      candidates: buildBaseUrlCandidates(
        process.env.AZITO_PUBLIC_URL,
        getTailscaleDnsName(),
        getTailscaleIp(),
        getLanIps(),
        port,
      ),
    };
  });

  // ── DELETE /api/servers/:name/ssh-fingerprint ──
  registerRoute(fastify, 'DELETE /api/servers/:name/ssh-fingerprint',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      serverRepo.clearFingerprint(request.params.name);
      return { ok: true as const };
    },
  );

  done();
};

export default serversRoutes;
