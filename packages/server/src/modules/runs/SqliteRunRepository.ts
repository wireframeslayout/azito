import type { SqliteDatabase } from '../../shared/db/Database';
import { currentRunSql, lastPlacedRunSql, lastStartedRunSql, lastWorktreeRunSql, nextRunNumberSql, runReplacedSql } from '../../shared/db/currentRun';
import type { RunEndReason, RunEngine, RunPlacement, RunRef, RunSnapshot, RunSummary, StepsHold } from './Run';
import { RunEngineUnsupportedError } from './runEngine';
import { createRun, writeRun, writeStepsRun } from './runWrite';

export interface LatestRun {
  id: number;
  started_at: string | null;
  status: string;
  working: number;
  engine: RunEngine;
  ended_at: string | null;
}

/** What a new run starts from, as the task showed it before: the next write of the new run replaces it. */
const INHERITED_COLUMNS = [
  'status', 'current_phase', 'self_review_count', 'tmux_window', 'worktree_path', 'worktree_branch', 'plan_markdown', 'pending_questions',
  'changed_files', 'summary_json', 'pr_url', 'agent_session_id', 'distribution_repository_id',
  'execution_approved_fingerprint_hash',
] as const;

/** What a run of the new execution system is made with. */
export interface NewStepsRun {
  serverName: string;
  baseBranch: string;
  /** The worktree of an earlier run it goes on in; null: it makes its own. */
  worktree: { path: string; branch: string } | null;
  /** The profile chosen for the steps that name none; null where the start chose none (an automation's). */
  defaultProfile: string | null;
  request: { id: string; hash: string };
  snapshot: RunSnapshot;
}

const RUN_RECORD_TABLES = ['agent_turns', 'execution_log', 'windows', 'supervisor_launches', 'browser_groups', 'task_tokens'] as const;
const WORKING = "('running', 'in_progress', 'waiting_input', 'phase_review', 'pending_approval')";

/**
 * The life of a task's runs: which one is current, when the next one is made, and how the previous one is closed. The state a
 * run holds is written by the task repository.
 */
export class SqliteRunRepository {
  constructor(private db: SqliteDatabase) {}

  /** The task's runs that have begun, oldest first. */
  list(taskId: number): RunSummary[] {
    const rows = this.db.prepare(`
      SELECT id, task_id AS taskId, number, status, engine, current_phase AS currentPhase, unit_id AS unitId, server_name AS serverName,
        base_branch AS baseBranch, worktree_path AS worktreePath, worktree_branch AS worktreeBranch,
        agent_session_id AS agentSessionId, pr_url AS prUrl, pending_questions AS pendingQuestions, migrated,
        started_at AS startedAt, ended_at AS endedAt, end_reason AS endReason, created_at AS createdAt
      FROM runs WHERE task_id = ? AND started_at IS NOT NULL ORDER BY number
    `).all(taskId) as Array<Omit<RunSummary, 'migrated'> & { migrated: number }>;
    return rows.map((row) => ({ ...row, migrated: row.migrated === 1 }));
  }

  /** The current run; a task without one gets a run that has not started, to hold what is written about it. */
  current(taskId: number): RunRef {
    const latest = this.latest(taskId);
    return { taskId, runId: latest ? latest.id : this.insert(taskId) };
  }

  /**
   * The run the next execution will use: the current one while it has not started or is still working, else a successor that
   * has not started yet.
   */
  prepare(taskId: number): RunRef {
    return this.db.transaction((): RunRef => {
      const latest = this.latest(taskId);
      if (!latest) return { taskId, runId: this.insert(taskId) };
      if (latest.started_at === null || latest.working === 1) return { taskId, runId: latest.id };
      return { taskId, runId: this.succeed(taskId, latest) };
    })();
  }

  /**
   * Starts an execution: the run that waited for it, or a new one that closes the previous. The progress, the count of
   * self-reviews and the questions a waiting run was given to show are dropped here: a recovery must not go on from a phase the
   * earlier run had reached, nor count what that one reviewed.
   */
  start(taskId: number, placement: RunPlacement): RunRef {
    return this.db.transaction((): RunRef => {
      const latest = this.latest(taskId);
      // A steps run that is waiting to be started, or still working, is not taken over: a legacy execution must not
      // hijack it even if it appeared after the caller's entry check.
      if (latest?.engine === 'steps' && (latest.started_at === null || latest.working === 1)) {
        throw new RunEngineUnsupportedError(taskId, latest.engine);
      }
      const waiting = latest && latest.started_at === null ? latest.id : null;
      const runId = waiting ?? (latest ? this.succeed(taskId, latest) : this.insert(taskId));
      writeRun(this.db, { taskId, runId }, () => this.db.prepare(`
        UPDATE runs SET started_at = datetime('now'), unit_id = ?, server_name = ?,
          base_branch = (SELECT base_branch FROM tasks WHERE tasks.id = runs.task_id),
          current_phase = NULL, pending_questions = NULL, self_review_count = 0 WHERE id = ?
      `).run(placement.unitId, placement.serverName, runId).changes);
      return { taskId, runId };
    })();
  }

