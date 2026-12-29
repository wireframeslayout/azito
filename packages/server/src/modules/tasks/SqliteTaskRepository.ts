import type { SqliteDatabase } from '../../shared/db/Database';
import { currentRunSql } from '../../shared/db/currentRun';
import type { Task, ITaskRepository, TaskRequestUpdate, TaskRunUpdate, ThreadTask } from './Task';
import type { RunPlacement, RunRef, RunSnapshot } from '../runs/Run';
import { SqliteRunRepository } from '../runs/SqliteRunRepository';
import { SqliteThreadReferenceRepository } from '../threads/references/SqliteThreadReferenceRepository';
import type { TaskStatus } from './TaskStatus';
import type { SubagentConfig } from '../units/Unit';
import type { ITaskTokenRepository } from './tokens/TaskToken';

/**
 * Statuses that must revoke every outstanding task_tokens row for the task
 * (Issue #28 design v3 §2: "失効はリポジトリの状態遷移 API 1箇所に集約").
 * Enforced by {@link SqliteTaskRepository.revokeIfTokenRevokingStatus}, the single
 * internal helper every status-writing method (updateStatus(), update(),
 * consumePendingApproval()) routes through in the same transaction as its
 * status write — every one of the ~25 scattered
 * `taskRepo.updateStatus(...)`/`taskRepo.update(..., { status })` call sites
 * across PhaseLoopRunner/ExecuteTaskUseCase/RecoverStuckTasksUseCase/units
 * routes benefits automatically, and none of them needs to know task_tokens
 * exists. (recordExecutionGateBlock()/preApproveExecution() never write a
 * terminal status — see their own doc comments on ITaskRepository — so they
 * do not need this helper.)
 *
 * NOT the same set as "terminal status" (renamed from
 * TERMINAL_TASK_STATUSES — Issue #28 third-party review finding 1): `review`
 * and `failed` are both statuses a human can resume from via
 * `ExecuteTaskUseCase.followUp()` (units routes' `/api/units/:id/follow-up`,
 * also reachable through the answer-submit and plan-feedback flows), which
 * — when the task's tmux window is still alive, the common case for both —
 * resumes onto that SAME window without minting a new token (design v3 §2:
 * "resume onto an existing window never rotates"). Revoking on a status the
 * task can still be resumed from would hand that resumed pane a dead token
 * and 401 every authorized call it makes.
 *   - `review`: the success terminal of a normal run. Follow-up on a
 *     `review` task is the PRIMARY way a human continues it (feedback,
 *     more work) — this is not an edge case.
 *   - `failed`: also follow-up-resumable in practice. The purpose-built
 *     `POST /api/tasks/:id/retry` path explicitly clears `tmuxWindow` before
 *     resetting to `open`, so it always gets a fresh window + token and
 *     never depends on this set either way — but most `failed` transitions
 *     in ExecuteTaskUseCase/PhaseLoopRunner do NOT clear `tmuxWindow`, and
 *     the frontend's follow-up comment box is enabled for `failed` exactly
 *     like it is for `review` (`TaskLogView.tsx`'s `canComment` excludes
 *     only `in_progress`/`open`). So a `failed` task with a live window hits
 *     the identical resume-onto-existing-window path as `review` and must
 *     be excluded for the same reason.
 *   - `done`/`archived`: neither is resumed onto a live window. `done` is
 *     not reachable through the normal completion flow at all (that always
 *     lands on `review` — see PhaseLoopRunner.finalize()); `archived` always
 *     clears `tmuxWindow` in the same write that sets the status (tasks
 *     routes' archive handler). Revoking here can never break a resume.
 *
 * A revoked token's authority is narrow (a handful of read-only,
 * own-task-scoped routes — see routeAuth.ts), so keeping it alive through
 * `review`/`failed` is not a meaningful risk increase; it is fully retired
 * the moment the task reaches a true terminal state (`done`/`archived`) or
 * is deleted.
 */
const TOKEN_REVOKING_STATUSES: ReadonlySet<TaskStatus> = new Set(['done', 'archived']);

