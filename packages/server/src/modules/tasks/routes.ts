import type { FastifyPluginCallback } from 'fastify';
import { HostProfileError } from '../../shared/os/hostProfile';
import type { ITaskRepository, Task, TaskRunUpdate } from './Task';
import { deriveInputTrust, validateTaskSourceFields } from './Task';
import type { TaskStatus } from './TaskStatus';
import type { IProjectRepository } from '../projects/Project';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import { resolveEffectiveInputPolicy } from '../projects/ProjectServer';
import type { IExecutionLogRepository } from './ExecutionLog';
import type { ExecuteTaskUseCase } from './execution/ExecuteTaskUseCase';
import type { IUnitRepository, SubagentConfig } from '../units/Unit';
import type { IServerRepository } from '../servers/Server';
import type { WorktreeServiceFactory } from '../git/WorktreeServiceFactory';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { IWindowRepository, Window } from '../windows/Window';
import type { RouteResponse } from '@azito/contract';
import type { WindowRespawnService } from '../windows/WindowRespawnService';
import type { TaskRestoreService } from './TaskRestoreService';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import { TaskCleanupService } from './TaskCleanupService';
import type { ThreadArchiveService } from '../threads/ThreadArchiveService';
import type { ThreadGate } from '../threads/ThreadGate';
import type { ThreadConversations } from '../threads/ThreadConversations';
import { visibleTo } from './visibleTo';
import { visibleWindow } from '../windows/visibleTo';
import { ThreadError } from '../threads/Thread';
import type { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { invalidStoredWorkingDirectoryReason, rejectQualifiedBranchInput } from '../git/assertSafeGitArgs';
import { hostPlatformOfServerName } from '../servers/hostPlatformOfServerName';
import type { HostPlatform } from '../../shared/os/hostEnv';
import { resolveTaskServerName, resolveMuxWorkspace, resolveUnitId } from './execution/TaskExecutionEnv';
import type { KillOutcome } from '../tmux/killOutcome';
import { muxWindowTarget } from '../tmux/muxWindowTarget';
import type { ExecResult } from '../servers/transport/ServerTransport';
import { replyToExecutionGateError } from './execution/ExecutionGate';
import { OutdatedStartError } from './execution/OutdatedStartError';
import { TaskNotFoundError } from './execution/TaskNotFoundError';
import { RunReplacedError } from '../../shared/runReplaced';
import { assertLegacyContinuation, replyToRunEngineError, RUN_ENGINE_UNSUPPORTED_CODE, RunEngineUnsupportedError } from '../runs/runEngine';
import { DuplicateAgentSessionError } from '../windows/DuplicateAgentSessionError';
import { hashExecutionManifest } from './execution/ExecutionManifest';
import { appendLogAndEmit, failAsyncTaskOperation } from './execution/AppendLog';
import { buildExecutionSnapshot } from './execution/ExecutionSnapshot';
import { decideExecutionApproval, decideExecutionPreApproval, resolvePendingApprovalManifest, type ApprovalOrigin } from './execution/ExecutionApprovalDecision';
import type { UnitTypeLoader } from '../sidekicks/UnitTypeLoader';
import type { SidekickPackageLoader } from '../sidekicks/SidekickPackageLoader';
import type { SqliteProjectSecretRepository } from '../projects/SqliteProjectSecretRepository';
import type { AuditLogService } from '../../shared/audit/AuditLogService';
import { isReadClient, OPERATOR_PRINCIPAL, type Principal } from '../../shared/auth/Principal';
import type { RouteAuthRequirement } from '../../shared/auth/routeAuth';
import { TaskOriginationService, originFromPrincipal } from './origination/TaskOriginationService';
import type { ITaskTokenRepository } from './tokens/TaskToken';
import { isValidModelId } from '@azito/shared';
import { taskWindowRef } from '../tmux/windowIdentity';
import { resolveStoredWindowKind } from '../tmux/storedWindowKind';
import { registerRoute } from '../../shared/http/registerRoute';

function parseSubagentConfigInput(raw: unknown, fieldName: string): SubagentConfig | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object') throw new Error(`${fieldName} must be an object`);
  const obj = raw as Record<string, unknown>;
  if (typeof obj['enabled'] !== 'boolean') throw new Error(`${fieldName}.enabled must be boolean`);
  if (typeof obj['provider'] !== 'string') throw new Error(`${fieldName}.provider must be string`);
  if (typeof obj['model'] !== 'string') throw new Error(`${fieldName}.model must be string`);
  if (obj['model'] && !isValidModelId(obj['model'] as string)) {
    throw new Error(`${fieldName}.model contains invalid characters`);
  }
  if (obj['enabled'] && (!obj['provider'] || !obj['model'])) {
    throw new Error(`${fieldName}: provider and model are required when enabled is true`);
  }
  return { enabled: obj['enabled'], provider: obj['provider'], model: obj['model'] };
}

/**
 * `platform` is the OS of the host the task's paths belong to, or null when that server is not known yet (the task's server is
 * chosen later from its unit or project): the paths are then accepted when valid on any OS.
 */
export function validateGitFields(body: Record<string, unknown>, platform: HostPlatform | null): string | null {
  for (const key of ['base_branch', 'branch', 'target_branch'] as const) {
    const v = body[key];
    if (v == null || v === '') continue;
    if (typeof v !== 'string') return `Invalid ${key}`;
    // `rejectQualifiedBranchInput` (assertSafeGitArgs.ts) covers the branch
    // pattern itself plus the two qualifiers that must never reach a new
    // branch-shaped field: a fully-qualified ref (`refs/heads/main` bypasses
    // branch-name equality checks downstream, e.g. ExecuteTaskUseCase's
    // stale-local-branch guard, and resolves differently in `git worktree
    // add` than a plain branch name — Issue #87 third-party review, 9th
    // round, Important finding 1) and a remote-qualified name (`origin/main`
    // used to resolve to the nonexistent ref `origin/origin/main` once fetch
    // distribution prepended `origin/` again — Issue #87 third-party review,
    // 10th round, Important finding 1). This is an input-boundary check
    // only — it does not run against already-stored task values, so a task
    // saved before this check existed keeps executing (TaskExecutionEnv.
    // canonicalizeBaseBranch normalizes those at resolve time instead).
    const reason = rejectQualifiedBranchInput(v);
    if (reason) return `Invalid ${key}: ${reason}`;
  }
  for (const key of ['working_directory', 'worktree_path'] as const) {
    const v = body[key];
    if (v == null || v === '') continue;
    if (typeof v !== 'string') return `Invalid ${key}`;
    const reason = invalidStoredWorkingDirectoryReason(platform, v);
    if (reason) return `Invalid ${key}: ${reason}`;
  }
  return null;
}

// ─── Types ───