  /**
   * Makes a `steps` run that is at work, together with the snapshot it was started with. It takes nothing over from the
   * run before it. The caller has seen that no run of the task is at work.
   */
  startSteps(taskId: number, made: NewStepsRun): RunRef {
    return this.db.transaction((): RunRef => {
      const previous = this.latest(taskId);
      if (previous && previous.engine !== 'steps' && previous.started_at !== null && previous.ended_at === null) {
        writeRun(this.db, { taskId, runId: previous.id }, () => this.db.prepare(
          "UPDATE runs SET ended_at = datetime('now') WHERE id = ?",
        ).run(previous.id).changes);
      }
      const runId = createRun(this.db, () => {
        const inserted = this.db.prepare(`
          INSERT INTO runs (task_id, number, engine, status, started_at, server_name, base_branch, worktree_path, worktree_branch,
            start_request_id, start_request_hash, default_profile)
          SELECT id, ${nextRunNumberSql('tasks.id')}, 'steps', 'running', datetime('now'), ?, ?, ?, ?, ?, ?, ? FROM tasks WHERE id = ?
        `).run(made.serverName, made.baseBranch, made.worktree?.path ?? null, made.worktree?.branch ?? null, made.request.id, made.request.hash,
          made.defaultProfile, taskId);
        if (inserted.changes === 0) throw new Error(`Task ${taskId} is gone`);
        return Number(inserted.lastInsertRowid);
      });
      const run = { taskId, runId };
      writeStepsRun(this.db, run, () => {
        const snapshot = this.db.prepare("INSERT INTO run_snapshots (run_id, kind, content, fingerprint) VALUES (?, 'execution', ?, ?)")
          .run(runId, made.snapshot.content, made.snapshot.fingerprint);
        this.db.prepare('UPDATE runs SET approved_snapshot_id = ? WHERE id = ?').run(Number(snapshot.lastInsertRowid), runId);
      });
      this.db.prepare("UPDATE tasks SET updated_at = datetime('now') WHERE id = ?").run(taskId);
      return run;
    })();
  }

  /** The run a start request made, with the hash of what was asked. */
  findByStartRequest(requestId: string): (RunRef & { hash: string }) | null {
    const row = this.db.prepare('SELECT task_id AS taskId, id AS runId, start_request_hash AS hash FROM runs WHERE start_request_id = ?')
      .get(requestId) as (RunRef & { hash: string }) | undefined;
    return row ?? null;
  }

  /** The profile a workflow run was started with; null when that is not known. */
  startProfile(run: RunRef): string | null {
    const row = this.db.prepare('SELECT default_profile AS profile FROM runs WHERE id = ? AND task_id = ?')
      .get(run.runId, run.taskId) as { profile: string | null } | undefined;
    return row?.profile ?? null;
  }

  /** The newest run of the task whose worktree was made. */
  lastWorktree(taskId: number): { path: string; branch: string; serverName: string | null; skipPr: boolean | null } | null {
    const row = this.db.prepare(
      `SELECT r.worktree_path AS path, r.worktree_branch AS branch, r.server_name AS serverName,
        CASE WHEN json_valid(s.content) THEN
            CASE json_extract(s.content, '$.target.task.skipPr') WHEN 1 THEN 1 WHEN 0 THEN 0 ELSE NULL END
          ELSE NULL END AS skipPr
       FROM runs r LEFT JOIN run_snapshots s ON s.id = r.approved_snapshot_id AND s.kind = 'execution'
       WHERE r.id = ${lastWorktreeRunSql('?')}`,
    ).get(taskId) as { path: string; branch: string; serverName: string | null; skipPr: number | null } | undefined;
    return row ? { ...row, skipPr: row.skipPr === null ? null : row.skipPr === 1 } : null;
  }

  /** Whether a run of the task has a PR of the branch on record. */
  hasPullRequest(taskId: number, branch: string): boolean {
    return this.db.prepare('SELECT 1 FROM runs WHERE task_id = ? AND worktree_branch = ? AND pr_url IS NOT NULL LIMIT 1')
      .get(taskId, branch) !== undefined;
  }