interface TaskRow {
  id: number;
  project_id: number;
  unit_id: number | null;
  server_name: string | null;
  title: string;
  description: string | null;
  status: string;
  current_phase: string | null;
  self_review_count: number;
  priority: number;
  tmux_window: string | null;
  self_review_max_attempts: number | null;
  require_plan_approval: number;
  source: string;
  source_ref: string | null;
  input_trust: string;
  execution_approved_fingerprint_hash: string | null;
  pending_operation: string | null;
  pending_operation_window_id: number | null;
  pending_operation_prior_status: string | null;
  pending_follow_up_body: string | null;
  pending_follow_up_phases: string | null;
  worktree_path: string | null;
  worktree_branch: string | null;
  base_branch: string | null;
  target_branch: string | null;
  skip_pr: number;
  working_directory: string | null;
  branch: string | null;
  plan_markdown: string | null;
  pending_questions: string | null;
  changed_files: string | null;
  summary_json: string | null;
  pr_url: string | null;
  agent_session_id: string | null;
  review_subagent: string | null;
  implement_subagent: string | null;
  sleep_after_push: number | null;
  distribution_repository_id: number | null;
  created_by_kind: string;
  created_by_id: number | null;
  created_via_generation: number | null;
  created_at: string;
  updated_at: string;
}

/** The newest run of `t`. */
const CURRENT_RUN = currentRunSql('t.id');

/** A task as one row: what is asked of it (`tasks`) and the state of one run (`runs`). A task with no run is open. */
const TASK_COLUMNS = `
  t.id, t.project_id, t.unit_id, t.server_name, t.title, t.description, t.priority, t.self_review_max_attempts,
  t.require_plan_approval, t.source, t.source_ref, t.input_trust, t.base_branch, t.target_branch, t.skip_pr,
  t.working_directory, t.branch, t.review_subagent, t.implement_subagent, t.sleep_after_push, t.created_by_kind,
  t.created_by_id, t.created_via_generation, t.created_at, t.updated_at,
  COALESCE(r.status, 'open') AS status, r.current_phase, COALESCE(r.self_review_count, 0) AS self_review_count, r.tmux_window,
  r.execution_approved_fingerprint_hash, r.pending_operation, r.pending_operation_window_id, r.pending_operation_prior_status,
  r.pending_follow_up_body, r.pending_follow_up_phases, r.worktree_path, r.worktree_branch, r.plan_markdown,
  r.pending_questions, r.changed_files, r.summary_json, r.pr_url, r.agent_session_id, r.distribution_repository_id`;

const SELECT_TASKS = `SELECT ${TASK_COLUMNS} FROM tasks t LEFT JOIN runs r ON r.id = ${CURRENT_RUN} WHERE t.project_id IS NOT NULL`;
const BY_PRIORITY = 'ORDER BY t.priority DESC, t.created_at DESC';

/** `updateRun` writes these; a null leaves `status` and `tmux_window` as they are (`clearTmuxWindowIfMatches` clears the window). */
const RUN_UPDATE_COLUMNS: ReadonlyArray<readonly [field: keyof TaskRunUpdate, column: string]> = [
  ['status', 'status'], ['selfReviewCount', 'self_review_count'], ['tmuxWindow', 'tmux_window'], ['worktreePath', 'worktree_path'], ['worktreeBranch', 'worktree_branch'],
  ['planMarkdown', 'plan_markdown'], ['pendingQuestions', 'pending_questions'], ['changedFiles', 'changed_files'],
  ['summaryJson', 'summary_json'], ['prUrl', 'pr_url'], ['agentSessionId', 'agent_session_id'],
  ['executionApprovedFingerprintHash', 'execution_approved_fingerprint_hash'], ['pendingOperation', 'pending_operation'],
  ['pendingOperationWindowId', 'pending_operation_window_id'], ['pendingOperationPriorStatus', 'pending_operation_prior_status'],
  ['distributionRepositoryId', 'distribution_repository_id'],
];

/** No newer window generation than the caller's token (`?` = token id) exists for the task of the run. */
const NO_NEWER_GENERATION = `NOT EXISTS (
  SELECT 1 FROM task_tokens nt
  WHERE nt.task_id = runs.task_id AND nt.window_generation > (SELECT window_generation FROM task_tokens WHERE id = ?)
)`;

function parseSubagentConfig(raw: unknown): SubagentConfig | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') throw new Error(`Invalid subagent config: expected string, got ${typeof raw}`);
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Invalid subagent config: expected object');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj['enabled'] !== 'boolean') throw new Error('Invalid subagent config: enabled must be boolean');
  if (typeof obj['provider'] !== 'string') throw new Error('Invalid subagent config: provider must be string');
  if (typeof obj['model'] !== 'string') throw new Error('Invalid subagent config: model must be string');
  return { enabled: obj['enabled'], provider: obj['provider'], model: obj['model'] };
}

