import type { RouteResponse } from '@azito/contract';
import type { ITaskRepository, Task } from '../Task';
import { userInstructionsOf } from '../followUpText';
import { resolveEffectiveInputPolicy } from '../../projects/ProjectServer';
import { resolvePendingApprovalManifest, type PendingApprovalManifestDeps } from './ExecutionApprovalDecision';
import { hashExecutionManifest } from './ExecutionManifest';
import { buildExecutionSnapshot } from './ExecutionSnapshot';

export type ExecutionApprovalView = RouteResponse<'GET /api/tasks/:id/execution-approval'>;

export interface ExecutionApprovalViewDeps extends PendingApprovalManifestDeps {
  taskRepo: Pick<ITaskRepository, 'currentRun' | 'recordSnapshot'>;
  scopedAuthEnabled: boolean;
}

export type ExecutionApprovalViewResult =
  | { ok: true; view: ExecutionApprovalView }
  | { ok: false; refusal: { error: string; code: 'pending_operation_window_missing' } };

/**
 * What a person is shown to decide on a task's execution: the one place GET /api/tasks/:id/execution-approval and the list of
 * what waits for a decision take it from. Keeps what is shown as the run's snapshot.
 */
export async function buildExecutionApprovalView(task: Task, deps: ExecutionApprovalViewDeps): Promise<ExecutionApprovalViewResult> {
  const { taskRepo, projectSecretRepo, serverRepo, sidekickLoader, scopedAuthEnabled } = deps;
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
    ({ manifest, unit, serverName, projectServer } = await resolvePendingApprovalManifest(task, deps));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, refusal: { error: message, code: 'pending_operation_window_missing' } };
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

  const view: ExecutionApprovalView = {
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
      const userPart = userInstructionsOf(task.pendingFollowUpBody);
      return userPart.slice(0, 200) + (userPart.length > 200 ? '…' : '');
    })(),
    pendingFollowUpPhases: task.pendingFollowUpPhases
      ? JSON.parse(task.pendingFollowUpPhases) as string[]
      : null,
  };
  return { ok: true, view };
}