  /**
   * What the run's worktree was made from: the commit (null when this run made none, or before it was kept), and whether
   * its branch was made with it (false also where that is not known).
   */
  worktreeStart(runId: number): { commit: string | null; madeBranch: boolean } {
    const row = this.db.prepare('SELECT worktree_base_commit AS commitId, worktree_made_branch AS made FROM runs WHERE id = ?')
      .get(runId) as { commitId: string | null; made: number | null } | undefined;
    return { commit: row?.commitId ?? null, madeBranch: row?.made === 1 };
  }

  /** Whether a run of another task works, or worked, on the branch. */
  branchOfAnotherTask(taskId: number, branch: string): boolean {
    return this.db.prepare('SELECT 1 FROM runs WHERE task_id != ? AND worktree_branch = ? LIMIT 1').get(taskId, branch) !== undefined;
  }

  /**
   * Takes a worktree that has been removed off the task's workflow runs, so that nothing goes on in it or points at it.
   * Its branch stays written down.
   */
  forgetWorktree(taskId: number, path: string): void {
    const found = this.db.prepare("SELECT id FROM runs WHERE task_id = ? AND engine = 'steps' AND worktree_path = ?")
      .all(taskId, path) as Array<{ id: number }>;
    for (const { id } of found) {
      writeStepsRun(this.db, { taskId, runId: id }, () => this.db.prepare('UPDATE runs SET worktree_path = NULL, worktree_planned_branch = NULL WHERE id = ?').run(id));
    }
  }

  /** The branch the run of `lastWorktree` started from. */
  lastWorktreeBase(taskId: number): string | null {
    const row = this.db.prepare(`SELECT base_branch AS base FROM runs WHERE id = ${lastWorktreeRunSql('?')}`)
      .get(taskId) as { base: string | null } | undefined;
    return row?.base ?? null;
  }

  /** Null for a task without workflow runs. */
  stepsHold(taskId: number): StepsHold | null {
    const { runs, unstopped } = this.db.prepare(`
      SELECT COUNT(*) AS runs, COALESCE(SUM((SELECT COUNT(*) FROM run_steps s WHERE s.run_id = r.id AND s.stop_pending = 1)), 0) AS unstopped
      FROM runs r WHERE r.task_id = ? AND r.engine = 'steps'
    `).get(taskId) as { runs: number; unstopped: number };
    if (runs === 0) return null;
    const placed = this.db.prepare(
      `SELECT engine, worktree_path AS path, worktree_branch AS branch, worktree_planned_branch AS plannedBranch,
        server_name AS serverName FROM runs WHERE id = ${lastPlacedRunSql('?')}`,
    ).get(taskId) as { engine: RunEngine; path: string; branch: string | null; plannedBranch: string | null; serverName: string } | undefined;
    const branches = this.db.prepare("SELECT DISTINCT worktree_branch AS branch FROM runs WHERE task_id = ? AND engine = 'steps' AND worktree_branch IS NOT NULL")
      .all(taskId) as Array<{ branch: string }>;
    return {
      unstopped,
      worktree: placed?.engine === 'steps'
        ? { path: placed.path, branch: placed.branch, plannedBranch: placed.plannedBranch, serverName: placed.serverName }
        : null,
      branches: branches.map((row) => row.branch),
    };
  }

  /**
   * The thread whose batch is carrying this one out, or null. The run asked for with `requestId` is the batch's own and
   * is not held back.
   */
  batchOwner(taskId: number, requestId: string | null = null): number | null {
    const row = this.db.prepare(`
      SELECT r.task_id AS id FROM run_items i JOIN run_steps s ON s.id = i.run_step_id JOIN runs r ON r.id = s.run_id
      WHERE i.thread_id = ? AND i.ended_at IS NULL AND NOT EXISTS (
        SELECT 1 FROM run_item_attempts a WHERE a.item_id = i.id AND a.start_request_id = ? AND a.ended_at IS NULL)
    `).get(taskId, requestId) as { id: number } | undefined;
    return row?.id ?? null;
  }

  /** Whether a batch of this thread still holds sub-threads. */
  holdsBatch(taskId: number): boolean {
    return this.db.prepare(`
      SELECT 1 FROM run_items i JOIN run_steps s ON s.id = i.run_step_id JOIN runs r ON r.id = s.run_id
      WHERE r.task_id = ? AND i.ended_at IS NULL LIMIT 1
    `).get(taskId) !== undefined;
  }