export class SqliteTaskRepository implements ITaskRepository {
  private readonly runs: SqliteRunRepository;
  private readonly references: SqliteThreadReferenceRepository;
  private listStmt;
  private listByProjectStmt;
  private listByUnitStmt;
  private listByStatusStmt;
  private getStmt;
  private getThreadStmt;
  private getByRunStmt;
  private createStmt;
  private updateStmt;
  private consumePendingApprovalStmt;
  private recordExecutionGateBlockStmt;
  private preApproveExecutionStmt;
  private updateStatusStmt;
  private setArchivedAtStmt;
  private clearArchivedAtStmt;
  private updateCurrentPhaseStmt;
  private touchStmt;
  private deleteStmt;
  private findAgentSessionIdsByServerStmt;
  private countChildrenStmt;
  private countChildrenInGenerationStmt;
  private clearTmuxWindowIfMatchesStmt;
  private updateStatusIfWindowMatchesStmt;
  private updateStatusIfWindowMatchesWithWorktreeStmt;
  constructor(private db: SqliteDatabase, private taskTokenRepo: ITaskTokenRepository) {
    this.runs = new SqliteRunRepository(db);
    this.references = new SqliteThreadReferenceRepository(db);
    this.listStmt = db.prepare(`${SELECT_TASKS} ${BY_PRIORITY}`);
    this.listByProjectStmt = db.prepare(`${SELECT_TASKS} AND t.project_id = ? ${BY_PRIORITY}`);
    this.listByUnitStmt = db.prepare(`${SELECT_TASKS} AND t.unit_id = ? ${BY_PRIORITY}`);
    this.listByStatusStmt = db.prepare(`${SELECT_TASKS} AND COALESCE(r.status, 'open') = ? ${BY_PRIORITY}`);
    this.getStmt = db.prepare(`${SELECT_TASKS} AND t.id = ?`);
    this.getThreadStmt = db.prepare(`SELECT ${TASK_COLUMNS} FROM tasks t LEFT JOIN runs r ON r.id = ${CURRENT_RUN} WHERE t.id = ?`);
    this.getByRunStmt = db.prepare(`SELECT ${TASK_COLUMNS} FROM tasks t JOIN runs r ON r.task_id = t.id WHERE r.id = ? AND t.id = ? AND t.project_id IS NOT NULL`);
    this.createStmt = db.prepare(
      'INSERT INTO tasks (project_id, unit_id, server_name, title, description, priority, self_review_max_attempts, require_plan_approval, source, source_ref, base_branch, target_branch, skip_pr, working_directory, branch, review_subagent, implement_subagent, sleep_after_push, input_trust, created_by_kind, created_by_id, created_via_generation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    this.updateStmt = db.prepare(
      "UPDATE tasks SET title = ?, description = ?, unit_id = ?, server_name = ?, priority = ?, self_review_max_attempts = ?, require_plan_approval = ?, source = ?, source_ref = ?, base_branch = ?, target_branch = ?, skip_pr = ?, working_directory = ?, branch = ?, review_subagent = ?, implement_subagent = ?, sleep_after_push = ?, input_trust = ?, updated_at = datetime('now') WHERE id = ?",
    );
    // Guarded compare-and-clear for consumePendingApproval() (Issue #328
    // ninth-round review finding 4) — see that method's doc comment on
    // ITaskRepository. COALESCE(?, column) means a NULL param leaves the
    // column unchanged, so one statement serves both the approve branch
    // (passes executionApprovedFingerprintHash, leaves status alone) and the
    // deny branch (passes status, leaves the fingerprint alone) of
    // tasks/execution/ExecutionApprovalDecision.ts's approve-execution handler.
    this.consumePendingApprovalStmt = db.prepare(
      "UPDATE runs SET status = COALESCE(?, status), execution_approved_fingerprint_hash = COALESCE(?, execution_approved_fingerprint_hash), pending_operation = NULL, pending_operation_window_id = NULL, pending_operation_prior_status = NULL, pending_follow_up_body = NULL, pending_follow_up_phases = NULL WHERE id = ? AND status = 'pending_approval' AND pending_operation IS NOT NULL",
    );
    // Guarded compare-and-swap for recordExecutionGateBlock() (Issue #328
    // review round) — mirrors consumePendingApprovalStmt's guard style. Only
    // succeeds while no block is already outstanding (pending_operation IS
    // NULL) AND the approved fingerprint still differs from the manifest
    // hash the caller used to decide it needed to block (the second half of
    // the WHERE clause) — a concurrent approval that already matches this
    // exact manifest must not be rewound back to pending_approval. AND the
    // current status still matches the caller's stale-read snapshot
    // (fields.priorStatus) — without this, a concurrent status change (e.g.
    // archive) between the caller's read and this write would be silently
    // overwritten back to 'pending_approval', letting an already-archived
    // task be revived via later approval. See recordExecutionGateBlock's own
    // doc comment on ITaskRepository for the race this closes.
    this.recordExecutionGateBlockStmt = db.prepare(
      "UPDATE runs SET status = 'pending_approval', pending_operation = ?, pending_operation_window_id = ?, pending_operation_prior_status = ?, pending_follow_up_body = ?, pending_follow_up_phases = ? WHERE id = ? AND status = ? AND pending_operation IS NULL AND (execution_approved_fingerprint_hash IS NULL OR execution_approved_fingerprint_hash != ?) "
      // Nor while another run of the task is working or waiting: that one is what is outstanding.
      + "AND NOT EXISTS (SELECT 1 FROM runs other WHERE other.task_id = runs.task_id AND other.id != runs.id AND other.status IN ('running', 'in_progress', 'waiting_input', 'phase_review', 'pending_approval'))",
    );
    // Guarded compare-and-swap for preApproveExecution() (creation-time
    // pre-approval) — see that method's doc comment on ITaskRepository.
    // Deliberately narrower than consumePendingApprovalStmt above: it only
    // ever writes execution_approved_fingerprint_hash, never status/
    // pending_operation*, and only while the task is still in the untouched
    // 'open, never gate-blocked, untrusted' state this shortcut is for.
    // The subselect is scoped to the run's own task (not a listing), so a project-less thread never mixes in.
    this.preApproveExecutionStmt = db.prepare(
      "UPDATE runs SET execution_approved_fingerprint_hash = ? WHERE id = ? AND status = 'open' AND pending_operation IS NULL AND (SELECT input_trust FROM tasks WHERE tasks.id = runs.task_id) = 'untrusted'",
    );
    this.updateStatusStmt = db.prepare('UPDATE runs SET status = ? WHERE id = ?');
    this.setArchivedAtStmt = db.prepare("UPDATE tasks SET archived_at = COALESCE(archived_at, datetime('now')) WHERE id = ?");
    this.clearArchivedAtStmt = db.prepare('UPDATE tasks SET archived_at = NULL, archived_with_parent = 0 WHERE id = ?');
    this.updateCurrentPhaseStmt = db.prepare('UPDATE runs SET current_phase = ? WHERE id = ?');
    this.touchStmt = db.prepare("UPDATE tasks SET updated_at = datetime('now') WHERE id = ?");
    this.deleteStmt = db.prepare('DELETE FROM tasks WHERE id = ?');
    // Past runs too: a conversation a run had stays that task's.
    this.findAgentSessionIdsByServerStmt = db.prepare(
      'SELECT DISTINCT r.agent_session_id FROM runs r JOIN tasks t ON t.id = r.task_id WHERE t.server_name = ? AND t.project_id IS NOT NULL AND r.agent_session_id IS NOT NULL',
    );
    this.countChildrenStmt = db.prepare(
      "SELECT COUNT(*) AS n FROM tasks WHERE project_id IS NOT NULL AND created_by_kind = 'task' AND created_by_id = ?",
    );
    this.countChildrenInGenerationStmt = db.prepare(
      "SELECT COUNT(*) AS n FROM tasks WHERE project_id IS NOT NULL AND created_by_kind = 'task' AND created_by_id = ? AND created_via_generation = ?",
    );
    // Guarded compare-and-clear for clearTmuxWindowIfMatches() — see that
    // method's doc comment on ITaskRepository (Issue #28 third-party review,
    // Fix 3). Only clears when the run's current tmux_window still equals
    // the caller's own generation's window name; a concurrent rotation that
    // already replaced it with a newer window leaves this a no-op.
    this.clearTmuxWindowIfMatchesStmt = db.prepare('UPDATE runs SET tmux_window = NULL WHERE id = ? AND tmux_window = ?');
    // Guarded compare-and-swap for updateStatusIfWindowMatches() — see that
    // method's doc comment on ITaskRepository (Issue #87 third-party review,
    // Important 1; fourth pass). `tmux_window = ? OR tmux_window IS NULL`
    // covers the two shapes the row can be in when the caller's generation
    // is still the latest: its own window name still on the row, or no
    // window recorded yet (before this generation's own window was
    // created). Both arms are ALSO gated by the same "no newer generation"
    // NOT EXISTS check — the third review pass only applied that gate to
    // the NULL arm, which left a gap: if a newer execution has already
    // issued its own token (and thus its own, different, tmux_window) but
    // has not yet actually created that window, the row still carries the
    // OLD `tmux_window` value, so the `tmux_window = ?` arm alone would
    // match a stale caller and let it roll the task back mid-handoff. The
    // gate correlates against `task_tokens`, matching only when no OTHER
    // row for this task_id has a `window_generation` strictly greater than
    // the caller's own token's (`?` = tokenId). That is a single UPDATE
    // with a correlated NOT EXISTS subquery (no read-then-write) so the
    // check and the write stay atomic under WAL/SQLite's single-writer
    // model.
    this.updateStatusIfWindowMatchesStmt = db.prepare(
      `UPDATE runs SET status = ? WHERE id = ? AND (tmux_window = ? OR tmux_window IS NULL) AND ${NO_NEWER_GENERATION}`,
    );
    // Same guard as updateStatusIfWindowMatchesStmt above, extended to also
    // clear worktree_path/worktree_branch in the SAME statement (Issue #87
    // third-party review, seventh pass, Important finding 2) — a stale
    // rollback that fails the guard must not clear these fields either, and
    // a second unconditional `updateRun()` call after the guarded status write
    // could not express that.
    this.updateStatusIfWindowMatchesWithWorktreeStmt = db.prepare(
      `UPDATE runs SET status = ?, worktree_path = ?, worktree_branch = ? WHERE id = ? AND (tmux_window = ? OR tmux_window IS NULL) AND ${NO_NEWER_GENERATION}`,
    );
  }