export interface TasksRouteOptions {
  taskTempFiles: TaskTempFiles;
  taskRepo: ITaskRepository;
  muxDriverRegistry: MuxDriverRegistry;
  projectRepo: IProjectRepository;
  projectServerRepo: IProjectServerRepository;
  logRepo: IExecutionLogRepository;
  executeTaskUseCase: ExecuteTaskUseCase;
  unitRepo: IUnitRepository;
  serverRepo: IServerRepository;
  worktreeServiceFactory: WorktreeServiceFactory;
  transportFactory: TransportFactory;
  windowRepo: IWindowRepository;
  respawnService: WindowRespawnService;
  taskRestoreService: TaskRestoreService;
  unitTypeLoader: UnitTypeLoader;
  // Needed by GET /api/tasks/:id/execution-approval to resolve the same
  // execution manifest resolveExecutionManifest() produces for the gate
  // check itself (Issue #328/#51) — see that endpoint's comment for why a
  // second, hand-rolled resolution would risk showing the approver
  // something other than what actually gets hashed/executed.
  sidekickLoader: SidekickPackageLoader;
  projectSecretRepo: SqliteProjectSecretRepository;
  auditLogService: AuditLogService;
  /** Issue #28 Phase A後半: the sole task-creation funnel — see TaskOriginationService's own doc comment. */
  originationService: TaskOriginationService;
  threadArchiveService: ThreadArchiveService;
  threadGate: ThreadGate;
  /** The conversations a deleted task leaves behind are given threads of their own. */
  threadConversations: Pick<ThreadConversations, 'adoptLoose'>;
  /** Issue #28 third-party review fix: POST /api/tasks/:id/children resolves the calling task principal's active window generation here to scope its rate limit — see getActiveGeneration's doc comment. */
  taskTokenRepo: ITaskTokenRepository;
  /**
   * Issue #28 review Important finding: POST /api/tasks/:id/retry used to
   * clear `task.tmuxWindow` without killing the abandoned tmux window or
   * revoking its task-token generation — the pane kept running with a
   * still-valid token, and losing the `tmuxWindow` reference meant the next
   * execution's kill-and-rotate (createRotatedWindow, via
   * confirmOldWindowGone) had nothing left to find and kill either. Mirrors
   * `destroyPrimaryTaskWindow` (registered the same way for sessionsRoutes in
   * buildServer.ts) instead of taking a `TaskPaneEnvironmentService`
   * directly, so this module only depends on the one function it actually
   * calls.
   *
   * Second-round finding: the kill and the revoke must run inside the SAME
   * per-task lock (`runExclusiveForTask`, via `destroyPrimaryTaskWindow`) —
   * retry previously killed the window and revoked its token as two
   * separate, unlocked steps, leaving a gap a concurrent respawn could land
   * a fresh generation into before the blanket revoke ran, which would then
   * wrongly take that new generation out too.
   */
  destroyPrimaryTaskWindow: (
    taskId: number,
    windowName: string,
    /** See sessionsRoutes' `destroyPrimaryTaskWindow` option — same pass-through purpose (supervisor launch expiry). */
    serverName: string,
    target: string,
    reason: string,
    kill: () => Promise<ExecResult>,
    onDestroyed: () => void,
  ) => Promise<KillOutcome>;
  /**
   * Issue #29 Step 3a: needed by GET /api/tasks/:id/execution-approval to
   * compute `allowDegradedReason` via `resolveEffectiveInputPolicy()` —
   * the SAME flag ExecuteTaskUseCase/PhaseLoopRunner/TaskRestoreService/
   * WindowRespawnService are constructed with (see app/wiring.ts), so the
   * approval screen's degradation reason never drifts from what the actual
   * gate re-check will decide at execution time.
   */
  scopedAuthEnabled: boolean;
}

/** A task principal reaches the task routes opened to it (packages/contract/src/access.ts) for its own task only. */
const ownTask: NonNullable<RouteAuthRequirement['condition']> = (principal: Principal, request) => {
  const id = Number((request.params as { id: string }).id);
  return Number.isInteger(id) && principal.id === id;
};

/**
 * Per-run cap on POST /api/tasks/:id/children when the caller is a task
 * principal (Issue #28 design v3 §4: "実行あたり件数制限N=20") — scoped to the
 * parent's CURRENT active window generation via
 * `countChildrenInGeneration`/`getActiveGeneration` (Issue #28 third-party
 * review fix: the original implementation counted the parent's entire
 * lifetime child count, so a parent that crossed 20 children across several
 * follow-up runs could never spawn another child again, in ANY future run).
 */
const MAX_CHILDREN_PER_GENERATION = 20;

/**
 * Looser lifetime cap applied when an OPERATOR principal calls POST
 * /api/tasks/:id/children directly (Issue #28 third-party review fix): an
 * operator call has no window generation to scope a per-run limit to (see
 * `Task.createdViaGeneration`'s doc comment), so this path can't reuse
 * `MAX_CHILDREN_PER_GENERATION`'s per-run reset — but leaving it fully
 * unbounded would let a compromised/scripted operator credential spawn
 * unlimited child tasks. 100 is deliberately generous relative to the N=20
 * per-run task-principal cap (an operator is a human/trusted-credential
 * caller, not an autonomous agent looping on its own output) while still
 * being a real ceiling.
 */
const MAX_CHILDREN_PER_PARENT_OPERATOR = 100;

// ─── Plugin ───

/**
 * Fields kept out of the task *list* response. Each is a full document
 * (plan, description, summary, changed-file list) that only the detail panel
 * renders, and at a few hundred tasks they made up ~97% of the payload —
 * enough to dominate first paint on mobile networks. `GET /api/tasks/:id`
 * still returns the complete record; the panel fetches it when opened.
 */
const LIST_OMITTED_FIELDS = ['planMarkdown', 'description', 'summaryJson', 'changedFiles'] as const;

/** The fields of `Task` that belong to the hub's own checks and are in no answer about a task. */
const INTERNAL_TASK_FIELDS = ['runEngine', 'runStarted'] as const;

function toTaskResponse(task: Task): Omit<Task, (typeof INTERNAL_TASK_FIELDS)[number]> {
  const response: Partial<Task> = { ...task };
  for (const field of INTERNAL_TASK_FIELDS) delete response[field];
  return response as Omit<Task, (typeof INTERNAL_TASK_FIELDS)[number]>;
}

function toListItem(task: Task, windows: Window[]): RouteResponse<'GET /api/tasks'>[number] {
  const item: Record<string, unknown> = { ...toTaskResponse(task), windows };
  for (const field of LIST_OMITTED_FIELDS) delete item[field];
  return item as RouteResponse<'GET /api/tasks'>[number];
}