  /** Which execution system a run of the task belongs to; null when the task has no such run. */
  engineOf(run: RunRef): RunEngine | null {
    const row = this.db.prepare('SELECT engine FROM runs WHERE id = ? AND task_id = ?').get(run.runId, run.taskId) as { engine: RunEngine } | undefined;
    return row ? row.engine : null;
  }

  /**
   * The run an operation that goes on with a task (a follow-up, a resume, a respawn) writes to: the newest one, unless that
   * one never started (a refused execution, or one waiting for an approval) - then the run before it, whose worker is the one
   * that is there. A successor that waits for nothing any more is withdrawn: closed and set aside when it holds anything of a
   * person's decision or of what happened, deleted when it holds nothing. One still waiting stays.
   */
  continuation(taskId: number): RunRef {
    return this.db.transaction((): RunRef => {
      const latest = this.latest(taskId);
      if (!latest) return this.current(taskId);
      if (latest.engine === 'steps') throw new RunEngineUnsupportedError(taskId, latest.engine);
      if (latest.started_at !== null) return { taskId, runId: latest.id };
      const worked = this.db.prepare(`SELECT id, engine FROM runs WHERE id = ${lastStartedRunSql('?')}`)
        .get(taskId) as { id: number; engine: RunEngine } | undefined;
      if (!worked) return { taskId, runId: latest.id };
      // The run to go on with is a steps run: refuse before withdrawing the waiting successor, so nothing changes.
      if (worked.engine === 'steps') throw new RunEngineUnsupportedError(taskId, worked.engine);
      // Waiting for an approval (it is what is asked about): kept.
      if (latest.working !== 1) {
        this.withdraw(taskId, latest.id, worked.id);
        // The thread stays archived while the operation the withdrawn run was waiting for is tried again.
        if (latest.status === 'archived') {
          writeRun(this.db, { taskId, runId: worked.id }, () => this.db.prepare("UPDATE runs SET status = 'archived' WHERE id = ?").run(worked.id).changes);
        }
      }
      return { taskId, runId: worked.id };
    })();
  }

  /**
   * Takes a successor that never started out of the way of `continued`. Approvals, snapshots and records are an audit trail:
   * a run holding any of them stays, closed as withdrawn (no query for the current run sees it again).
   */
  private withdraw(taskId: number, runId: number, continued: number): void {
    if (!this.holdsAnything(runId, continued)) {
      writeRun(this.db, { taskId, runId }, () => this.db.prepare('DELETE FROM runs WHERE id = ?').run(runId).changes);
      return;
    }
    writeRun(this.db, { taskId, runId }, () => this.db.prepare(
      "UPDATE runs SET end_reason = 'withdrawn', ended_at = COALESCE(ended_at, datetime('now')) WHERE id = ?",
    ).run(runId).changes);
  }

  /** What a successor was merely handed (the inherited values and their snapshot) is not its own. */
  private holdsAnything(runId: number, continued: number): boolean {
    const records = [...RUN_RECORD_TABLES, 'run_discarded_writes'].map((table) => `EXISTS (SELECT 1 FROM ${table} WHERE run_id = runs.id)`);
    const row = this.db.prepare(`
      SELECT approved_snapshot_id IS NOT NULL
        OR execution_approved_fingerprint_hash IS NOT (SELECT execution_approved_fingerprint_hash FROM runs WHERE id = ?)
        OR EXISTS (SELECT 1 FROM run_snapshots WHERE run_id = runs.id AND kind != 'inherited')
        OR ${records.join(' OR ')} AS held
      FROM runs WHERE id = ?
    `).get(continued, runId) as { held: number };
    return row.held === 1;
  }

  isReplaced(run: RunRef): boolean {
    const row = this.db.prepare(`SELECT ${runReplacedSql('?')} AS replaced`).get(run.runId, run.runId) as { replaced: number };
    return row.replaced === 1;
  }

  /**
   * Keeps what a run is approved for or started with. A snapshot is added, never changed; the same content twice in a row is
   * one snapshot. Returns its id, or null for a run that is gone.
   */
  recordSnapshot(run: RunRef, snapshot: RunSnapshot): number | null {
    return writeRun(this.db, run, (): number | null => {
      const last = this.db.prepare("SELECT id, fingerprint, content FROM run_snapshots WHERE run_id = ? AND kind = 'execution' ORDER BY id DESC LIMIT 1")
        .get(run.runId) as { id: number; fingerprint: string; content: string } | undefined;
      // The fingerprint is what an approval names; the content also holds what the fingerprint leaves out.
      if (last?.fingerprint === snapshot.fingerprint && last.content === snapshot.content) return last.id;
      const made = this.db.prepare(
        "INSERT INTO run_snapshots (run_id, kind, content, fingerprint) SELECT id, 'execution', ?, ? FROM runs WHERE id = ?",
      ).run(snapshot.content, snapshot.fingerprint, run.runId);
      return made.changes > 0 ? Number(made.lastInsertRowid) : null;
    });
  }