  findAll(): Task[] {
    return (this.listStmt.all() as TaskRow[]).map((r) => this.toEntity(r));
  }

  findByProject(projectId: number): Task[] {
    return (this.listByProjectStmt.all(projectId) as TaskRow[]).map((r) => this.toEntity(r));
  }

  findByUnit(unitId: number): Task[] {
    return (this.listByUnitStmt.all(unitId) as TaskRow[]).map((r) => this.toEntity(r));
  }

  findByStatus(status: TaskStatus): Task[] {
    return (this.listByStatusStmt.all(status) as TaskRow[]).map((r) => this.toEntity(r));
  }

  findAgentSessionIdsByServer(serverName: string): Set<string> {
    const rows = this.findAgentSessionIdsByServerStmt.all(serverName) as { agent_session_id: string }[];
    return new Set(rows.map((r) => r.agent_session_id));
  }

  findById(id: number): Task | null {
    const row = this.getStmt.get(id) as TaskRow | undefined;
    return row ? this.toEntity(row) : null;
  }

  findThreadTask(id: number): ThreadTask | null {
    const row = this.getThreadStmt.get(id) as TaskRow | undefined;
    return row ? { ...this.toEntity(row), projectId: row.project_id } : null;
  }

  findByRun(run: RunRef): Task | null {
    const row = this.getByRunStmt.get(run.runId, run.taskId) as TaskRow | undefined;
    return row ? this.toEntity(row) : null;
  }

