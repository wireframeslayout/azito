import * as path from 'path';
import type { FastifyPluginCallback } from 'fastify';
import type { IProjectRepository, RepositoryProvider } from './Project';
import type { IProjectServerRepository, ProjectServer } from './ProjectServer';
import type { ITaskRepository } from '../tasks/Task';
import type { TaskOriginationService } from '../tasks/origination/TaskOriginationService';
import { originFromPrincipal } from '../tasks/origination/TaskOriginationService';
// request.principal is always set by buildServer.ts's onRequest hook in
// production; the fallback below exists only for route-level unit tests
// that register this plugin directly (bypassing that hook) — same
// convention as originFromPrincipal() itself.
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import type { GitProviderService } from '../git/providers/GitProviderService';
import type { TmuxClient } from '../tmux/TmuxClient';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import type { IServerRepository } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { planProjectServerUpdate, type ProjectServerUpdateBody } from './planProjectServerUpdate';
import { bootstrapWorkspaceSession } from './bootstrapWorkspaceSession';
import { GitNotFoundError } from '../../shared/exec/commandSpec';
import type { SqliteProjectSecretRepository } from './SqliteProjectSecretRepository';
// Issue #29 review (independent QC), M-3: imported from the base-layer
// `modules/servers` (not `modules/tasks/execution/WindowRotation`, which
// merely re-exports it) — this route file's own `resolveInputPolicy` doc
// comment in `./ProjectServer.ts` states it "cannot import from tasks", and
// importing this same primitive via `tasks/execution/WindowRotation`
// contradicted that. See `ServerIsolationLock.ts`'s doc comment for the full
// reasoning behind the move.
import type { ServerIsolationLock } from '../servers/ServerIsolationLock';
import type { KeyedMutex } from '../../shared/keyedMutex';
import { rejectQualifiedBranchInput } from '../git/assertSafeGitArgs';
import { toDiscoveryResponse, type RepoDiscoveryService } from '../git/RepoDiscoveryService';
import { normalizeRemoteUrl, repositoryIdentityChanged } from '@azito/shared';
import { urlHasEmbeddedCredentials } from '../git/urlHasEmbeddedCredentials';
import { sanitizeDiscoveredRemoteUrl } from '../../shared/sanitizeDiscoveredRemoteUrl';
import { visibleTo } from './visibleTo';
import { createWithFreeSlug, isNameTaken, isSlugTaken } from './projectSlug';
import type { ProjectClosing, ProjectClosingOptions } from './ProjectClosing';
import type { Window } from '../windows/Window';
import { resolveCanonicalRepositoryIdentity } from '../git/resolveCanonicalRepositoryIdentity';
import { LocalCloneTargetNotEmptyError, type LocalRepoCloneService } from '../git/LocalRepoCloneService';
// Issue #87 配信状態の可視化: the SAME prerequisite check an actual run
// performs (`performDistribution` delegates to it), reused read-only here so
// GET /api/projects/:id/servers can surface a misconfigured distribution
// target BEFORE a task is executed against it. Touches nothing but hub-local
// rows — no transport, no remote connection (see its own doc comment).
import { checkDistributionPreconditions, checkDistributionPrerequisites, type DistributionCredentialSource, type DistributionPrerequisiteStage, type DistributionRepositoryLookup } from '../tasks/execution/DistributionHelper';
import { resolveCliTokens, type CliTokenTarget } from '../git/providers/cliToken';
import type { FetchDistributionService } from '../git/hub-transfer/FetchDistributionService';
import type { IDistributionStateRepository } from '../git/hub-transfer/types';
import type { ProjectRepositoryCredential } from './Project';
import { registerRoute } from '../../shared/http/registerRoute';
import { requireOperator } from '../../shared/auth/requireOperator';

// ─── Types ───

export interface ProjectsRouteOptions {
  /**
   * Takes no more starts in the project and stops what runs of its threads; resolves with why it is not to be deleted, or
   * what deleting it leaves behind, and the call that takes starts again.
   */
  closeProject(projectId: number, options: ProjectClosingOptions): Promise<ProjectClosing>;
  projectRepo: IProjectRepository;
  projectServerRepo: IProjectServerRepository;
  taskRepo: ITaskRepository;
  gitProvider: GitProviderService;
  tmux: TmuxClient;
  muxDriverRegistry: MuxDriverRegistry;
  serverRepo: IServerRepository;
  /** Resolves a server's host OS (`hostProfileFor`). */
  transportFactory: TransportFactory;
  projectSecretRepo: SqliteProjectSecretRepository;
  /** Issue #28 Phase A後半: import-issue is a task-origination path too — see TaskOriginationService's own doc comment. */
  originationService: TaskOriginationService;
  // Issue #29 review (10th pass), Critical finding 1: the SAME per-server-name
  // mutex `modules/servers/routes.ts`'s PUT handler, `modules/tmux/routes/
  // sessions.ts`'s manual session/window/pane routes, and task-window
  // (re)creation already serialize the isolation false->true transition
  // against (see that mutex's own doc comment) — required here too, so this
  // route's project-session bootstrap can never build env from a `server`
  // row a concurrent transition has already superseded. See
  // ServerIsolationLock's doc comment in tasks/execution/WindowRotation.ts.
  serverIsolationMutex: KeyedMutex;
  repoDiscovery: RepoDiscoveryService;
  /** Issue #87 "クローンが壊れた設定を作る" fix: clones a registered repository directly into a `local`-type server's working directory (hub own filesystem) — the only server type distribution doesn't cover. */
  localRepoCloneService: LocalRepoCloneService;
  /** Whether "chat" on a window of the project moves its conversation into a chat. */
  movableToChat(window: Window): boolean;
  /** Read-only here (Issue #87 配信状態の可視化): the last-distribution record rendered by GET /api/projects/:id/servers. */
  distributionStateRepo: IDistributionStateRepository;
  /** Presence-checked only (Issue #87 配信状態の可視化) — the `service_not_wired` prerequisite stage. Never invoked from this module: distribution itself stays in the tasks module. */
  fetchDistributionService: FetchDistributionService | null;
}