const tasksRoutes: FastifyPluginCallback<TasksRouteOptions> = (fastify, opts, done) => {
  const { taskRepo, muxDriverRegistry, projectRepo, projectServerRepo, logRepo, executeTaskUseCase, unitRepo, serverRepo, worktreeServiceFactory, transportFactory, windowRepo, respawnService, taskRestoreService, unitTypeLoader, sidekickLoader, projectSecretRepo, auditLogService, originationService, taskTokenRepo, destroyPrimaryTaskWindow, scopedAuthEnabled, taskTempFiles, threadArchiveService, threadGate, threadConversations } = opts;
  /** The OS of a task input's server, or null when no known server is named (see validateGitFields). */
  const hostPlatformOfServer = (serverName: unknown): HostPlatform | null => hostPlatformOfServerName(serverRepo, transportFactory, serverName);
  const taskCleanupService = new TaskCleanupService({ serverRepo, worktreeServiceFactory, transportFactory, projectServerRepo, projectRepo, muxDriverRegistry, windowRepo, logRepo, taskTempFiles });

  // ── GET /api/tasks ──
  registerRoute(fastify, 'GET /api/tasks', async (request) => {
    const { project_id, status, unit_id } = request.query;
    let tasks: Task[];
    if (project_id) {
      tasks = taskRepo.findByProject(parseInt(project_id, 10));
    } else if (unit_id) {
      tasks = taskRepo.findByUnit(parseInt(unit_id, 10));
    } else if (status) {
      tasks = taskRepo.findByStatus(status as TaskStatus);
    } else {
      tasks = taskRepo.findAll();
    }
    const windowsByTask = windowRepo.findByTaskIds(tasks.map((t) => t.id));
    return tasks.map((t) => toListItem(visibleTo(request.principal, taskRepo, t), (windowsByTask.get(t.id) ?? []).map((w) => visibleWindow(request.principal, windowRepo, w.id, w))));
  });

  // ── POST /api/tasks ──
  registerRoute(fastify, 'POST /api/tasks', async (request, reply) => {
    const {
      project_id,
      unit_id,
      server_name,
      title,
      description,
      priority,
      tmux_window,
      self_review_max_attempts,
      source,
      source_ref,
      require_plan_approval,
      base_branch,
      target_branch,
      skip_pr,
      working_directory,
      branch,
      changed_files,
      pr_url,
      review_subagent,
      implement_subagent,
      sleep_after_push,
    } = request.body as Record<string, unknown>;
    const gitError = validateGitFields(request.body as Record<string, unknown>, hostPlatformOfServer(server_name));
    if (gitError) return reply.status(400).send({ error: gitError });
    if (!project_id || !title)
      return reply.status(400).send({ error: 'project_id, title required' });
    if (!projectRepo.findById(project_id as number))
      return reply.status(404).send({ error: 'Project not found' });
    // Validates source/source_ref BEFORE deriveInputTrust() reads them below
    // (third-party review, task/328 follow-up) — see validateTaskSourceFields'
    // doc comment for why an unvalidated `source` can silently defeat the
    // untrusted-origin execution gate.
    const sourceFields = validateTaskSourceFields(source, source_ref);
    if ('error' in sourceFields) return reply.status(400).send({ error: sourceFields.error });
    try {
      const reviewSubagent = parseSubagentConfigInput(review_subagent, 'review_subagent');
      const implementSubagent = parseSubagentConfigInput(implement_subagent, 'implement_subagent');
      // input_trust is deliberately NOT read from request.body — see Task.ts.
      // It is DERIVED from `source` via deriveInputTrust() (Issue #328
      // hardening) — the same function POST /api/projects/:id/import-issue
      // uses — rather than hardcoded 'trusted'. The browser's actual
      // GitHub-issue-import flow (IssueDetailPanel -> TaskForm) posts here,
      // to this endpoint, with `source: 'github'`; the previous hardcoded
      // 'trusted' silently bypassed the execution gate for every task
      // created that way. A caller-supplied `source` therefore now decides
      // trust, not the endpoint used to reach this route.
      const resolvedSource = sourceFields.source ?? 'local';
      // This route has no `config.auth` declaration, so it default-denies
      // any non-operator principal (Issue #28 design v3 §4: "通常の POST
      // /api/tasks は task principal から不可のまま") — request.principal is
      // still 'task'-classed here in AZITO_SCOPED_AUTH compat mode (the
      // onRequest hook audits, not blocks, while the flag is off), so origin
      // is still derived honestly from the actual caller rather than
      // hardcoded to 'operator'.
      const id = originationService.create({
        projectId: project_id as number,
        unitId: (unit_id as number) ?? null,
        serverName: (server_name as string) ?? null,
        title: title as string,
        description: (description as string) ?? null,
        status: 'open',
        currentPhase: null,
        selfReviewCount: 0,
        priority: (priority as number) ?? 0,
        tmuxWindow: (tmux_window as string) ?? null,
        selfReviewMaxAttempts: self_review_max_attempts != null ? (self_review_max_attempts as number) : null,
        requirePlanApproval: require_plan_approval !== false,
        source: resolvedSource,
        sourceRef: sourceFields.sourceRef ?? null,
        worktreePath: null,
        worktreeBranch: null,
        baseBranch: (base_branch as string) ?? null,
        targetBranch: (target_branch as string) ?? null,
        skipPr: !!skip_pr,
        workingDirectory: (working_directory as string) || null,
        branch: (branch as string) ?? null,
        planMarkdown: null,
        pendingQuestions: null,
        changedFiles: (changed_files as string) ?? null,
        summaryJson: null,
        prUrl: (pr_url as string) ?? null,
        agentSessionId: null,
        reviewSubagent,
        implementSubagent,
        sleepAfterPush: sleep_after_push != null ? !!sleep_after_push : null,
        executionApprovedFingerprintHash: null,
        pendingOperation: null,
        pendingOperationWindowId: null,
        pendingOperationPriorStatus: null,
        pendingFollowUpBody: null,
        pendingFollowUpPhases: null,
      }, originFromPrincipal(request.principal), request.principal ?? OPERATOR_PRINCIPAL);
      return { ok: true as const, id };
    } catch (err: unknown) {
      return reply.status(500).send({ error: (err as Error).message });
    }
  });

  // ── GET /api/tasks/:id ──
  registerRoute(fastify, 'GET /api/tasks/:id',
    async (request, reply) => {
      const t = taskRepo.findById(parseInt(request.params.id, 10));
      if (!t) return reply.status(404).send({ error: 'Task not found' });
      // A row the lists do not show (a chat's thread that never ran) is not there for a `read` client.
      if (isReadClient(request.principal)) {
        const thread = taskRepo.findThreadTask(t.id)!;
        if (thread.threadOrigin !== null && !thread.hasRun) return reply.status(404).send({ error: 'Task not found' });
      }

      const windows = windowRepo.findByTask(t.id);

      let paneAlive: boolean | null = null;
      if (t.tmuxWindow) {
        const resolvedServerName = resolveTaskServerName(t, projectServerRepo);
        const srv = resolvedServerName ? serverRepo.findByName(resolvedServerName) : null;
        if (resolvedServerName && srv) {
          try {
            const driver = muxDriverRegistry.resolve(srv);
            const primaryWin = windows.find((w) => w.isPrimary);
            const ref = taskWindowRef(t, primaryWin?.muxRef ? primaryWin : undefined, resolveMuxWorkspace(t.projectId, resolvedServerName, projectServerRepo), await resolveStoredWindowKind(muxDriverRegistry, srv, primaryWin, resolveMuxWorkspace(t.projectId, resolvedServerName, projectServerRepo), t.tmuxWindow), { tmuxPrefersPrimary: true });
            if (ref) paneAlive = await driver.windowExists(srv, ref);
          } catch (err) {
            // A mux that cannot be asked (daemon down, unreachable agent, tmux not answering) makes liveness unknown,
            // not the whole task unreadable. Likewise a window that exists in both muxes of a server whose data carries no mux_ref (#313).
            request.log.warn(`paneAlive unknown for task ${t.id}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }

      let unitTypeInfo: { name: string; phases: Array<{ name: string; label: string }> } | null = null;
      const project = projectRepo.findById(t.projectId);
      const resolvedUnitId = resolveUnitId(t, project);
      if (resolvedUnitId !== null) {
        const unit = unitRepo.findById(resolvedUnitId);
        if (unit) {
          const ut = unitTypeLoader.get(unit.unitType);
          if (ut) {
            unitTypeInfo = { name: ut.name, phases: ut.phases.map((p) => ({ name: p.name, label: p.label })) };
          }
        }
      }

      return { ...toTaskResponse(visibleTo(request.principal, taskRepo, t)), paneAlive, windows: windows.map((w) => visibleWindow(request.principal, windowRepo, w.id, w)), unitType: unitTypeInfo };
    },
    { condition: ownTask },
  );

  // ── GET /api/tasks/:id/execution-approval ──
  //
  // What a human needs to see to approve/deny the untrusted-input execution
  // gate (Issue #51/#328) — the browser previously had no way to fetch this,
  // so an untrusted task blocked on `pending_approval` had no path forward
  // from the UI at all.
  //
  // Resolved through resolveExecutionManifest() — the SAME function the
  // approve-execution handler below hashes and gates on — rather
  // than a second, hand-rolled resolution. Two resolution paths for "what
  // will this task do" is exactly how earlier ExecutionManifest.ts review
  // rounds found drift bugs (see that file's module doc comment); this
  // endpoint reuses the same resolution and only reshapes it for display.
  //
  // 404 for a task that is not currently `pending_approval`: this resource
  // represents a live approval decision, not a historical record of one —
  // there is nothing meaningful to approve/deny once the task has moved on
  // (approved-and-running, denied-and-failed, or never gated at all), and a
  // stale UI polling this after the human already acted elsewhere should see
  // "gone", not a manifest for a decision that no longer applies.
  registerRoute(fastify, 'GET /api/tasks/:id/execution-approval',
    async (request, reply) => {
      const task = taskRepo.findById(parseInt(request.params.id, 10));
      if (!task) {
        return reply.status(404).send({ error: 'Task is not pending execution approval' });
      }
      // Creation-time pre-approval window (task/328 follow-up, part A):
      // a freshly created untrusted task that has NEVER been gate-blocked
      // (still status='open', pending_operation NULL) also has a live
      // manifest to display/approve — the create-form's own
      // create-then-pre-approve flow (TaskFormView) fetches this exact
      // response right after POST /api/tasks, the same way the
      // pending_approval panel does. Every other status still 404s
      // unchanged — this is additive, not a relaxation of the existing
      // pending_approval-only guard.
      const isPreApprovable = task.inputTrust === 'untrusted' && task.status === 'open' && task.pendingOperation === null;
      if (task.status !== 'pending_approval' && !isPreApprovable) {
        return reply.status(404).send({ error: 'Task is not pending execution approval' });
      }

      // Resolved via resolvePendingApprovalManifest() — the SAME helper
      // decideExecutionApproval() calls to re-resolve/re-hash at approval
      // time (Issue #328 fourteenth-round review). Before this helper
      // existed, this GET handler always resolved the non-respawn manifest,
      // while the approval handler resolved a DIFFERENT manifest whenever
      // `pendingOperation === 'respawn'` — so the fingerprint shown here
      // could never match what POST re-hashed, and respawn approval was
      // permanently stuck at `fingerprint_mismatch`. A missing respawn
      // window throws rather than silently falling back to the wrong
      // manifest; surfaced here as a 409, not a display of stale/incorrect
      // data.
      let manifest: Awaited<ReturnType<typeof resolvePendingApprovalManifest>>['manifest'];
      let unit: Awaited<ReturnType<typeof resolvePendingApprovalManifest>>['unit'];
      let serverName: Awaited<ReturnType<typeof resolvePendingApprovalManifest>>['serverName'];
      let projectServer: Awaited<ReturnType<typeof resolvePendingApprovalManifest>>['projectServer'];
      try {
        ({ manifest, unit, serverName, projectServer } = await resolvePendingApprovalManifest(task, {
          unitRepo, projectRepo, projectServerRepo, serverRepo, projectSecretRepo, unitTypeLoader, sidekickLoader, windowRepo, transportFactory,
        }));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return reply.status(409).send({ error: message, code: 'pending_operation_window_missing' });
      }

      // Secret NAMES for display only — resolveExecutionManifest()
      // deliberately hashes only a digest of the sorted name set (see
      // ExecutionManifest.ts's `secrets.namesDigest` doc comment: plaintext
      // names, let alone values, are not something the approval hash itself
      // needs to carry). The approval screen needs the actual names, not a
      // digest a human can't read, so they're read here directly from the
      // same repository/query resolveExecutionManifest() reads its digest
      // input from — not a differently-scoped or differently-filtered read.
      //
      // Empty for an isolation_intent=1 server (Issue #29 Step 1): this list
      // must reflect what TaskPaneEnvironmentService.buildEnvForNewWindow
      // will ACTUALLY inject, not what the project merely has configured —
      // an isolated server never receives AZITO_SECRET_* at all (see that
      // method's isolation-intent skip), so showing names here would be a
      // display/reality mismatch a human approver would reasonably read as
      // "these are the secrets this run will have".
      const resolvedServer = serverName ? serverRepo.findByName(serverName) : null;
      const secretNames = resolvedServer?.isolationIntent
        ? []
        : projectSecretRepo.findByProject(task.projectId).map((s) => s.name).sort();

      // Issue #29 Step 3a: same resolveEffectiveInputPolicy() call every
      // execution entry point makes — shown here so a human looking at the
      // approval screen can see WHY this task landed on pending_approval
      // despite the project server being configured for 'allow' (rather than
      // silently looking identical to an ordinary 'manual-approval' block).
      // `null` when the requested policy was never 'allow' in the first
      // place (nothing to explain).
      const effectivePolicy = resolveEffectiveInputPolicy(projectServer, resolvedServer, scopedAuthEnabled);

      // What is shown is kept: when the source changed since the last look, this is a new snapshot and the approval is asked
      // of it (an approval names the fingerprint it was shown).
      taskRepo.recordSnapshot(taskRepo.currentRun(task.id), buildExecutionSnapshot(manifest, task.sourceRef, sidekickLoader));

      return {
        taskId: task.id,
        title: task.title,
        description: task.description,
        inputTrust: task.inputTrust,
        pendingOperation: task.pendingOperation,
        inputPolicy: projectServer?.inputPolicy ?? null,
        allowDegradedReason: effectivePolicy.allowDegradedReason,
        // Fingerprint of the manifest THIS RESPONSE displays (Issue #328
        // review fix 1) — the client must send it back unchanged with
        // POST /api/tasks/:id/approve-execution's `approved: true`. The
        // approval handler re-resolves and re-hashes the manifest at the
        // moment of approval and rejects with 409 if it no longer matches
        // this value, closing the TOCTOU window between a human reading
        // this screen and clicking approve (task/Unit/Sidekick/server/
        // secrets could otherwise be edited out from under them in
        // between, with the stale screen never refreshing on its own).
        fingerprint: hashExecutionManifest(manifest),
        execution: {
          // Included alongside unitName for display — POST
          // /api/tasks/:id/approve-execution resolves the Unit itself (same
          // resolution used here) from the taskId alone, so this field is
          // shown, not addressed with. It is the RESOLVED Unit id — unlike
          // task.unitId, which is null whenever the task inherits the
          // project's defaultUnitId.
          unitId: unit?.id ?? null,
          unitName: unit?.name ?? null,
          serverName,
          workingDirectory: task.workingDirectory || manifest.server.workingDirectory,
          branches: manifest.branches,
          phases: manifest.phases.map((p) => {
            const sidekick = manifest.sidekicks.find((s) => s.phase === p.phase);
            return { phase: p.phase, sidekickName: sidekick?.name ?? null };
          }),
          repository: manifest.repository,
          // Issue #29 review, Critical finding 2: surfaced so the approval
          // screen can show a one-line "isolated — no secrets/tokens will be
          // injected" notice, matching what `secretNames` above already
          // reflects (empty for an isolated server).
          isolationIntent: manifest.server.isolationIntent,
          // Issue #63: true when auto-detection of the repository's default
          // branch failed (the approval screen already attempted detection
          // via resolveAndDetectBaseBranch). Surfaced so the approval screen
          // can warn that execution will fail without a configured base branch.
          baseBranchUnresolvable: manifest.branches.base === null,
        },
        secretNames,
        pendingFollowUpPreview: (() => {
          if (!task.pendingFollowUpBody) return null;
          const marker = '## User Instructions\n';
          const idx = task.pendingFollowUpBody.indexOf(marker);
          const userPart = idx >= 0 ? task.pendingFollowUpBody.slice(idx + marker.length) : task.pendingFollowUpBody;
          return userPart.slice(0, 200) + (userPart.length > 200 ? '…' : '');
        })(),
        pendingFollowUpPhases: task.pendingFollowUpPhases
          ? JSON.parse(task.pendingFollowUpPhases) as string[]
          : null,
      };
    },
  );

  // ── POST /api/tasks/:id/approve-execution ──
  //
  // Task-scoped approve/deny for the untrusted-input execution gate (Issue
  // #328 review fix 2) — the SOLE entry point (hardening follow-up: a prior
  // Unit-scoped POST /api/units/:id/approve-execution was removed because it
  // reached the exact same gate without requiring `fingerprint`, silently
  // defeating the TOCTOU close fix 1 below exists for). Addressed by taskId
  // alone (matching GET .../execution-approval above) rather than requiring
  // the task's resolved Unit id in the URL: a task whose Unit cannot be
  // resolved (no unit_id on the task AND no defaultUnitId on its project;
  // TaskRestoreService.restore's gate can block such a task, see its own doc
  // comment) still has to be at least deniable. This route resolves the Unit
  // itself — tolerating null, same as resolveExecutionManifest/
  // TaskRestoreService already do.
  //
  // Dispatches via decideExecutionApproval() — see that function's doc
  // comment for the full per-operation rationale. `fingerprint` (Issue #328
  // review fix 1) is REQUIRED whenever `approved` is true: this is the route
  // the browser approval screen submits to, and the whole point of fix 1 is
  // that an approval must be tied to the exact manifest the human looking at
  // that screen saw, not to whatever the CURRENT manifest happens to be.
  registerRoute(fastify, 'POST /api/tasks/:id/approve-execution',
    async (request, reply) => {
      const taskId = parseInt(request.params.id, 10);
      const task = taskRepo.findById(taskId);
      if (!task) return reply.status(404).send({ error: 'Task not found' });

      // Runtime-validated, not just type-asserted: this endpoint flips a
      // security gate, so a truthy-but-wrong `approved` (e.g. the string
      // "false" — truthy) must not slip through as approval.
      const body = request.body as { approved?: unknown; fingerprint?: unknown; origin?: unknown };
      if (typeof body.approved !== 'boolean') {
        return reply.status(400).send({ error: 'approved must be a boolean' });
      }
      if (body.approved && typeof body.fingerprint !== 'string') {
        return reply.status(400).send({ error: 'fingerprint is required when approving (fetch it from GET /api/tasks/:id/execution-approval)' });
      }
      // `origin` (task/328 follow-up, part B) — audit-only, see
      // ApprovalOrigin's doc comment. Validated as an enum, not passed
      // through as a free string: a caller cannot invent an unaudited-for
      // label, and this value is NEVER read by the approve/deny decision
      // below, only logged.
      let origin: ApprovalOrigin | undefined;
      if (body.origin !== undefined) {
        if (body.origin !== 'creation_form' && body.origin !== 'approval_panel' && body.origin !== 'mission_prompt') {
          return reply.status(400).send({ error: "origin must be 'creation_form', 'approval_panel', or 'mission_prompt'" });
        }
        origin = body.origin;
      }
      assertLegacyContinuation(task);

      const project = projectRepo.findById(task.projectId);
      const unitId = resolveUnitId(task, project);

      // Creation-time pre-approval window (task/328 follow-up, part A-2): a
      // freshly created untrusted task that has NEVER been gate-blocked
      // (still status='open', pending_operation NULL) takes a separate,
      // narrower path — decideExecutionPreApproval() — that records approval
      // WITHOUT dispatching anything (see that function's own doc comment
      // for why decideExecutionApproval() itself, which always dispatches
      // the pendingOperation it consumes, cannot be reused for this).
      // Denial is not meaningful here (nothing is blocked to deny) — the
      // caller falls through to the ordinary 400 below.
      if (task.status === 'open' && task.inputTrust === 'untrusted' && task.pendingOperation === null && body.approved) {
        const outcome = await decideExecutionPreApproval(
          { taskRepo, logRepo, unitRepo, projectRepo, projectServerRepo, serverRepo, projectSecretRepo, unitTypeLoader, sidekickLoader, events: executeTaskUseCase.events, transportFactory },
          { taskId, unitId, fingerprint: body.fingerprint as string, origin: origin ?? 'creation_form' },
          request.log,
        );
        return reply.status(outcome.status).send(outcome.body);
      }

      const outcome = await decideExecutionApproval(
        { taskRepo, logRepo, unitRepo, projectRepo, projectServerRepo, serverRepo, projectSecretRepo, unitTypeLoader, sidekickLoader, windowRepo, respawnService, executeTaskUseCase, taskRestoreService, threadArchiveService, auditLog: auditLogService, transportFactory },
        { taskId, unitId, approved: body.approved, fingerprint: body.approved ? (body.fingerprint as string) : undefined, origin, actor: request.principal ?? OPERATOR_PRINCIPAL },
        request.log,
      );
      // A restore that was approved, or is waiting again, took the archived mark off.
      threadArchiveService.conversationsReopened(taskId);
      return reply.status(outcome.status).send(outcome.body);
    },
  );

  // ── PUT /api/tasks/:id ──
  registerRoute(fastify, 'PUT /api/tasks/:id',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const existingAtStart = taskRepo.findById(id);
      if (!existingAtStart) return reply.status(404).send({ error: 'Task not found' });
      const { title, description, status, unit_id, server_name, priority, tmux_window, self_review_max_attempts, require_plan_approval, base_branch, target_branch, skip_pr, working_directory, branch, changed_files, pr_url, source, source_ref, review_subagent, implement_subagent, sleep_after_push, worktree_path, worktree_branch } =
        request.body as Record<string, unknown>;
      type PutResult = { ok: true } | { status: number; body: Record<string, unknown> };
      const applyUpdate = (): PutResult => {
        // Re-read here: a status change waited for the thread lock, and everything below (the pending-approval and trust checks) is
        // about what the row holds now, not what it held when the request arrived.
        const existing = taskRepo.findById(id);
        if (!existing) return { status: 404, body: { error: 'Task not found' } };
        const gitError = validateGitFields(request.body as Record<string, unknown>, hostPlatformOfServer(server_name === undefined ? existing.serverName : server_name));
        if (gitError) return { status: 400, body: { error: gitError } };
        // require_plan_approval must be validated as an actual boolean before
        // it is used for anything — otherwise `!!` coercion downstream would
        // let non-boolean falsy values (null/0/'') silently masquerade as
        // `false` and bypass the untrusted-origin gate below.
        if (require_plan_approval !== undefined && typeof require_plan_approval !== 'boolean') {
          return { status: 400, body: { error: 'require_plan_approval must be a boolean' } };
        }
        // Only the untrusted-input-gate direction is enforced here: an
        // untrusted task may not have its own plan-approval requirement turned
        // off (that would let it skip straight to unattended execution).
        // Turning it ON (true) is always allowed. `source`/`source_ref` remain
        // freely editable below (for /azt-link) — inputTrust itself is not
        // settable from this body at all, so this check is the only place
        // trust level constrains what else can change (Issue #328).
        if (existing.inputTrust === 'untrusted' && require_plan_approval === false) {
          return { status: 400, body: { error: 'require_plan_approval cannot be disabled for an untrusted-origin task' } };
        }
        // A `pending_approval` task's status may only change through
        // POST /api/tasks/:id/approve-execution (Issue #328 review round) —
        // that endpoint atomically clears pendingOperation/
        // pendingOperationWindowId/pendingOperationPriorStatus together with
        // the status transition (consumePendingApproval). Accepting an
        // arbitrary `status` here would let a client move the task to e.g.
        // 'open' or 'done' while leaving pendingOperation set: the approval
        // screen (GET .../execution-approval) rejects because status is no
        // longer 'pending_approval', and checkExecutionGate blocks any new
        // run because pendingOperation is still non-null — a permanently
        // stuck task neither the approval UI nor the gate can recover.
        // StatusDropdown already locks 'pending_approval' client-side
        // (frontend/src/components/task/StatusDropdown.tsx); this is the
        // server-side enforcement of the same rule. The escape hatch for "I
        // don't want to approve this" is already POST .../approve-execution
        // with `approved: false` (denial), which atomically clears the
        // pending state via the same consumePendingApproval() call — so no
        // new revoke endpoint is needed.
        if (existing.status === ('pending_approval' as TaskStatus) && status !== undefined) {
          return {
            status: 409,
            body: { error: `Task ${id} is pending_approval; its status cannot be changed via PUT. Approve or deny via POST /api/tasks/${id}/approve-execution (denial clears the pending approval).` },
          };
        }
        // A parent with active subthreads is archived through them first: changing only the parent would leave its active
        // children under an archived parent, where nothing may start them.
        if (status === 'archived' && threadGate.hasActiveChildren(id)) {
          return { status: 409, body: { error: `Task ${id} has active subthreads; archive them first`, code: 'has_active_subthreads' } };
        }
        // This write only sets the mark: conversations would go on under it.
        if (status === 'archived' && threadArchiveService.hasOpenConversations(id)) {
          return { status: 409, body: { error: `Task ${id} has open conversations; archive the task instead`, code: 'has_open_conversations' } };
        }
        // Same validation as POST /api/tasks (third-party review, task/328
        // follow-up) — see validateTaskSourceFields' doc comment.
        const sourceFields = validateTaskSourceFields(source, source_ref);
        if ('error' in sourceFields) return { status: 400, body: { error: sourceFields.error } };
        const changed = <T,>(value: unknown, convert: () => T): T | undefined => (value !== undefined ? convert() : undefined);
        const runChanges: TaskRunUpdate = {
          status: (status as TaskStatus) || undefined,
          tmuxWindow: changed(tmux_window, () => tmux_window as string),
          changedFiles: changed(changed_files, () => changed_files as string),
          prUrl: changed(pr_url, () => pr_url as string),
          worktreePath: changed(worktree_path, () => worktree_path as string),
          worktreeBranch: changed(worktree_branch, () => worktree_branch as string),
        };
        const runFieldsChanged = Object.values(runChanges).some((value) => value !== undefined);
        // The only exception is archiving alone: archive and deletion are outside this change. Any other write of run state
        // is refused before the task row is touched, so a steps run is left as it is.
        const archiveOnly = runChanges.status === 'archived'
          && Object.entries(runChanges).every(([field, value]) => field === 'status' || value === undefined);
        if (existing.runEngine === 'steps' && runFieldsChanged && !archiveOnly) {
          const err = new RunEngineUnsupportedError(id, existing.runEngine);
          return { status: 409, body: { error: err.message, code: RUN_ENGINE_UNSUPPORTED_CODE } };
        }
        const reviewSubagent = review_subagent !== undefined
          ? parseSubagentConfigInput(review_subagent, 'review_subagent')
          : undefined;
        const implementSubagent = implement_subagent !== undefined
          ? parseSubagentConfigInput(implement_subagent, 'implement_subagent')
          : undefined;
        // inputTrust is derived from the EFFECTIVE `source` (the incoming
        // value if provided, else the task's existing source) via the same
        // deriveInputTrust() used at creation — but floored at the task's
        // CURRENT trust level so it can only move trusted -> untrusted, never
        // back (Issue #328: "信頼度を上げる方向の遷移は実装しないこと"). A
        // task already 'untrusted' stays 'untrusted' even if `source` is
        // edited back to 'local' — otherwise that edit would be exactly the
        // bypass this gate exists to prevent.
        const effectiveSource = sourceFields.source !== undefined ? sourceFields.source : existing.source;
        // createdByKind is immutable (set once at origination — see Task.ts's
        // doc comment) and reused here unchanged; only `source` can move
        // between local/github/gitlab via this PUT.
        const nextInputTrust: Task['inputTrust'] =
          existing.inputTrust === 'untrusted' ? 'untrusted' : deriveInputTrust(existing.createdByKind, effectiveSource);
        // Fields not sent stay undefined: the repository keeps what the row holds (re-read under the lock).
        taskRepo.update(id, {
          title: title !== undefined ? ((title as string) || existing.title) : undefined,
          description: description as string | undefined,
          unitId: unit_id !== undefined ? ((unit_id as number | null) ?? null) : undefined,
          serverName: server_name !== undefined ? ((server_name as string | null) ?? null) : undefined,
          priority: priority as number | undefined,
          selfReviewMaxAttempts: self_review_max_attempts as number | undefined,
          requirePlanApproval: require_plan_approval as boolean | undefined,
          baseBranch: base_branch as string | undefined,
          targetBranch: target_branch as string | undefined,
          skipPr: skip_pr !== undefined ? !!(skip_pr as boolean) : undefined,
          workingDirectory: working_directory !== undefined ? ((working_directory as string) || null) : undefined,
          branch: branch as string | undefined,
          source: sourceFields.source,
          sourceRef: sourceFields.sourceRef,
          inputTrust: nextInputTrust !== existing.inputTrust ? nextInputTrust : undefined,
          reviewSubagent,
          implementSubagent,
          sleepAfterPush: sleep_after_push !== undefined ? (sleep_after_push != null ? !!sleep_after_push : null) : undefined,
        });
        if (runFieldsChanged) taskRepo.updateRun(taskRepo.currentRun(id), runChanges);
        return { ok: true };
      };
      try {
        // An archived task whose run is the new execution system's: its state is not written, only the thread is restored.
        if (existingAtStart.runEngine === 'steps' && existingAtStart.status === 'archived' && status !== undefined && status !== 'archived'
          && Object.keys(request.body as object).length === 1) {
          await threadArchiveService.unarchive(id);
          return { ok: true as const };
        }
        // A status is written in the thread lock: a start or an archive in progress must not find it changed. Any other edit does
        // not wait for one: it reads and writes the row without a gap in between.
        const result = status === undefined
          ? applyUpdate()
          : status === 'archived'
            ? await threadGate.withThreadLock(id, applyUpdate)
            : await threadGate.withActive(id, applyUpdate);
        if (!('ok' in result)) return reply.status(result.status).send(result.body);
        if (status !== undefined && status !== 'archived') threadArchiveService.conversationsReopened(id);
        return result;
      } catch (err: unknown) {
        if (err instanceof ThreadError && err.code === 'thread_not_found') {
          return reply.status(404).send({ error: 'Task not found' });
        }
        if (err instanceof ThreadError && (err.code === 'parent_archived' || err.code === 'thread_archived')) {
          return reply.status(409).send({ error: err.message, code: err.code });
        }
        if (replyToRunEngineError(err, reply)) return reply;
        return reply.status(500).send({ error: (err as Error).message });
      }
    },
  );

  // ── DELETE /api/tasks/:id ──
  registerRoute(fastify, 'DELETE /api/tasks/:id',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const task = taskRepo.findById(id);
      if (!task) return reply.status(404).send({ error: 'Task not found' });

      // A mux driver that is not usable answers 503 before anything is changed.
      taskCleanupService.assertWindowCloseable(task);
      executeTaskUseCase.stopByTaskId(id);
      await taskCleanupService.closeWindow(task, request.log);
      await taskCleanupService.cleanup(task, request.log);
      taskRepo.delete(id);
      // Its conversations stay: each goes into a thread of its own.
      threadConversations.adoptLoose();
      return { ok: true as const };
    },
  );

  // ── POST /api/tasks/:id/children ── task-self or operator (Issue #28 design v3 §4).
  //
  // The only way a task principal may create a task at all — plain POST
  // /api/tasks stays operator-only by omission (default-deny). Fixed to the
  // PARENT's project (a body `project_id` would let a task spawn work in a
  // project it has no relationship to — silently dropped, not merely
  // ignored, by never reading it from the body below) and always
  // `inputTrust: 'untrusted'` regardless of the caller's own trust level or
  // any `source` the body might try to set — `source` itself is not even
  // accepted here, it is fixed to `'local'` and `created_by_kind: 'task'`
  // (recorded by TaskOriginationService from the `origin` argument, not from
  // the body) is what actually records the real origin. See
  // TaskOriginationService's doc comment for why `origin` is fixed to the
  // PARENT task regardless of which principal (task or operator) issued this
  // request.
  registerRoute(fastify, 'POST /api/tasks/:id/children',
    async (request, reply) => {
      const parentId = parseInt(request.params.id, 10);
      const parent = taskRepo.findById(parentId);
      if (!parent) return reply.status(404).send({ error: 'Task not found' });

      const { title, description, unit_id, base_branch, branch } = request.body as Record<string, unknown>;
      if (!title || typeof title !== 'string') {
        return reply.status(400).send({ error: 'title required' });
      }
      // description was cast straight to `string` with no runtime check
      // (Issue #28 third-party review finding 4): an object/array/number
      // body value passed the cast, then reached the SQLite bind as an
      // unbindable type and 500'd. title/unit_id (below)/base_branch/branch
      // (validateGitFields) are all already runtime-checked; this closes
      // the one field that wasn't.
      if (description !== undefined && description !== null && typeof description !== 'string') {
        return reply.status(400).send({ error: 'description must be a string or null' });
      }
      const gitError = validateGitFields(request.body as Record<string, unknown>, null);
      if (gitError) return reply.status(400).send({ error: gitError });

      let unitId: number | null = null;
      if (unit_id !== undefined && unit_id !== null) {
        if (typeof unit_id !== 'number' || !unitRepo.findById(unit_id)) {
          return reply.status(400).send({ error: 'unit_id not found' });
        }
        unitId = unit_id;
      }

      const actor = request.principal ?? OPERATOR_PRINCIPAL;
      // Task principal -> scope the count/cap to the PARENT's current active
      // window generation (per-run N=20, resets on every new generation).
      // Operator (or a task principal with no active generation, which
      // `ownTask` above should never actually let through
      // — defensive fallback only) -> the looser, ungenerationed lifetime
      // cap. See the two constants' doc comments above.
      const generation = actor.class === 'task' ? taskTokenRepo.getActiveGeneration(parentId) : null;
      const existingChildren = generation !== null
        ? taskRepo.countChildrenInGeneration(parentId, generation)
        : taskRepo.countChildren(parentId);
      const limit = generation !== null ? MAX_CHILDREN_PER_GENERATION : MAX_CHILDREN_PER_PARENT_OPERATOR;
      if (existingChildren >= limit) {
        // Audit persistence is best-effort, same as every other audit write
        // site (TaskOriginationService.create, buildServer.ts's route-auth
        // hook) — a write failure here (disk full, locked DB, etc.) must
        // never turn an already-decided 429 into a generic 500 (Issue #28
        // third-party review finding, Minor). The 429 below is the response
        // this branch computed regardless of whether the audit write
        // actually landed.
        try {
          auditLogService.record({
            actorClass: actor.class,
            actorId: actor.id ?? null,
            event: 'tasks.children.limit_exceeded',
            detail: { parentTaskId: parentId, existingChildren, limit, generation },
          });
        } catch (err) {
          console.error(`[tasks.children] audit log write failed for parent task ${parentId} (429 still returned):`, err);
        }
        return reply.status(429).send({ error: `Task ${parentId} already has ${existingChildren} children (limit ${limit})` });
      }

      const id = originationService.create({
        projectId: parent.projectId,
        unitId,
        serverName: null,
        title,
        description: (description as string | null | undefined) ?? null,
        status: 'open',
        currentPhase: null,
        selfReviewCount: 0,
        priority: 0,
        tmuxWindow: null,
        selfReviewMaxAttempts: null,
        requirePlanApproval: true,
        source: 'local',
        sourceRef: null,
        worktreePath: null,
        worktreeBranch: null,
        baseBranch: (base_branch as string) || null,
        targetBranch: null,
        skipPr: false,
        workingDirectory: null,
        branch: (branch as string) || null,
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
      }, { kind: 'task', id: parentId, generation }, actor);

      return reply.status(201).send({ ok: true as const, id });
    },
    { condition: ownTask },
  );

  // ── GET /api/tasks/:id/logs ──
  registerRoute(fastify, 'GET /api/tasks/:id/logs',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      if (!taskRepo.findById(id))
        return reply.status(404).send({ error: 'Task not found' });
      return logRepo.findByTask(id);
    },
  );

  // ── GET /api/tasks/:id/health ──
  registerRoute(fastify, 'GET /api/tasks/:id/health',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const task = taskRepo.findById(id);
      if (!task) return reply.status(404).send({ error: 'Task not found' });

      const STALE_THRESHOLD_MINUTES = 5;
      const updatedAt = new Date(task.updatedAt + (task.updatedAt.endsWith('Z') ? '' : 'Z'));
      const now = new Date();
      const diffMs = now.getTime() - updatedAt.getTime();
      const diffMinutes = Math.floor(diffMs / 60_000);
      const isStale = task.status === 'in_progress' && diffMinutes >= STALE_THRESHOLD_MINUTES;

      return {
        stale: isStale,
        lastActivityAt: task.updatedAt,
        staleSinceMinutes: isStale ? diffMinutes : 0,
      };
    },
  );

  // ── POST /api/tasks/:id/retry ──
  registerRoute(fastify, 'POST /api/tasks/:id/retry',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const task = taskRepo.findById(id);
      if (!task) return reply.status(404).send({ error: 'Task not found' });

      const retryableStatuses: TaskStatus[] = ['in_progress', 'failed'];
      if (!retryableStatuses.includes(task.status)) {
        return reply.status(400).send({ error: `Task status '${task.status}' is not retryable` });
      }
      // Refused before any window is closed or state changed: a steps run is not retried by the current execution path.
      assertLegacyContinuation(task);

      // Verify (non-mutating, from this handler's own state-machine point of
      // view) that any abandoned tmux window can actually be killed BEFORE
      // stopping the running execution or touching task state (Issue #28
      // third-party review, Minor finding: retry を副作用の後に未変更の 409
      // を返す問題). `stopByTaskId` used to run first, so a 409 returned
      // below claimed "task unchanged" while the execution had, in fact,
      // already been torn down (PhaseLoopRunner can transition it to
      // `failed` once stopped). Resolving the server first keeps every 409
      // response in this handler accurate — nothing about the task or its
      // execution changes unless the kill (or "already gone") is confirmed.
      //
      // Fail-closed on an unconfirmed kill (third-party review, Phase B):
      // a kill failure or an unresolvable server must leave the task
      // untouched and the request errors, so the caller can check the
      // server / kill the pane by hand and retry.
      //
      // Second-round finding: the kill and the token revoke must run inside
      // ONE per-task lock (`runExclusiveForTask`, via
      // `destroyPrimaryTaskWindow`) — running them as two separate,
      // unlocked steps (as this handler used to) left a gap between kill
      // success and revoke where a concurrent respawn could land a fresh
      // generation that the revoke would then wrongly take out too.
      // `destroyPrimaryTaskWindow`'s own reread (`clearTmuxWindowIfMatches`)
      // guards against exactly that: it only revokes if the task's tmuxWindow
      // is STILL the one this call is killing. No `windows` table row exists
      // for a task's primary window, so `onDestroyed` is a no-op here.
      if (task.tmuxWindow) {
        const resolvedServerName = resolveTaskServerName(task, projectServerRepo);
        const srv = resolvedServerName ? serverRepo.findByName(resolvedServerName) : null;
        if (!resolvedServerName || !srv) {
          return reply.status(409).send({
            error: `Could not resolve the server for task ${id}'s abandoned tmux window '${task.tmuxWindow}'; ` +
              'the pane could not be confirmed dead. Check the server is reachable, kill the window manually if needed, then retry.',
          });
        }
        const muxWorkspace = resolveMuxWorkspace(task.projectId, resolvedServerName, projectServerRepo);
        const windowName = task.tmuxWindow;
        const driver = muxDriverRegistry.resolve(srv);
        const retryWindows = windowRepo.findByTask(id);
        const retryPrimaryWin = retryWindows.find((w) => w.isPrimary);
        const retryRef = taskWindowRef({ tmuxWindow: windowName }, retryPrimaryWin?.muxRef ? retryPrimaryWin : undefined, muxWorkspace, await resolveStoredWindowKind(muxDriverRegistry, srv, retryPrimaryWin, muxWorkspace, windowName), { tmuxPrefersPrimary: true });
        if (!retryRef) throw new Error(`Task ${id} has no window to abandon`);
        const target = muxWindowTarget(retryRef);
        const outcome = await destroyPrimaryTaskWindow(id, windowName, resolvedServerName, target, 'retry_abandoned_window', () => driver.closeWindow(srv, retryRef), () => {});
        if (!outcome.success) {
          return reply.status(409).send({
            error: `Failed to kill task ${id}'s abandoned tmux window '${target}'; ` +
              'it may still be running with a valid token. Check the server / kill the window manually, then retry.',
          });
        }
      }

      // Only reached once the kill (and, when it was still the task's
      // current window, the token revoke) is confirmed — now safe to stop
      // any running execution for this task and reset its status.
      executeTaskUseCase.stopByTaskId(id);

      // Reset task status and clear tmux window — only reached once any
      // abandoned window has been confirmed dead (or there was none). The
      // revoke above (when it fired) already happened before this clears
      // `tmuxWindow` (Issue #28 review Important finding's invariant): a
      // reader must never observe `tmuxWindow: null` with the prior
      // generation's token still active.
      taskRepo.updateRun(taskRepo.currentRun(id), { status: 'open' as TaskStatus });

      return { ok: true as const };
    },
  );

  // ── POST /api/tasks/:id/answer ──
  registerRoute(fastify, 'POST /api/tasks/:id/answer',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const task = taskRepo.findById(id);
      if (!task) return reply.status(404).send({ error: 'Task not found' });
      assertLegacyContinuation(task);

      if (task.status !== 'review' && task.status !== 'waiting_input') {
        return reply.status(400).send({ error: 'Task is not waiting for answers' });
      }

      const { answers, additionalComment } = request.body as { answers: Array<{ index: number; value: string | number }>; additionalComment?: string };
      if (!answers || !Array.isArray(answers)) {
        return reply.status(400).send({ error: 'answers array is required' });
      }

      // Same Unit resolution as ExecuteTaskUseCase.resolveExecutionEnv
      // (task.unitId ?? project.defaultUnitId) so follow-up resumes with the
      // exact Unit the execution runs/logs under.
      const answerUnitId = resolveUnitId(task, projectRepo.findById(task.projectId));
      if (!answerUnitId) return reply.status(400).send({ error: 'Task has no unit assigned and its project has no default unit' });
      const unit = unitRepo.findById(answerUnitId);
      if (!unit) return reply.status(404).send({ error: 'Unit not found' });

      const resolvedServerName = resolveTaskServerName(task, projectServerRepo);
      const server = resolvedServerName ? serverRepo.findByName(resolvedServerName) : null;
      if (!server) return reply.status(404).send({ error: 'Server not found' });

      // Untrusted-input execution gate (Issue #328), checked synchronously
      // BEFORE anything below consumes task.pendingQuestions or the
      // submitted answers. followUp() runs this same check internally, but
      // by then it's too late: the answer route used to clear
      // pendingQuestions and fire followUp() with `.catch(() => {})` before
      // knowing whether the gate would block it, so a block silently lost
      // both the question record (needed to resubmit) and the human's
      // answer text (never persisted anywhere), while the client had already
      // been told `{ ok: true }` (sixth-round review finding 1). Checking
      // here first, with nothing mutated yet, means a block leaves
      // pendingQuestions/task.status exactly as they were and returns 409 —
      // the human can resubmit the same answers from the same screen once a
      // human approves via POST /api/tasks/:id/approve-execution.
      //
      // 'resume_await_answer', NOT plain 'resume' (Issue #328 seventh-round
      // review symptom A): plain 'resume' is auto-resumed via
      // resumeStateMachine() by the approval handler, which would restart the
      // task WITHOUT the answers ever reaching it (they are never persisted
      // above this check). The approval handler instead restores task.status
      // to pendingOperationPriorStatus ('waiting_input') and leaves it for
      // the human to resubmit this same /answer call. See the transition
      // table on Task.pendingOperation.
      const run = taskRepo.continueRun(id);
      try {
        executeTaskUseCase.enforceExecutionGate(task, answerUnitId, { operation: 'resume_await_answer', run });
      } catch (err) {
        if (replyToExecutionGateError(err, reply)) return reply;
        throw err;
      }

      const questions = task.pendingQuestions ? JSON.parse(task.pendingQuestions) as Array<{ text: string; type: string; options?: string[] }> : [];

      // Build human-readable answer text for the agent
      const answerLines = answers.map((answer) => {
        const question = questions[answer.index];
        if (!question) return null;
        const answerText = question.type === 'select' && typeof answer.value === 'number' && question.options
          ? question.options[answer.value] ?? String(answer.value)
          : String(answer.value);
        return `Q: ${question.text}\nA: ${answerText}`;
      }).filter(Boolean);

      let followUpComment = answerLines.length > 0
        ? `Here are the answers to your questions:\n\n${answerLines.join('\n\n')}\n\nPlease continue with the task based on these answers.`
        : 'User confirmed. Continue with the task.';
      if (additionalComment) {
        followUpComment += `\n\nAdditional instructions from the user:\n${additionalComment}`;
      }

      // Resume execution via followUp with actual answer content. The task and run seen above are checked again under
      // the thread lock: if another answer or a new run took over while this waited, nothing is written or sent and the
      // caller gets 409 answer_outdated. The questions and answers_submitted are written only after that check passes,
      // and the reply waits just until the follow-up has marked the task in_progress (not for the work to finish).
      let resolveStarted!: () => void;
      let rejectStarted!: (err: unknown) => void;
      const started = new Promise<void>((resolve, reject) => {
        resolveStarted = resolve;
        rejectStarted = reject;
      });
      let didStart = false;
      const failAnswerFollowUp = (err: unknown): void => {
        failAsyncTaskOperation({ taskRepo, logRepo, events: executeTaskUseCase.events, log: request.log }, run, answerUnitId, 'answer_followup', err, 'answer follow-up failed');
      };
      executeTaskUseCase.followUp(answerUnitId, id, followUpComment, {
        answersQuestion: true,
        expected: { run, statuses: ['waiting_input', 'review'], pendingQuestions: task.pendingQuestions },
        transition: (_task, currentRun) => {
          taskRepo.updateRun(currentRun, { pendingQuestions: null });
          logRepo.append(currentRun, answerUnitId, 'status_change', { status: 'answers_submitted', answers });
        },
        onStarted: () => {
          didStart = true;
          resolveStarted();
        },
      }).then(
        () => {
          if (!didStart) rejectStarted(new Error('The answer follow-up ended before it started'));
        },
        (err: unknown) => {
          if (didStart) {
            failAnswerFollowUp(err);
            return;
          }
          rejectStarted(err);
        },
      );

      try {
        await started;
      } catch (err) {
        if (err instanceof OutdatedStartError || err instanceof RunReplacedError) {
          return reply.status(409).send({ error: err.message, code: 'answer_outdated' });
        }
        if (err instanceof ThreadError) {
          return reply.status(409).send({ error: err.message, code: err.code });
        }
        if (err instanceof TaskNotFoundError) {
          return reply.status(404).send({ error: 'Task not found' });
        }
        if (replyToExecutionGateError(err, reply)) return reply;
        // The answer did not start the worker: followUp() already recorded its text once, before any check could refuse.
        throw err;
      }

      return { ok: true as const };
    },
  );

  // ── POST /api/tasks/:id/recover-session (backward-compat wrapper) ──
  registerRoute(fastify, 'POST /api/tasks/:id/recover-session',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      const task = taskRepo.findById(id);
      if (!task) return reply.status(404).send({ error: 'Task not found' });
      assertLegacyContinuation(task);

      const windows = windowRepo.findByTask(id);
      const primaryWindow = windows.find((w) => w.isPrimary);

      if (primaryWindow) {
        const srv = serverRepo.findByName(primaryWindow.serverName);
        if (!srv) return reply.status(404).send({ error: 'Server not found' });

        // respawnService.respawn() runs the untrusted-input execution gate
        // (Issue #328) itself before touching tmux — this route only needs
        // to translate its errors into a response, same as /api/units/:id/
        // execute|follow-up and /api/windows/:id/respawn.
        let result: Awaited<ReturnType<typeof respawnService.respawn>>;
        try {
          result = await respawnService.respawn(primaryWindow.id, srv);
        } catch (err) {
          if (err instanceof ThreadError && (err.code === 'parent_archived' || err.code === 'thread_archived')) {
            return reply.status(409).send({ error: err.message, code: err.code });
          }
          if (replyToExecutionGateError(err, reply)) return reply;
          if (err instanceof DuplicateAgentSessionError) {
            return reply.status(409).send({ error: 'session_already_running', windowId: err.windowId, sessionId: err.sessionId, message: err.message });
          }
          throw err;
        }
        // respawn() has already pointed task.tmuxWindow at the new window; report that identity
        // (misao: the new window id), not the pre-respawn value.
        const windowName = result.tmuxTarget.split(':')[1]?.split('.')[0];
        if (!windowName) throw new Error(`Invalid tmuxTarget after respawn: ${result.tmuxTarget}`);

        return { tmuxWindow: windowName, ...result };
      }

      // Fallback for tasks without window records (pre-migration 034). This
      // path creates a tmux window and launches `claude --resume` directly
      // (no Window row involved) via WindowRespawnService.resumeLegacySession,
      // which runs its own execution gate check (Issue #328) — otherwise a
      // legacy task with no window record could resume regardless of
      // inputTrust/input_policy. Lives on the service (not inline here) so
      // the approve-execution handler can resume the exact same blocked
      // operation instead of duplicating this tmux/supervisor wiring
      // (Issue #328 fourth-round review finding 2).
      if (!task.agentSessionId) return reply.status(400).send({ error: 'No primary window or agent session ID' });
      const resolvedServerName = resolveTaskServerName(task, projectServerRepo);
      const server = resolvedServerName ? serverRepo.findByName(resolvedServerName) : null;
      if (!resolvedServerName || !server) return reply.status(404).send({ error: 'Server not found' });

      let legacyResult: { windowName: string };
      try {
        legacyResult = await respawnService.resumeLegacySession(id, server);
      } catch (err) {
        if (err instanceof ThreadError && (err.code === 'parent_archived' || err.code === 'thread_archived')) {
          return reply.status(409).send({ error: err.message, code: err.code });
        }
        if (replyToExecutionGateError(err, reply)) return reply;
        throw err;
      }

      return { tmuxWindow: legacyResult.windowName };
    },
  );

  // ── POST /api/tasks/:id/archive ──
  registerRoute(fastify, 'POST /api/tasks/:id/archive',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      try {
        await threadArchiveService.archive(id, request.principal ?? OPERATOR_PRINCIPAL, { endConversations: request.body?.endConversations ?? false });
        return { ok: true as const };
      } catch (err) {
        if (err instanceof ThreadError) {
          if (err.code === 'thread_not_found') return reply.status(404).send({ error: 'Task not found' });
          if (err.code === 'approval_conflict') return reply.status(409).send({ error: err.message });
          if (err.code === 'conversations_left') return reply.status(409).send({ error: err.message, code: err.code });
          if (err.code === 'conversations_require_operator') return reply.status(403).send({ error: err.message });
        }
        throw err;
      }
    },
  );

  // ── POST /api/tasks/:id/restore ──
  registerRoute(fastify, 'POST /api/tasks/:id/restore',
    async (request, reply) => {
      const id = parseInt(request.params.id, 10);
      try {
        // Whether it is archived is read inside the thread lock: an archive that was decided while this waited wins.
        return await threadGate.withActive(id, async () => {
          const task = taskRepo.findById(id);
          if (!task) return reply.status(404).send({ error: 'Task not found' });
          if (task.status !== 'archived') {
            return reply.status(400).send({ error: `Task status '${task.status}' is not restorable` });
          }
          const result = await taskRestoreService.restore(task, request.log, { threadGateHeld: true });
          return { ok: true as const, tmuxTarget: result.tmuxTarget, worktreePath: result.worktreePath };
        });
      } catch (err) {
        if (err instanceof ThreadError && (err.code === 'parent_archived' || err.code === 'thread_archived')) {
          return reply.status(409).send({ error: err.message, code: err.code });
        }
        // Gate-blocked restores (Issue #328) become 409/403, not a generic
        // 500 — same conversion every other execution entry point applies
        // (see replyToExecutionGateError's doc comment for the full list).
        if (replyToExecutionGateError(err, reply)) return reply;
        if (replyToRunEngineError(err, reply)) return reply;
        // Same answer as mapAppError gives (the reason in `error`, `unsupported_os` in `code`).
        if (err instanceof HostProfileError)
          return reply.status(501).send({ error: err.message, code: err.code });
        return reply.status(500).send({ error: (err as Error).message });
      } finally {
        // Also a restore that only reached the wait for an approval takes the archived mark off.
        threadArchiveService.conversationsReopened(id);
      }
    },
  );

  done();
};

export default tasksRoutes;