  findForWindow(windowId: number): Task | null {
    const window = this.db.prepare('SELECT task_id AS taskId, run_id AS runId FROM windows WHERE id = ?').get(windowId) as { taskId: number | null; runId: number | null } | undefined;
    if (!window || window.taskId === null || window.runId === null) return null;
    return this.findByRun({ taskId: window.taskId, runId: window.runId });
  }

  currentRun(taskId: number): RunRef {
    return this.runs.current(taskId);
  }

  continueRun(taskId: number): RunRef {
    return this.db.transaction((): RunRef => {
      const run = this.runs.continuation(taskId);
      this.syncArchivedAt(taskId);
      // A successor taken away takes the pull request it was handed with it.
      this.references.syncAutomatic(taskId);
      return run;
    })();
  }

  isReplaced(run: RunRef): boolean {
    return this.runs.isReplaced(run);
  }

  prepareRun(taskId: number): RunRef {
    return this.db.transaction((): RunRef => {
      const run = this.runs.prepare(taskId);
      this.syncArchivedAt(taskId);
      return run;
    })();
  }

  startRun(taskId: number, placement: RunPlacement): RunRef {
    return this.db.transaction((): RunRef => {
      const run = this.runs.start(taskId, placement);
      this.syncArchivedAt(taskId);
      return run;
    })();
  }

  recordSnapshot(run: RunRef, snapshot: RunSnapshot): number | null {
    return this.runs.recordSnapshot(run, snapshot);
  }

  approveSnapshot(run: RunRef, snapshotId: number): void {
    this.runs.approveSnapshot(run, snapshotId);
  }

  create(data: Omit<Task, 'id' | 'createdAt' | 'updatedAt'>): number {
    return this.db.transaction((): number => {
      const taskId = this.insertRequest(data);
      // A status is not taken at creation: a new task is open. Nor a count of reviews: it has run nothing.
      const state: TaskRunUpdate = {};
      for (const [field] of RUN_UPDATE_COLUMNS) {
        if (field !== 'status' && field !== 'selfReviewCount' && data[field] != null) Object.assign(state, { [field]: data[field] });
      }
      if (Object.keys(state).length > 0) this.updateRun(this.runs.current(taskId), state);
      this.references.syncAutomatic(taskId);
      return taskId;
    })();
  }