/** Distribution facts GET /api/projects/:id/servers adds to each project-server row (Issue #87 配信状態の可視化). */
export interface ProjectServerDistributionInfo {
  /** `isDistributionRequired`'s verdict, or `null` when the referenced `servers` row is gone and it cannot be computed. */
  distributionRequired: boolean | null;
  distributionPrerequisite: {
    /**
     * `not_required` — distribution does not apply to this pairing;
     * `ok` — every hub-local precondition passes;
     * `failed` — a precondition failed, see `stage`;
     * `unknown` — the referenced `servers` row does not exist, so nothing can be decided.
     */
    status: 'not_required' | 'ok' | 'failed' | 'unknown';
    /** Machine-readable failure identifier for `status: 'failed'`, `null` otherwise. Clients localize from this — the internal message is deliberately NOT exposed (it can embed repository URLs / resolution details). */
    stage: DistributionPrerequisiteStage | null;
    /**
     * WHICH credential distribution would use, for `status: 'ok'` only
     * (`null` for every other status): `repository` = the repository's
     * stored PAT, `cli` = the hub's own `gh`/`glab` login.
     *
     * Exposed because the two are not equally durable — a `cli` credential
     * is the hub operator's ambient environment and disappears on `gh auth
     * logout` without any AZITO configuration changing. The credential
     * VALUE is never serialized.
     */
    credentialSource: DistributionCredentialSource | null;
  };
  /** The `distribution_state` row for (this server, its configured distribution repository). `null` = never distributed. */
  lastDistribution: { distributedAt: string; bundleType: 'full' | 'incremental'; lastDistributedSha: string } | null;
}

// ─── Plugin ───

/**
 * Why the fields a new or changed project takes are refused, or null. A project's `default_branch` feeds the same
 * `resolveBaseBranch`/`canonicalizeBaseBranch` chain (TaskExecutionEnv.ts) as a task's `base_branch` whenever a task does not
 * override it, so it gets the same rejection of `refs/...` / `origin/...` input (Issue #87); an empty string clears it
 * (auto-detection) and is exempt. A JSON body may send any type: a non-string is refused before it is used as one.
 */
function projectFieldsRefusal({ default_branch, icon, color }: { default_branch?: unknown; icon?: unknown; color?: unknown }): string | null {
  for (const [name, value] of Object.entries({ default_branch, icon, color })) {
    if (value !== undefined && value !== null && typeof value !== 'string') return `Invalid ${name}: must be a string`;
  }
  if (typeof default_branch !== 'string' || !default_branch) return null;
  const reason = rejectQualifiedBranchInput(default_branch);
  return reason ? `Invalid default_branch: ${reason}` : null;
}

const nameTaken = (name: string) => ({ error: `Another project is named ${name}`, code: 'name_taken' });
const slugTaken = (slug: string) => ({ error: `Another project uses the slug ${slug}`, code: 'slug_taken' });