  /** Marks the snapshot the run's approval was given to. */
  approveSnapshot(run: RunRef, snapshotId: number): void {
    writeRun(this.db, run, () => this.db.prepare('UPDATE runs SET approved_snapshot_id = ? WHERE id = ?').run(snapshotId, run.runId).changes);
  }

  recordDiscarded(run: RunRef, write: string): void {
    // A run that went away with its task has nothing left to say.
    const recorded = this.db.prepare('INSERT INTO run_discarded_writes (task_id, run_id, write) SELECT task_id, id, ? FROM runs WHERE id = ?').run(write, run.runId);
    if (recorded.changes > 0) console.warn(`[runs] ${write} of run ${run.runId} (task ${run.taskId}) was discarded: a later run has taken its place`);
  }

  latest(taskId: number): LatestRun | null {
    const row = this.db.prepare(
      `SELECT id, started_at, status, status IN ${WORKING} AS working, engine, ended_at FROM runs WHERE id = ${currentRunSql('?')}`,
    ).get(taskId) as LatestRun | undefined;
    return row ?? null;
  }

  /** 0 (no run) for a task that is gone: what is still written about it goes nowhere, as a write to its row did. */
  private insert(taskId: number): number {
    // Does not look at the project: callers find the task through SqliteTaskRepository first, which has no thread without one.
    return createRun(this.db, () => {
      const made = this.db.prepare(`INSERT INTO runs (task_id, number) SELECT id, ${nextRunNumberSql('tasks.id')} FROM tasks WHERE id = ?`).run(taskId);
      return made.changes > 0 ? Number(made.lastInsertRowid) : 0;
    });
  }

  /** The successor of `previous`, not yet started. A previous run that was still working ends as superseded. */
  private succeed(taskId: number, previous: LatestRun): number {
    const columns = INHERITED_COLUMNS.join(', ');
    const inherited = this.db.prepare(`SELECT ${columns} FROM runs WHERE id = ?`).get(previous.id) as Record<string, unknown>;
    if (previous.working === 1) this.close(taskId, previous.id, 'superseded');
    // A run that had begun has ended once another takes its place, also one a retry had reopened. An ended steps run is
    // not touched: its ended_at is its own; a new legacy run still follows it.
    if (previous.engine !== 'steps' && previous.started_at !== null && previous.ended_at === null) {
      writeRun(this.db, { taskId, runId: previous.id }, () => this.db.prepare(
        "UPDATE runs SET ended_at = COALESCE(ended_at, datetime('now')) WHERE id = ? AND started_at IS NOT NULL",
      ).run(previous.id).changes);
    }
    // A workflow run's worktree and branch are not handed on: a Unit run would make them again, over what they hold.
    if (previous.engine === 'steps') {
      inherited.worktree_path = null;
      inherited.worktree_branch = null;
    }
    // A restored thread may keep an archived run (one of the other execution system is left as it is): handed on, it would
    // mark the thread archived again.
    if (inherited.status === 'archived' && this.db.prepare('SELECT 1 FROM tasks WHERE id = ? AND archived_at IS NULL').get(taskId)) inherited.status = 'open';
    const runId = this.insert(taskId);
    if (runId !== 0) {
      writeRun(this.db, { taskId, runId }, () => {
        const changed = this.db.prepare(`UPDATE runs SET (${columns}) = (${INHERITED_COLUMNS.map(() => '?').join(', ')}) WHERE id = ?`)
          .run(...INHERITED_COLUMNS.map((column) => inherited[column]), runId).changes;
        if (changed > 0) {
          // Keeps apart what a run was given from what it made: the same plan on two runs was written once.
          const content = JSON.stringify({ fromRunId: previous.id, values: inherited });
          this.db.prepare("INSERT INTO run_snapshots (run_id, kind, content) VALUES (?, 'inherited', ?)").run(runId, content);
        }
        return changed;
      });
    }
    return runId;
  }

  private close(taskId: number, runId: number, reason: RunEndReason): void {
    writeRun(this.db, { taskId, runId }, () => this.db.prepare(
      "UPDATE runs SET status = 'failed', end_reason = ? WHERE id = ?",
    ).run(reason, runId).changes);
  }
}