  private insertRequest(data: Omit<Task, 'id' | 'createdAt' | 'updatedAt'>): number {
    const result = this.createStmt.run(
      data.projectId,
      data.unitId,
      data.serverName ?? null,
      data.title,
      data.description ?? null,
      data.priority ?? 0,
      data.selfReviewMaxAttempts ?? null,
      data.requirePlanApproval !== false ? 1 : 0,
      data.source ?? 'local',
      data.sourceRef ?? null,
      data.baseBranch ?? null,
      data.targetBranch ?? null,
      data.skipPr ? 1 : 0,
      data.workingDirectory ?? null,
      data.branch ?? null,
      data.reviewSubagent ? JSON.stringify(data.reviewSubagent) : null,
      data.implementSubagent ? JSON.stringify(data.implementSubagent) : null,
      data.sleepAfterPush != null ? (data.sleepAfterPush ? 1 : 0) : null,
      data.inputTrust ?? 'trusted',
      data.createdByKind,
      data.createdById ?? null,
      data.createdViaGeneration ?? null,
    );
    return Number(result.lastInsertRowid);
  }

  update(id: number, data: TaskRequestUpdate): void {
    const current = this.getStmt.get(id) as TaskRow | undefined;
    if (!current) return;
    const json = (value: unknown, kept: unknown): unknown => (value === undefined ? kept : value === null ? null : JSON.stringify(value));
    this.db.transaction(() => {
      this.updateStmt.run(
        data.title ?? current.title,
        data.description ?? current.description,
        data.unitId !== undefined ? data.unitId : current.unit_id,
        data.serverName !== undefined ? data.serverName : current.server_name,
        data.priority ?? current.priority,
        data.selfReviewMaxAttempts !== undefined ? data.selfReviewMaxAttempts : current.self_review_max_attempts,
        data.requirePlanApproval !== undefined ? (data.requirePlanApproval ? 1 : 0) : current.require_plan_approval,
        data.source !== undefined ? data.source : current.source,
        data.sourceRef !== undefined ? data.sourceRef : current.source_ref,
        data.baseBranch !== undefined ? data.baseBranch : current.base_branch,
        data.targetBranch !== undefined ? data.targetBranch : current.target_branch,
        data.skipPr !== undefined ? (data.skipPr ? 1 : 0) : current.skip_pr,
        data.workingDirectory !== undefined ? data.workingDirectory : current.working_directory,
        data.branch !== undefined ? data.branch : current.branch,
        json(data.reviewSubagent, current.review_subagent),
        json(data.implementSubagent, current.implement_subagent),
        data.sleepAfterPush !== undefined ? (data.sleepAfterPush != null ? (data.sleepAfterPush ? 1 : 0) : null) : current.sleep_after_push,
        data.inputTrust !== undefined ? data.inputTrust : current.input_trust,
        id,
      );
      if (data.source !== undefined || data.sourceRef !== undefined) this.references.syncAutomatic(id);
    })();
  }

  updateRun(run: RunRef, data: TaskRunUpdate): void {
    this.db.transaction(() => {
      const isCurrent = !this.runs.isReplaced(run);
      const columns: string[] = [];
      const values: unknown[] = [];
      for (const [field, column] of RUN_UPDATE_COLUMNS) {
        const value = data[field];
        if (value === undefined || (value === null && (field === 'status' || field === 'tmuxWindow'))) continue;
        // The status of a closed run is history, and its task's tokens now belong to the run after it.
        if (field === 'status' && !isCurrent) {
          this.runs.recordDiscarded(run, `status ${value}`);
          continue;
        }
        columns.push(`${column} = ?`);
        values.push(value);
      }
      if (columns.length > 0) this.db.prepare(`UPDATE runs SET ${columns.join(', ')} WHERE id = ?`).run(...values, run.runId);
      // An earlier run's pull request counts too.
      if (data.prUrl !== undefined) this.references.syncAutomatic(run.taskId);
      if (!isCurrent) return;
      this.touchStmt.run(run.taskId);
      if (data.status) {
        this.syncArchivedAt(run.taskId);
        this.revokeIfTokenRevokingStatus(run.taskId, data.status);
      }
    })();
  }

  /**
   * A write that changes what the task shows as its state. A run a later one has taken the place of may not make it: the write
   * is recorded and dropped. Returns whether a row changed.
   */
  private writeState(run: RunRef, write: string, apply: () => number, status?: TaskStatus): boolean {
    return this.db.transaction((): boolean => {
      if (this.runs.isReplaced(run)) {
        this.runs.recordDiscarded(run, write);
        return false;
      }
      if (apply() === 0) return false;
      this.touchStmt.run(run.taskId);
      if (status) {
        this.syncArchivedAt(run.taskId);
        this.revokeIfTokenRevokingStatus(run.taskId, status);
      }
      return true;
    })();
  }