const projectsRoutes: FastifyPluginCallback<ProjectsRouteOptions> = (fastify, opts, done) => {
  const { movableToChat, projectRepo, projectServerRepo, taskRepo, gitProvider, tmux, serverRepo, transportFactory, projectSecretRepo, originationService, serverIsolationMutex, repoDiscovery, localRepoCloneService, distributionStateRepo, fetchDistributionService, closeProject } = opts;
  const serverIsolationLock: ServerIsolationLock = { serverIsolationMutex, serverRepo };
  const SECRET_NAME_PATTERN = /^[A-Z0-9_]{1,64}$/;

  // ── GET /api/projects ──
  registerRoute(fastify, 'GET /api/projects', async (request) => {
    return projectRepo.findAll().map((p) => visibleTo(request.principal, p));
  });

  // ── POST /api/projects ──
  registerRoute(fastify, 'POST /api/projects', async (request, reply) => {
    const { name, slug, description, sidekick_prompt, default_branch, icon, color } = request.body as {
      name?: string;
      slug?: string;
      description?: string;
      sidekick_prompt?: string;
      default_branch?: string | null;
      icon?: string | null;
      color?: string | null;
    };
    if (!name) return reply.status(400).send({ error: 'Name required' });
    const given = slug?.trim();
    if (given && !/^[a-z0-9][a-z0-9-]*$/.test(given))
      return reply.status(400).send({ error: 'Slug must contain only lowercase letters, numbers, and hyphens' });
    const invalid = projectFieldsRefusal({ default_branch, icon, color });
    if (invalid) return reply.status(400).send({ error: invalid });
    const create = (taken: string): number => projectRepo.create(name, taken, description, sidekick_prompt, { defaultBranch: default_branch, icon, color });
    try {
      const id = given ? create(given) : createWithFreeSlug(name, create);
      return { ok: true as const, id };
    } catch (err: unknown) {
      if (isSlugTaken(err)) return reply.status(409).send(slugTaken(given!));
      if (isNameTaken(err)) return reply.status(409).send(nameTaken(name));
      return reply.status(500).send({ error: (err as Error).message });
    }
  });

  // ── GET /api/projects/:id ──
  registerRoute(fastify, 'GET /api/projects/:id',
    async (request, reply) => {
      const p = projectRepo.findById(parseInt(request.params.id, 10));
      if (!p) return reply.status(404).send({ error: 'Project not found' });
      return visibleTo(request.principal, { ...p, windows: p.windows.map((w) => ({ ...w, movableToChat: movableToChat(w) })) });
    },
  );

  // ── PUT /api/projects/:id ──
  registerRoute(fastify, 'PUT /api/projects/:id',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const existing = projectRepo.findById(id);
      if (!existing) return reply.status(404).send({ error: 'Project not found' });
      const { name, slug, description, repository_url, default_branch, sidekick_prompt, icon, color, default_unit_id } = request.body as {
        name?: string;
        slug?: string;
        description?: string;
        repository_url?: string;
        default_branch?: string;
        sidekick_prompt?: string;
        icon?: string | null;
        color?: string | null;
        default_unit_id?: number | null;
      };
      if (slug !== undefined) {
        const trimmed = slug.trim();
        if (!trimmed || !/^[a-z0-9][a-z0-9-]*$/.test(trimmed))
          return reply.status(400).send({ error: 'Slug must contain only lowercase letters, numbers, and hyphens' });
      }
      const invalid = projectFieldsRefusal({ default_branch, icon, color });
      if (invalid) return reply.status(400).send({ error: invalid });
      try {
        projectRepo.update(id, {
          name: name || existing.name,
          slug: slug !== undefined ? slug.trim() : existing.slug,
          description: description !== undefined ? description : existing.description,
          repositoryUrl:
            repository_url !== undefined ? repository_url : existing.repositoryUrl,
          defaultBranch:
            default_branch !== undefined ? default_branch : existing.defaultBranch,
          sidekickPrompt:
            sidekick_prompt !== undefined ? sidekick_prompt : existing.sidekickPrompt,
          icon: icon !== undefined ? icon : existing.icon,
          color: color !== undefined ? color : existing.color,
          defaultUnitId:
            default_unit_id !== undefined ? default_unit_id : existing.defaultUnitId,
        });
        return { ok: true as const };
      } catch (err: unknown) {
        if (isSlugTaken(err)) return reply.status(409).send(slugTaken(slug!.trim()));
        if (isNameTaken(err)) return reply.status(409).send(nameTaken(name!));
        return reply.status(500).send({ error: (err as Error).message });
      }
    },
  );

  // ── DELETE /api/projects/:id ──
  registerRoute(fastify, 'DELETE /api/projects/:id',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      if (!projectRepo.findById(id))
        return reply.status(404).send({ error: 'Project not found' });
      // Its threads go with it: a workflow conversation left working would have nothing to show it by.
      const { evenIfUnreachable } = (request.body ?? {}) as { evenIfUnreachable?: unknown };
      const closing = await closeProject(id, { evenIfUnreachable: evenIfUnreachable === true });
      try {
        if (closing.refused) return reply.status(409).send(closing.refused);
        projectRepo.delete(id);
        return { ok: true as const, ...(closing.leftBehind ? { leftBehind: closing.leftBehind } : {}) };
      } finally {
        closing.reopen();
      }
    },
  );

  // ── POST /api/projects/:id/repositories ──
  registerRoute(fastify, 'POST /api/projects/:id/repositories',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const project = projectRepo.findById(id);
      if (!project) return reply.status(404).send({ error: 'Project not found' });
      const { url, name, provider, owner, repo_name, token } = request.body as {
        url?: string; name?: string; provider?: string; owner?: string; repo_name?: string; token?: string;
      };
      if (!url) return reply.status(400).send({ error: 'URL required' });

      // Trim and treat a whitespace-only token as absent at the API
      // boundary: the frontend already trims, but this endpoint can be
      // called directly, and `if (token)` alone would let a
      // whitespace-only string overwrite an existing, working credential
      // (Issue #87 review, Important finding — whitespace-only token can
      // clobber an existing credential).
      const normalizedToken = typeof token === 'string' ? token.trim() : '';

      // Reuse an already-registered repository row for the same remote
      // (compared via normalizeRemoteUrl, the same identity check the bulk
      // endpoint's dedup already uses) instead of appending a duplicate.
      // The project wizard's "clone" mode used to always register a NEW
      // repository row with no token, even when the project already had a
      // row for the same URL carrying a working token — the wizard's own
      // row then had no credentials, so distribution to any non-local
      // server always failed with `no_token` (Issue #87 review, Important
      // finding 3). This makes the endpoint idempotent for any caller, not
      // just the wizard (ProjectSettings' manual "add repository" form uses
      // the same endpoint and gets the same protection).
      const normalized = normalizeRemoteUrl(url);
      const matches = project.repositories.filter((r) => normalizeRemoteUrl(r.url) === normalized);
      if (matches.length > 0) {
        // When more than one existing row matches the same remote (a
        // pre-existing duplicate), prefer a row that already carries a
        // credential over one that doesn't — `.find()`'s "first match"
        // used to pick whichever row happened to come first, which could
        // be the token-less one even though a usable, credentialed row
        // existed alongside it (Issue #87 review, Important finding 1).
        const existing = matches.find((r) => r.hasToken) ?? matches[0];
        // A matching row combined with a token THIS call was given must
        // persist that token, not just return the row as-is — otherwise
        // distribution keeps referencing a repository with no credential
        // (Issue #87 review, Important finding 1). This must apply
        // whenever a non-empty token is explicitly passed, not only when
        // the matched row had none: an operator who corrects a wrong
        // token and re-runs must have the correction actually persisted,
        // not silently dropped because `existing.hasToken` was already
        // true (Issue #87 review, Important finding — token correction
        // not reflected). A missing/empty token never touches the
        // existing credential (no accidental erasure).
        if (normalizedToken) {
          projectRepo.updateRepositoryToken(existing.id, normalizedToken);
        }
        return { ok: true as const, id: existing.id, reused: true };
      }

      const repoId = projectRepo.addRepository(
        id, url, name,
        (provider as RepositoryProvider) || 'github',
        owner, repo_name, normalizedToken || undefined,
      );
      return { ok: true as const, id: repoId, reused: false };
    },
  );

  // ── DELETE /api/projects/:id/repositories/:rid ──
  registerRoute(fastify, 'DELETE /api/projects/:id/repositories/:rid',
    async (request) => {
      projectRepo.removeRepository(
        parseInt(request.params.rid, 10),
        parseInt(request.params.id, 10),
      );
      return { ok: true as const };
    },
  );

  registerRoute(fastify, 'PUT /api/projects/:id/repositories/:rid', async (request, reply) => {
    const id = Number(request.params.id);
    const rid = Number(request.params.rid);
    const project = projectRepo.findById(id);
    if (!project) return reply.status(404).send({ error: 'Project not found' });
    if (!project.repositories.some((repo) => repo.id === rid)) return reply.status(404).send({ error: 'Repository not found' });
    const body = request.body as { url?: string; name?: string; provider?: RepositoryProvider; owner?: string; repo_name?: string; token?: string; clear_token?: boolean };
    if (body.url !== undefined && (!body.url.trim() || urlHasEmbeddedCredentials(body.url.trim()) || (URL.canParse(body.url.trim()) && !['http:', 'https:', 'ssh:', 'git:'].includes(new URL(body.url.trim()).protocol)))) return reply.status(400).send({ error: 'Invalid repository URL' });
    const previous = project.repositories.find((repo) => repo.id === rid)!;
    const nextUrl = body.url?.trim() ?? previous.url;
    const nextProvider = body.provider ?? previous.provider;
    const remoteChanged = repositoryIdentityChanged(previous, {
      url: nextUrl, provider: nextProvider,
      owner: body.owner ?? previous.owner, repoName: body.repo_name ?? previous.repoName,
    });
    const metadata = {
      url: body.url?.trim(), name: body.name, provider: body.provider,
      owner: body.owner, repoName: body.repo_name,
    };
    const token = remoteChanged || body.clear_token ? body.token?.trim() || null : body.token?.trim() || undefined;
    projectRepo.updateRepository(rid, id, { ...metadata, ...(token !== undefined ? { token } : {}) });
    return { ok: true as const };
  }, { preHandler: requireOperator('projects.repositories.update') });

  // ── GET /api/projects/:id/servers ──
  registerRoute(fastify, 'GET /api/projects/:id/servers',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const project = projectRepo.findById(id);
      if (!project)
        return reply.status(404).send({ error: 'Project not found' });
      const rows = projectServerRepo.findByProject(id);

      // Three bulk reads for the whole list, never one per row (Issue #87
      // 配信状態の可視化): the referenced `servers` in one query, all
      // `distribution_state` rows for the referenced repositories in one
      // query, and all referenced repositories (with their
      // credential-decryption outcome) in one more — regardless of how many
      // distinct repositories the servers point at.
      //
      // `findMetaByNames`, not `findAll()`: the latter maps every row through
      // `toEntity()`, which decrypts `agent_token`, so ONE server with an
      // undecryptable credential would 500 this listing — including for
      // projects that reference none of the affected servers. This route
      // needs only name/type/isolationIntent, so it reads only those columns
      // and never reaches `SecretBox.open()`. It is also scoped to the names
      // this project actually references rather than the whole table.
      const serversByName = new Map(
        serverRepo.findMetaByNames([...new Set(rows.map((r) => r.serverName))]).map((s) => [s.name, s]),
      );
      const repositoryIds = [...new Set(rows.map((r) => r.distributionRepositoryId).filter((v): v is number => v != null))];
      const stateKey = (serverName: string, repositoryId: number) => `${serverName}\u0000${repositoryId}`;
      const stateByKey = new Map(
        distributionStateRepo.findManyByRepositoryIds(repositoryIds).map((e) => [stateKey(e.serverName, e.repositoryId), e]),
      );
      // Bulk-loaded ONCE for every referenced repository, and deliberately
      // via `findRepositoryCredentialsByIds` rather than `findRepositoryById`:
      // the latter throws when a stored credential can no longer be decrypted,
      // which on a listing would turn one broken repository into a 500 for the
      // whole project. Here that becomes this row's `credential_unreadable`
      // stage and every other row still renders.
      const credentialsById = new Map<number, ProjectRepositoryCredential>(
        projectRepo.findRepositoryCredentialsByIds(repositoryIds).map((c) => [c.id, c]),
      );
      const lookupRepository = (rid: number): DistributionRepositoryLookup => {
        const credential = credentialsById.get(rid);
        if (!credential) return { status: 'no_token' };
        if (credential.credentialStatus === 'unreadable') return { status: 'unreadable' };
        if (!credential.token) return { status: 'no_token', repo: credential };
        return { status: 'ok', repo: credential, token: credential.token };
      };

      // Second stage of the documented two-stage token resolution
      // (`docs/ja/github-integration.md`): repositories with no PAT of their
      // own can still be distributed on the hub's `gh`/`glab` login.
      //
      // Resolved ASYNCHRONOUSLY here, once per distinct provider+host, and
      // handed to the synchronous per-row check below — never from inside
      // it. `checkDistributionPrerequisites` is rendered for every row of
      // this frequently-polled, read-only listing; a synchronous `gh`
      // invocation there would block the whole hub for the CLI's timeout per
      // uncached host.
      //
      // The target set is narrowed by the credential-free phase of the very
      // same check (`checkDistributionPreconditions`), so a CLI process is
      // spawned ONLY for a pairing that would actually distribute on that
      // credential (Issue #87 review follow-up): rows whose server row is
      // gone, whose distribution is not required at all, that have no
      // working directory or no/foreign target repository, and repositories
      // that already carry a PAT, all contribute no target.
      const cliTargets = new Map<string, CliTokenTarget>();
      for (const row of rows) {
        const server = serversByName.get(row.serverName);
        if (!server) continue;
        const preconditions = checkDistributionPreconditions({
          server,
          projectServer: row,
          project,
          workingDir: row.workingDirectory,
          fetchDistributionService,
        });
        if (!preconditions.required || !preconditions.ok) continue;
        const credential = credentialsById.get(preconditions.repositoryId);
        if (!credential || credential.credentialStatus === 'unreadable' || credential.token) continue;
        const identity = resolveCanonicalRepositoryIdentity(credential);
        if (!identity.ok) continue;
        const target = { provider: identity.identity.provider, host: identity.identity.host };
        cliTargets.set(`${target.provider}\u0000${target.host}`, target);
      }
      const cliToken = await resolveCliTokens(cliTargets.values());

      return rows.map((row): ProjectServer & ProjectServerDistributionInfo => {
        const state = row.distributionRepositoryId != null
          ? stateByKey.get(stateKey(row.serverName, row.distributionRepositoryId)) ?? null
          : null;
        const lastDistribution = state
          ? { distributedAt: state.distributedAt, bundleType: state.bundleType, lastDistributedSha: state.lastDistributedSha }
          : null;

        const server = serversByName.get(row.serverName);
        if (!server) {
          // The `servers` row this pairing names is gone — reported as
          // `unknown` rather than defaulted to "no distribution needed",
          // which would render a broken pairing as healthy.
          return { ...row, distributionRequired: null, distributionPrerequisite: { status: 'unknown', stage: null, credentialSource: null }, lastDistribution };
        }

        const prerequisites = checkDistributionPrerequisites({
          server,
          projectServer: row,
          project,
          workingDir: row.workingDirectory,
          lookupRepository,
          cliToken,
          fetchDistributionService,
        });
        // `prerequisites.message` is internal (it can embed the repository
        // URL / identity-resolution reason) and is deliberately dropped here
        // — only the machine-readable `stage` crosses the API boundary.
        const distributionPrerequisite: ProjectServerDistributionInfo['distributionPrerequisite'] =
          !prerequisites.required
            ? { status: 'not_required', stage: null, credentialSource: null }
            : prerequisites.ok
              ? { status: 'ok', stage: null, credentialSource: prerequisites.credentialSource }
              : { status: 'failed', stage: prerequisites.stage, credentialSource: null };

        // `prerequisites.required` IS `isDistributionRequired(server, row)` —
        // read off the same result rather than recomputing it, so the flag
        // and the verdict can never disagree.
        return { ...row, distributionRequired: prerequisites.required, distributionPrerequisite, lastDistribution };
      });
    },
  );

  // ── PUT /api/projects/:id/servers/:serverName ──
  registerRoute(fastify, 'PUT /api/projects/:id/servers/:serverName',
    async (request, reply) => {
      const projectId = parseInt(request.params.id, 10);
      const serverName = request.params.serverName;
      const project = projectRepo.findById(projectId);
      if (!project)
        return reply.status(404).send({ error: 'Project not found' });
      const body = (request.body ?? {}) as ProjectServerUpdateBody;
      const update = planProjectServerUpdate({ projectServerRepo, serverRepo, transportFactory }, project, serverName, body);
      if (update.refusal) return reply.status(400).send(update.refusal);
      projectServerRepo.upsert(update.save);

      const sessionCreated = await bootstrapWorkspaceSession(
        { serverRepo, muxDriverRegistry: opts.muxDriverRegistry, serverIsolationLock, log: request.log }, project, serverName,
      );
      return { ok: true as const, sessionCreated };
    },
  );

  // ── DELETE /api/projects/:id/servers/:serverName ──
  registerRoute(fastify, 'DELETE /api/projects/:id/servers/:serverName',
    async (request) => {
      projectServerRepo.remove(
        parseInt(request.params.id, 10),
        request.params.serverName,
      );
      return { ok: true as const };
    },
  );

  // ── Helper: resolve repo for remote-issues endpoints ──
  function resolveRepo(repoId: number, reply: any) {
    const repo = projectRepo.findRepositoryById(repoId);
    if (!repo || !repo.owner || !repo.repoName) {
      reply.status(400).send({ error: 'Repository with owner/repo_name required' });
      return null;
    }
    if (repo.provider !== 'github' && repo.provider !== 'gitlab') {
      reply.status(400).send({ error: 'Only GitHub and GitLab repositories are supported' });
      return null;
    }
    return repo;
  }

  // ── GET /api/projects/:id/remote-issues ──
  registerRoute(fastify, 'GET /api/projects/:id/remote-issues',
    async (request, reply) => {
      const project = projectRepo.findById(parseInt(request.params.id, 10));
      if (!project) return reply.status(404).send({ error: 'Project not found' });
      const repoId = parseInt(request.query.repo_id || '', 10);
      if (!repoId) return reply.status(400).send({ error: 'repo_id required' });
      const repo = resolveRepo(repoId, reply);
      if (!repo) return reply;
      try {
        const result = await gitProvider.listIssues(repo, {
          state: (request.query.state as 'open' | 'closed' | 'all') || 'open',
          page: parseInt(request.query.page || '1', 10),
          perPage: parseInt(request.query.per_page || '20', 10),
          fresh: request.query.fresh === '1',
        });
        return result;
      } catch (err: unknown) {
        return reply.status(502).send({ error: (err as Error).message });
      }
    },
  );

  // ── GET /api/projects/:id/remote-issues/search ──
  registerRoute(fastify, 'GET /api/projects/:id/remote-issues/search',
    async (request, reply) => {
      const project = projectRepo.findById(parseInt(request.params.id, 10));
      if (!project) return reply.status(404).send({ error: 'Project not found' });
      const repoId = parseInt(request.query.repo_id || '', 10);
      if (!repoId) return reply.status(400).send({ error: 'repo_id required' });
      const repo = resolveRepo(repoId, reply);
      if (!repo) return reply;
      const q = request.query.q || '';
      if (!q) return reply.status(400).send({ error: 'q (search query) required' });
      try {
        const issues = await gitProvider.searchIssues(repo, q);
        return { issues };
      } catch (err: unknown) {
        return reply.status(502).send({ error: (err as Error).message });
      }
    },
  );

  // ── GET /api/projects/:id/remote-issues/:number ──
  registerRoute(fastify, 'GET /api/projects/:id/remote-issues/:number',
    async (request, reply) => {
      const project = projectRepo.findById(parseInt(request.params.id, 10));
      if (!project) return reply.status(404).send({ error: 'Project not found' });
      const repoId = parseInt(request.query.repo_id || '', 10);
      if (!repoId) return reply.status(400).send({ error: 'repo_id required' });
      const repo = resolveRepo(repoId, reply);
      if (!repo) return reply;
      const issueNumber = parseInt(request.params.number, 10);
      if (!issueNumber) return reply.status(400).send({ error: 'Invalid issue number' });
      try {
        const issue = await gitProvider.getIssue(repo, issueNumber);
        return issue;
      } catch (err: unknown) {
        return reply.status(502).send({ error: (err as Error).message });
      }
    },
  );

  // ── GET /api/projects/:id/remote-pulls ──
  registerRoute(fastify, 'GET /api/projects/:id/remote-pulls',
    async (request, reply) => {
      const project = projectRepo.findById(parseInt(request.params.id, 10));
      if (!project) return reply.status(404).send({ error: 'Project not found' });
      const repoId = parseInt(request.query.repo_id || '', 10);
      if (!repoId) return reply.status(400).send({ error: 'repo_id required' });
      const repo = resolveRepo(repoId, reply);
      if (!repo) return reply;
      try {
        const result = await gitProvider.listPullRequests(repo, {
          state: (request.query.state as 'open' | 'closed' | 'all') || 'open',
          page: parseInt(request.query.page || '1', 10),
          perPage: parseInt(request.query.per_page || '20', 10),
          fresh: request.query.fresh === '1',
        });
        return result;
      } catch (err: unknown) {
        return reply.status(502).send({ error: (err as Error).message });
      }
    },
  );

  // ── GET /api/projects/:id/remote-pulls/:number ──
  registerRoute(fastify, 'GET /api/projects/:id/remote-pulls/:number',
    async (request, reply) => {
      const project = projectRepo.findById(parseInt(request.params.id, 10));
      if (!project) return reply.status(404).send({ error: 'Project not found' });
      const repoId = parseInt(request.query.repo_id || '', 10);
      if (!repoId) return reply.status(400).send({ error: 'repo_id required' });
      const repo = resolveRepo(repoId, reply);
      if (!repo) return reply;
      const prNumber = parseInt(request.params.number, 10);
      if (!prNumber) return reply.status(400).send({ error: 'Invalid pull request number' });
      try {
        const pr = await gitProvider.getPullRequest(repo, prNumber);
        return pr;
      } catch (err: unknown) {
        return reply.status(502).send({ error: (err as Error).message });
      }
    },
  );

  // ── POST /api/projects/:id/import-issue ──
  registerRoute(fastify, 'POST /api/projects/:id/import-issue',
    async (request, reply) => {
      const projectId = parseInt(request.params.id, 10);
      const project = projectRepo.findById(projectId);
      if (!project) return reply.status(404).send({ error: 'Project not found' });
      const { repo_id, issue_number, unit_id, self_review_max_attempts } = request.body as {
        repo_id?: number; issue_number?: number; unit_id?: number;
        self_review_max_attempts?: number;
      };
      if (!repo_id || !issue_number || !unit_id)
        return reply.status(400).send({ error: 'repo_id, issue_number, unit_id required' });
      const repo = resolveRepo(repo_id, reply);
      if (!repo) return reply;
      try {
        const issue = await gitProvider.getIssue(repo, issue_number);
        const source = repo.provider === 'gitlab' ? 'gitlab' : 'github';
        // Issue body content comes straight from an external tracker with no
        // human review yet — TaskOriginationService derives `inputTrust` from
        // `origin.kind` ('operator', since this route is operator-only by
        // omission — no `config.auth` declared) AND `source` together (Issue
        // #28 design v3 §5's fail-safe reversal of the original Issue #328
        // rule): 'github'/'gitlab' still lands on 'untrusted' regardless of
        // the operator origin. The execution gate (ExecutionGate.ts) treats
        // this the same as any GitHub/GitLab-sourced task regardless of what
        // `source`/`source_ref` end up being edited to later (Issue #328).
        const taskId = originationService.create({
          projectId,
          unitId: unit_id,
          serverName: null,
          title: issue.title,
          description: issue.body || null,
          status: 'open',
          currentPhase: null,
          selfReviewCount: 0,
          priority: 0,
          tmuxWindow: null,
          selfReviewMaxAttempts: self_review_max_attempts ?? null,
          requirePlanApproval: true,
          source,
          sourceRef: `${repo.owner}/${repo.repoName}#${issue_number}`,
          worktreePath: null,
          worktreeBranch: null,
          baseBranch: null,
          targetBranch: null,
          skipPr: false,
          workingDirectory: null,
          branch: null,
          planMarkdown: null,
          pendingQuestions: null,
          changedFiles: null,
          summaryJson: null,
          prUrl: null,
          agentSessionId: null,
          reviewSubagent: null,
          implementSubagent: null,
          sleepAfterPush: null,
          executionApprovedFingerprintHash: null,
          pendingOperation: null,
          pendingOperationWindowId: null,
          pendingOperationPriorStatus: null,
          pendingFollowUpBody: null,
          pendingFollowUpPhases: null,
        }, originFromPrincipal(request.principal), request.principal ?? OPERATOR_PRINCIPAL);
        return { ok: true as const, taskId, issue: { number: issue.number, title: issue.title } };
      } catch (err: unknown) {
        return reply.status(502).send({ error: (err as Error).message });
      }
    },
  );

  // ── GET /api/projects/:id/secrets ──
  registerRoute(fastify, 'GET /api/projects/:id/secrets', async (request, reply) => {
    const project = projectRepo.findById(Number(request.params.id));
    if (!project) return reply.status(404).send({ error: 'Project not found' });
    return projectSecretRepo.findByProject(project.id);
  });

  // ── POST /api/projects/:id/secrets ──
  registerRoute(fastify, 'POST /api/projects/:id/secrets', async (request, reply) => {
    const project = projectRepo.findById(Number(request.params.id));
    if (!project) return reply.status(404).send({ error: 'Project not found' });
    const body = request.body as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name : '';
    const value = typeof body.value === 'string' ? body.value : '';
    if (!name || !SECRET_NAME_PATTERN.test(name)) {
      return reply.status(400).send({ error: 'Invalid name: must match /^[A-Z0-9_]{1,64}$/' });
    }
    if (!value || value.length > 4096) {
      return reply.status(400).send({ error: 'Invalid value: must be 1-4096 characters' });
    }
    projectSecretRepo.upsert(project.id, name, value);
    return { ok: true as const };
  });

  // ── DELETE /api/projects/:id/secrets/:name ──
  registerRoute(fastify, 'DELETE /api/projects/:id/secrets/:name', async (request, reply) => {
    const project = projectRepo.findById(Number(request.params.id));
    if (!project) return reply.status(404).send({ error: 'Project not found' });
    const deleted = projectSecretRepo.remove(project.id, request.params.name);
    if (!deleted) return reply.status(404).send({ error: 'Secret not found' });
    return { ok: true as const };
  });

  // ── GET /api/projects/:id/servers/:serverName/discover-repositories ──
  registerRoute(fastify, 'GET /api/projects/:id/servers/:serverName/discover-repositories',
    async (request, reply) => {
      const projectId = parseInt(request.params.id, 10);
      const project = projectRepo.findById(projectId);
      if (!project) return reply.status(404).send({ error: 'Project not found' });

      const ps = projectServerRepo.find(projectId, request.params.serverName);
      if (!ps?.workingDirectory) {
        return reply.status(400).send({ error: 'Working directory not configured for this server environment' });
      }

      const srv = serverRepo.findByName(request.params.serverName);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      let discovered;
      try {
        discovered = await repoDiscovery.discover(srv, ps.workingDirectory);
      } catch (err) {
        // A scan that could not run must never be reported the same way as
        // a scan that found nothing (Issue #19 review, Important finding 5)
        // — surface it as an error, not an empty `repositories: []` list.
        // The thrown message may embed the raw working directory path but
        // never a remote URL (discover() fails before any `git remote -v`
        // output is read), so it is safe to log/return as-is.
        if (err instanceof GitNotFoundError) throw err;
        fastify.log.warn({ err, serverName: request.params.serverName }, 'repository discovery scan failed');
        return reply.status(502).send({ error: 'Failed to scan the working directory for git repositories' });
      }

      const existingUrls = new Set(
        (project.repositories || [])
          .map((r) => sanitizeDiscoveredRemoteUrl(r.url))
          .filter((u): u is string => u !== null)
          .map(normalizeRemoteUrl),
      );

      // Discovered remote URLs come straight from the server's git config
      // and may embed credentials (`https://user:token@host/repo.git`) —
      // strip them before this ever reaches the browser or the (plaintext)
      // `project_repositories.url` column (Issue #19 review, Important
      // finding 1). This must stay a URL `git clone` can actually use, so
      // it goes through `sanitizeDiscoveredRemoteUrl` (strips real
      // credentials only) rather than `redactGitUrlCredentials` (a
      // log-only helper that also drops the non-secret SSH `user@`
      // prefix and replaces anything it can't parse, e.g. a local-path
      // remote, with a fixed placeholder — Issue #19 later review round,
      // Important finding 1). Dedup against `existingUrls` uses the same
      // sanitized form so a credentialed vs. sanitized URL for the same
      // repo still matches. A remote that `sanitizeDiscoveredRemoteUrl`
      // cannot clean (structurally malformed) comes back as `null` and is
      // dropped from the response entirely rather than shown as a
      // placeholder string (Issue #19 3rd review round, Nit finding 2).
      // `toDiscoveryResponse` is shared with the project-independent
      // `GET /api/servers/:name/discover-repositories` endpoint so this
      // shaping logic (and its credential handling) exists in one place.
      const repositories = toDiscoveryResponse(discovered, existingUrls);

      return { repositories };
    },
  );

  // ── POST /api/projects/:id/servers/:serverName/clone-local ──
  // Issue #87 "クローンが壊れた設定を作る" fix: `local` is the hub itself and
  // is structurally excluded from hub-代行配信 (ExecuteTaskUseCase's
  // distribution gate), so a `local` environment's "clone" wizard step has
  // no other way to actually get code onto disk. Every other server type
  // instead relies on `distribute_code`/`distribution_repository_id` set on
  // the PUT .../servers/:serverName call — see that handler's own comments.
  registerRoute(fastify, 'POST /api/projects/:id/servers/:serverName/clone-local',
    async (request, reply) => {
      const projectId = parseInt(request.params.id, 10);
      const project = projectRepo.findById(projectId);
      if (!project) return reply.status(404).send({ error: 'Project not found' });

      const targetServer = serverRepo.findByName(request.params.serverName);
      if (!targetServer) return reply.status(404).send({ error: 'Server not found' });
      if (targetServer.type !== 'local') {
        return reply.status(400).send({ error: 'clone-local is only supported for a local-type server; other server types are provisioned via distribution instead' });
      }

      const body = (request.body ?? {}) as { repository_id?: number; target_directory?: string; branch?: string };
      if (typeof body.repository_id !== 'number') {
        return reply.status(400).send({ error: 'repository_id must be a number' });
      }
      if (typeof body.target_directory !== 'string' || !body.target_directory.trim()) {
        return reply.status(400).send({ error: 'target_directory is required' });
      }
      // Defense in depth (Issue #87 review, Important finding 2): the
      // wizard's own auto-derivation used to produce a bare basename
      // (`widgets`), which — resolved against the hub PROCESS's cwd rather
      // than any project root — could land in an unintended (possibly
      // unwritable, possibly wrong-permission) directory under a daemon/
      // release deployment. The frontend no longer does that, but this
      // endpoint must reject a relative target regardless of caller.
      if (!path.isAbsolute(body.target_directory.trim())) {
        return reply.status(400).send({ error: 'target_directory must be an absolute path' });
      }
      const branch = typeof body.branch === 'string' && body.branch.trim() ? body.branch.trim() : 'main';

      const repository = projectRepo.findRepositoryById(body.repository_id);
      if (!repository || !project.repositories.some((r) => r.id === repository.id)) {
        return reply.status(400).send({ error: 'repository_id must reference a repository belonging to this project' });
      }

      const identityResult = resolveCanonicalRepositoryIdentity(repository);
      if (!identityResult.ok) {
        return reply.status(400).send({ error: `Could not resolve a canonical repository identity: ${identityResult.reason}` });
      }

      try {
        await localRepoCloneService.clone(identityResult.identity, repository.token, branch, body.target_directory.trim());
      } catch (err) {
        if (err instanceof LocalCloneTargetNotEmptyError) {
          return reply.status(409).send({ error: err.message });
        }
        // LocalRepoCloneService already redacts any embedded credential
        // before the error reaches here — safe to surface as-is.
        fastify.log.warn({ err, projectId, serverName: request.params.serverName }, 'local repository clone failed');
        return reply.status(502).send({ error: err instanceof Error ? err.message : 'Local clone failed' });
      }

      return { ok: true as const };
    },
  );

  // ── POST /api/projects/:id/repositories/bulk ──
  registerRoute(fastify, 'POST /api/projects/:id/repositories/bulk',
    async (request, reply) => {
      const projectId = parseInt(request.params.id, 10);
      const project = projectRepo.findById(projectId);
      if (!project) return reply.status(404).send({ error: 'Project not found' });

      // A request sent with no body (or a non-object body, e.g. a bare
      // JSON string/array/null) leaves `request.body` as `undefined` —
      // accessing `.repositories` on it threw a TypeError and surfaced as
      // an unhandled 500 instead of the intended validation error
      // (Issue #19 review round 2, Minor finding 5).
      if (typeof request.body !== 'object' || request.body === null || Array.isArray(request.body)) {
        return reply.status(400).send({ error: 'JSON object body required' });
      }
      const body = request.body as Record<string, unknown>;
      const repositories = body.repositories;
      if (!Array.isArray(repositories)) {
        return reply.status(400).send({ error: 'repositories array required' });
      }

      // Reject the whole batch outright if any entry carries embedded
      // credentials — this endpoint writes into the plaintext
      // `project_repositories.url` column, and credentials belong only in
      // the existing encrypted `token` column (Important finding 1).
      for (const repo of repositories) {
        const url = typeof (repo as { url?: unknown })?.url === 'string' ? (repo as { url: string }).url.trim() : '';
        if (url && urlHasEmbeddedCredentials(url)) {
          return reply.status(400).send({ error: 'Repository URLs must not contain embedded credentials; use the token field instead' });
        }
      }

      const existingUrls = new Set(
        (project.repositories || [])
          .map((r) => sanitizeDiscoveredRemoteUrl(r.url))
          .filter((u): u is string => u !== null)
          .map(normalizeRemoteUrl),
      );

      let added = 0;
      let skipped = 0;
      const ids: number[] = [];
      for (const repo of repositories) {
        const rawUrl = typeof repo?.url === 'string' ? repo.url.trim() : '';
        if (!rawUrl) { skipped++; continue; }
        // Query-string/fragment credentials (`?token=...`, `#access_token=...`)
        // are not caught by the urlHasEmbeddedCredentials() rejection above
        // (it only inspects userinfo) — route every URL through the same
        // sanitizer used for discovered remotes before it reaches this
        // plaintext column (Issue #19 later review round, Important finding 1).
        const url = sanitizeDiscoveredRemoteUrl(rawUrl);
        // A structurally malformed scheme:// value cannot be sanitized and
        // comes back as `null` — reject just this entry (via the existing
        // `skipped` counter, matching how an empty url is already handled
        // above) rather than failing the whole batch or storing a
        // placeholder string as if it were a real, added repository
        // (Issue #19 3rd review round, Nit finding 2).
        if (url === null) { skipped++; continue; }
        if (existingUrls.has(normalizeRemoteUrl(url))) { skipped++; continue; }
        const name = typeof repo.name === 'string' ? repo.name : undefined;
        const provider = typeof repo.provider === 'string' ? repo.provider : undefined;
        const owner = typeof repo.owner === 'string' ? repo.owner : undefined;
        const repoName = typeof repo.repoName === 'string' ? repo.repoName : undefined;
        const repoId = projectRepo.addRepository(
          projectId,
          url,
          name,
          (provider as RepositoryProvider) || 'other',
          owner,
          repoName,
        );
        ids.push(repoId);
        existingUrls.add(normalizeRemoteUrl(url));
        added++;
      }

      // `ids` (Issue #87 review, Important finding 1): the caller (the
      // project-creation wizard) needs the ids of the rows THIS call just
      // created so a later retry — after editing an input that invalidates
      // the wizard's repository step — can delete exactly those rows before
      // re-registering, instead of leaving them as orphaned duplicates
      // (this endpoint is append-only, same as the single-repository POST).
      return { added, skipped, ids };
    },
  );

  done();
};

export default projectsRoutes;