  consumePendingApproval(run: RunRef, fields: { status?: TaskStatus; executionApprovedFingerprintHash?: string }): boolean {
    // A deny decision can land the task on 'failed'/'archived' (see
    // ExecutionApprovalDecision.ts's denyStatus) in this same guarded
    // UPDATE, never through updateStatus(). Route it through the same
    // revocation helper regardless — only 'archived' actually revokes
    // (see the doc comment on TOKEN_REVOKING_STATUSES above), but every
    // status-writing path must go through this chokepoint so none of them
    // has to know which statuses revoke.
    return this.writeState(run, 'consumePendingApproval', () => this.consumePendingApprovalStmt.run(
      fields.status ?? null, fields.executionApprovedFingerprintHash ?? null, run.runId,
    ).changes, fields.status);
  }

  recordExecutionGateBlock(
    run: RunRef,
    fields: {
      pendingOperation: NonNullable<Task['pendingOperation']>;
      priorStatus: TaskStatus;
      manifestHash: string;
      pendingOperationWindowId?: number | null;
      pendingFollowUpBody?: string | null;
      pendingFollowUpPhases?: string | null;
    },
  ): boolean {
    // A caller-supplied snapshot must never already be 'pending_approval' —
    // see the doc comment on ITaskRepository.recordExecutionGateBlock. This
    // is a defensive guard independent of the fingerprint check above: it
    // refuses to persist a self-referential prior status even in the (rarer)
    // case where the manifest itself changed between the stale read and the
    // concurrent approval, which the fingerprint condition alone would not
    // catch.
    if (fields.priorStatus === ('pending_approval' as TaskStatus)) return false;
    return this.writeState(run, 'recordExecutionGateBlock', () => this.recordExecutionGateBlockStmt.run(
      fields.pendingOperation,
      fields.pendingOperationWindowId ?? null,
      fields.priorStatus,
      fields.pendingFollowUpBody ?? null,
      fields.pendingFollowUpPhases ?? null,
      run.runId,
      fields.priorStatus,
      fields.manifestHash,
    ).changes, 'pending_approval');
  }

  preApproveExecution(run: RunRef, fingerprintHash: string): boolean {
    return this.writeState(run, 'preApproveExecution', () => this.preApproveExecutionStmt.run(fingerprintHash, run.runId).changes);
  }

  updateStatus(run: RunRef, status: TaskStatus): void {
    this.writeState(run, `status ${status}`, () => this.updateStatusStmt.run(status, run.runId).changes, status);
  }

  /**
   * Updates the status of the task's latest run, without creating a run: a thread that has never run has nothing to
   * reopen. Keeps `tasks.archived_at` and the revocation of task tokens in the same transaction as the status write.
   */
  updateLatestRunStatus(taskId: number, status: TaskStatus): boolean {
    return this.db.transaction((): boolean => {
      const latest = this.runs.latest(taskId);
      if (!latest) return false;
      if (this.updateStatusStmt.run(status, latest.id).changes === 0) return false;
      this.touchStmt.run(taskId);
      this.syncArchivedAt(taskId);
      this.revokeIfTokenRevokingStatus(taskId, status);
      return true;
    })();
  }

  /**
   * Rule: a task's `archived_at` says whether its current run is archived. It is computed from the run `currentRunSql`
   * names now, on every change of that run, not copied from the status a caller wrote — a write to an earlier run, or a
   * successor taken away, leaves it right. A task with no run has no archived_at to touch.
   */
  private syncArchivedAt(taskId: number): void {
    const latest = this.runs.latest(taskId);
    if (!latest) return;
    if (latest.status === 'archived') this.setArchivedAtStmt.run(taskId);
    else this.clearArchivedAtStmt.run(taskId);
  }

  /**
   * Single internal chokepoint for token revocation on a status write — see
   * the doc comment on TOKEN_REVOKING_STATUSES above. Callers MUST invoke
   * this inside the same `this.db.transaction(...)` as the status-writing
   * UPDATE it follows, so a crash between the two can never leave a
   * revoking status with live tokens.
   */
  private revokeIfTokenRevokingStatus(id: number, status: TaskStatus): void {
    if (TOKEN_REVOKING_STATUSES.has(status)) {
      this.taskTokenRepo.revokeAllForTask(id, `task_status:${status}`);
    }
  }

  updateCurrentPhase(run: RunRef, phase: string | null): void {
    this.writeState(run, 'currentPhase', () => this.updateCurrentPhaseStmt.run(phase, run.runId).changes);
  }

  touch(run: RunRef): void {
    // A closed run's watcher must not keep the task looking alive: that would hide a current run that is stuck.
    if (!this.runs.isReplaced(run)) this.touchStmt.run(run.taskId);
  }

  delete(id: number): void {
    // Deletion revokes (not cascades) outstanding task tokens in the same
    // transaction — see the doc comment on ITaskTokenRepository.revokeAllForTask.
    const run = this.db.transaction(() => {
      this.taskTokenRepo.revokeAllForTask(id, 'task_deleted');
      this.deleteStmt.run(id);
    });
    run();
  }

  countChildren(parentTaskId: number): number {
    const row = this.countChildrenStmt.get(parentTaskId) as { n: number };
    return row.n;
  }

  countChildrenInGeneration(parentTaskId: number, generation: number): number {
    const row = this.countChildrenInGenerationStmt.get(parentTaskId, generation) as { n: number };
    return row.n;
  }

  clearTmuxWindowIfMatches(run: RunRef, expectedWindowName: string): boolean {
    // Not a change of state: a closed run may forget its own window.
    return this.db.transaction((): boolean => {
      const cleared = this.clearTmuxWindowIfMatchesStmt.run(run.runId, expectedWindowName).changes > 0;
      if (cleared && !this.runs.isReplaced(run)) this.touchStmt.run(run.taskId);
      return cleared;
    })();
  }

  updateStatusIfWindowMatches(
    run: RunRef,
    expectedWindowName: string,
    status: TaskStatus,
    tokenId: number,
    extraFields?: { worktreePath: string | null; worktreeBranch: string | null },
  ): boolean {
    return this.writeState(run, `status ${status}`, () => (extraFields
      ? this.updateStatusIfWindowMatchesWithWorktreeStmt.run(status, extraFields.worktreePath, extraFields.worktreeBranch, run.runId, expectedWindowName, tokenId)
      : this.updateStatusIfWindowMatchesStmt.run(status, run.runId, expectedWindowName, tokenId)
    ).changes, status);
  }

  private toEntity(row: TaskRow): Task {
    return {
      id: row.id,
      projectId: row.project_id,
      unitId: row.unit_id ?? null,
      serverName: row.server_name ?? null,
      title: row.title,
      description: row.description,
      status: row.status as TaskStatus,
      currentPhase: row.current_phase ?? null,
      selfReviewCount: row.self_review_count ?? 0,
      priority: row.priority,
      tmuxWindow: row.tmux_window,
      selfReviewMaxAttempts: row.self_review_max_attempts ?? null,
      requirePlanApproval: row.require_plan_approval !== 0,
      source: row.source as 'local' | 'github' | 'gitlab',
      sourceRef: row.source_ref,
      worktreePath: row.worktree_path ?? null,
      worktreeBranch: row.worktree_branch ?? null,
      baseBranch: row.base_branch ?? null,
      targetBranch: row.target_branch ?? null,
      skipPr: !!row.skip_pr,
      workingDirectory: row.working_directory ?? null,
      branch: row.branch ?? null,
      planMarkdown: row.plan_markdown ?? null,
      pendingQuestions: row.pending_questions ?? null,
      changedFiles: row.changed_files ?? null,
      summaryJson: row.summary_json ?? null,
      prUrl: row.pr_url ?? null,
      agentSessionId: row.agent_session_id ?? null,
      reviewSubagent: parseSubagentConfig(row.review_subagent),
      implementSubagent: parseSubagentConfig(row.implement_subagent),
      sleepAfterPush: row.sleep_after_push != null ? row.sleep_after_push === 1 : null,
      inputTrust: row.input_trust as 'trusted' | 'untrusted',
      executionApprovedFingerprintHash: row.execution_approved_fingerprint_hash ?? null,
      pendingOperation: (row.pending_operation ?? null) as
        | 'execute'
        | 'resume'
        | 'resume_await_answer'
        | 'resume_await_plan_review'
        | 'follow_up'
        | 'restore'
        | 'respawn'
        | 'recover_session_legacy'
        | null,
      pendingOperationWindowId: row.pending_operation_window_id ?? null,
      pendingOperationPriorStatus: (row.pending_operation_prior_status ?? null) as TaskStatus | null,
      pendingFollowUpBody: row.pending_follow_up_body ?? null,
      pendingFollowUpPhases: row.pending_follow_up_phases ?? null,
      distributionRepositoryId: row.distribution_repository_id ?? null,
      createdByKind: row.created_by_kind as Task['createdByKind'],
      createdById: row.created_by_id ?? null,
      createdViaGeneration: row.created_via_generation ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
