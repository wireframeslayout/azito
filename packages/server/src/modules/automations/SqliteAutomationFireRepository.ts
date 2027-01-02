import type { SqliteDatabase } from '../../shared/db/Database';
import type { RunRef } from '../runs/Run';
import { hashFireInput, type AutomationFire, type FireCleanup, type FireInput } from './AutomationFire';

interface FireRow {
  id: number;
  automation_id: number;
  automation_rev: number;
  approval_no: number | null;
  due_at: string | null;
  number: number;
  kind: AutomationFire['kind'];
  state: AutomationFire['state'];
  outcome: AutomationFire['outcome'];
  reason: string | null;
  reason_detail: string | null;
  input_json: string;
  rev: number;
  answer_id: string | null;
  unattended_author_id: number | null;
  rerun_of: number | null;
  start_request_id: string;
  child_thread_id: number | null;
  child_state: 'open' | 'archived' | null;
  run_id: number | null;
  cancel_requested: number;
  worktree_cleanup: FireCleanup['state'] | null;
  worktree_code: FireCleanup['code'];
  worktree_detail: string | null;
  worktree_path: string | null;
  worktree_branch: string | null;
  worktree_since: string | null;
  waiting_since: string | null;
  created_at: string;
  ended_at: string | null;
}

const COLUMNS = `id, automation_id, automation_rev, approval_no, due_at, number, kind, state, outcome, reason, reason_detail, input_json, start_request_id, child_thread_id,
  run_id, cancel_requested, waiting_since, created_at, ended_at, rev, answer_id, unattended_author_id, rerun_of,
  worktree_cleanup, worktree_code, worktree_detail, worktree_path, worktree_branch, worktree_since,
  (SELECT CASE WHEN t.archived_at IS NULL THEN 'open' ELSE 'archived' END FROM tasks t WHERE t.id = child_thread_id) AS child_state`;

/** Whether the run of the fire `f` has a partner not seen to have stopped. */
const PARTNER_NOT_STOPPED = `EXISTS (
  SELECT 1 FROM runs r JOIN run_steps s ON s.run_id = r.id
  WHERE r.start_request_id = f.start_request_id AND r.task_id = f.child_thread_id AND s.stop_pending = 1
)`;

function toFire(row: FireRow): AutomationFire {
  return {
    id: row.id,
    automationId: row.automation_id,
    automationRev: row.automation_rev,
    approvalNo: row.approval_no,
    dueAt: row.due_at,
    number: row.number,
    kind: row.kind,
    state: row.state,
    outcome: row.outcome,
    reason: row.reason,
    reasonDetail: row.reason_detail,
    input: JSON.parse(row.input_json) as FireInput,
    startRequestId: row.start_request_id,
    childThreadId: row.child_thread_id,
    childThread: row.child_thread_id === null ? null : row.child_state ?? 'gone',
    runId: row.run_id,
    cancelRequested: row.cancel_requested === 1,
    waitingSince: row.waiting_since,
    createdAt: row.created_at,
    endedAt: row.ended_at,
    rev: row.rev,
    answerId: row.answer_id,
    unattendedAuthorId: row.unattended_author_id,
    rerunOf: row.rerun_of,
    cleanup: row.worktree_cleanup === null ? null : {
      state: row.worktree_cleanup, code: row.worktree_code, detail: row.worktree_detail,
      path: row.worktree_path, branch: row.worktree_branch, since: row.worktree_since!,
    },
  };
}

/**
 * The tables of a thread `t` whose rows say that it was used, and which of the rows. A test holds every table that names
 * a thread to be here or in `NOT_TRACES_OF_USE`.
 */
export const TRACES_OF_USE: Readonly<Record<string, string>> = {
  runs: 'task_id = t.id',
  sessions: 'task_id = t.id',
  thread_notes: 'thread_id = t.id',
  actions: 'thread_id = t.id',
  // What the hub adds by itself comes from a run; anything else was added by a person or a conversation.
  thread_references: "thread_id = t.id AND created_by_kind != 'system'",
  windows: 'task_id = t.id',
};

/** The other tables that name a thread, and why they are not looked at. */
export const NOT_TRACES_OF_USE: Readonly<Record<string, string>> = {
  tasks: 'a subthread cannot have subthreads of its own',
  automations: 'an automation cannot be on a subthread',
  automation_fires: 'the record of the fire the thread was made for',
  thread_note_versions: 'there only with a note',
  run_items: 'made only for the subthreads a `threads` step makes a run of',
  agent_turns: 'written only by a run',
  execution_log: 'written only by a run or its window',
  run_discarded_writes: 'written only by a run',
  task_tokens: 'made only for a run or a window',
  supervisor_launches: 'made only for a window',
  browser_groups: 'made only by an agent of a run or a window',
  conversation_messages: 'its `thread_id` is a chain of messages between conversations, not a row of `tasks`',
  windows_merge_backup_068: 'a copy a migration set aside, written by nothing since',
};

/** A fire to be tried once, with everything it starts from. */
export interface NewTrialFire {
  automationId: number;
  number: number;
  automationRev: number;
  input: FireInput;
  /** Of the run a person was shown. */
  fingerprint: string;
  startRequestId: string;
  snapshot: string;
  /** The key of the issue tried; null for a request that was written. */
  sourceKey: string | null;
  rerunOf: number | null;
  /** Whether this fire is what marked the issue as dealt with. */
  tookKey: boolean;
}

/** A fire for a scheduled time, not looked at yet. */
export interface NewDueFire {
  automationId: number;
  number: number;
  automationRev: number;
  approvalNo: number;
  dueAt: string;
  input: FireInput;
  startRequestId: string;
}

/** A fire of an issue: it waits for a person, is started without one, or was never to run. */
export interface NewIssueFire {
  automationId: number;
  number: number;
  automationRev: number;
  approvalNo: number;
  /** The scheduled time it was chosen at; null for one found by watching. */
  dueAt: string | null;
  sourceKey: string;
  input: FireInput;
  startRequestId: string;
  /** Set where no person is asked. */
  unattendedAuthorId: number | null;
}

const UNSTARTED_DUE = `automation_id = ? AND kind = 'due' AND state IN ('waiting_approval', 'reserved')
  AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.start_request_id = automation_fires.start_request_id)`;

/**
 * The record of each time an automation ran. Every change names the state it goes from, so that what comes late writes
 * over nothing.
 */
export class SqliteAutomationFireRepository {
  constructor(private readonly db: SqliteDatabase) {}

  transaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  insertTrial(made: NewTrialFire): AutomationFire {
    const inserted = this.db.prepare(`
      INSERT INTO automation_fires (automation_id, number, kind, automation_rev, state, input_json, input_hash, approved_hash,
        start_request_id, snapshot_json, source_key, rerun_of, took_key)
      VALUES (?, ?, 'trial', ?, 'reserved', ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(made.automationId, made.number, made.automationRev, JSON.stringify(made.input), hashFireInput(made.input), made.fingerprint,
      made.startRequestId, made.snapshot, made.sourceKey, made.rerunOf, made.tookKey ? 1 : 0);
    return this.find(Number(inserted.lastInsertRowid))!;
  }

  /** Takes a time or an issue for the automation. False when it was taken before: it is not to run again. */
  markSeen(automationId: number, sourceKey: string): boolean {
    return this.db.prepare("INSERT OR IGNORE INTO automation_seen (automation_id, source_key, why) VALUES (?, ?, 'fired')")
      .run(automationId, sourceKey).changes > 0;
  }

  insertDue(made: NewDueFire, sourceKey: string): AutomationFire {
    const inserted = this.db.prepare(`
      INSERT INTO automation_fires (automation_id, number, kind, automation_rev, approval_no, due_at, source_key, state, input_json,
        input_hash, start_request_id)
      VALUES (?, ?, 'due', ?, ?, ?, ?, 'reserved', ?, ?, ?)
    `).run(made.automationId, made.number, made.automationRev, made.approvalNo, made.dueAt, sourceKey, JSON.stringify(made.input), hashFireInput(made.input),
      made.startRequestId);
    return this.find(Number(inserted.lastInsertRowid))!;
  }

  insertIssue(made: NewIssueFire, state: 'waiting_approval' | 'reserved' | 'skipped', reason: string | null): AutomationFire {
    const inserted = this.db.prepare(`
      INSERT INTO automation_fires (automation_id, number, kind, automation_rev, approval_no, due_at, source_key, state, reason,
        input_json, input_hash, start_request_id, unattended_author_id, ended_at)
      VALUES (?, ?, 'due', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'skipped' THEN datetime('now') END)
    `).run(made.automationId, made.number, made.automationRev, made.approvalNo, made.dueAt, made.sourceKey, state, reason,
      JSON.stringify(made.input), hashFireInput(made.input), made.startRequestId, made.unattendedAuthorId, state);
    return this.find(Number(inserted.lastInsertRowid))!;
  }

  countWaitingApproval(automationId: number): number {
    return this.db.prepare("SELECT COUNT(*) FROM automation_fires WHERE automation_id = ? AND state = 'waiting_approval'")
      .pluck().get(automationId) as number;
  }

  /** The fires to be started without approval that have no run yet. */
  countQueuedUnattended(automationId: number): number {
    return this.db.prepare(`SELECT COUNT(*) FROM automation_fires WHERE ${UNSTARTED_DUE} AND unattended_author_id IS NOT NULL`)
      .pluck().get(automationId) as number;
  }

  /** A fire of the issue that has not ended, or has with a partner not seen to have stopped. */
  openForIssue(automationId: number, sourceKey: string): AutomationFire | null {
    const row = this.db.prepare(`
      SELECT ${COLUMNS} FROM automation_fires f WHERE f.automation_id = ? AND f.source_key = ? AND (
        f.state IN ('waiting_approval', 'reserved', 'started') OR ${PARTNER_NOT_STOPPED})
        ORDER BY f.state = 'reserved', f.id DESC LIMIT 1
    `).get(automationId, sourceKey) as FireRow | undefined;
    return row ? toFire(row) : null;
  }

  /** Of all automations, oldest first. */
  waitingApproval(): AutomationFire[] {
    const rows = this.db.prepare(`SELECT ${COLUMNS} FROM automation_fires WHERE state = 'waiting_approval' ORDER BY id`).all() as FireRow[];
    return rows.map(toFire);
  }

  /** A person's answer: to start it, or not to. False when it did not wait for one. */
  decide(id: number, decision: 'start' | 'decline', answerId: string): boolean {
    return this.db.prepare(`
      UPDATE automation_fires SET state = ?, reason = ?, answer_id = ?, ended_at = CASE WHEN ? = 'decline' THEN datetime('now') END
      WHERE id = ? AND state = 'waiting_approval'
    `).run(decision === 'start' ? 'reserved' : 'skipped', decision === 'start' ? null : 'declined', answerId, decision, id).changes > 0;
  }

  /** A person is asked, or asked again, about `input`. False when it was not to be started. */
  askAgain(id: number, input: FireInput, reason: string): boolean {
    return this.db.prepare(`
      UPDATE automation_fires SET state = 'waiting_approval', reason = ?, reason_detail = NULL, input_json = ?, input_hash = ?,
        rev = rev + 1, child_thread_id = NULL, snapshot_json = NULL, approved_hash = NULL, waiting_since = NULL,
        unattended_author_id = NULL
      WHERE id = ? AND state = 'reserved'
    `).run(reason, JSON.stringify(input), hashFireInput(input), id).changes > 0;
  }

  /** Waiting ones are of the approval that is on: turning on again does not ask about them twice. */
  adoptWaiting(automationId: number, approvalNo: number): void {
    this.db.prepare("UPDATE automation_fires SET approval_no = ? WHERE automation_id = ? AND state = 'waiting_approval'")
      .run(approvalNo, automationId);
  }

  /** Why one to be started is not started yet, which says nothing of how long it has waited for room. */
  setReason(id: number, reason: string): void {
    this.db.prepare("UPDATE automation_fires SET reason = ?, reason_detail = NULL WHERE id = ? AND state = 'reserved'").run(reason, id);
  }

  /** The `due` fires of an automation that have no run. */
  unstartedDue(automationId: number): AutomationFire[] {
    const rows = this.db.prepare(`SELECT ${COLUMNS} FROM automation_fires WHERE ${UNSTARTED_DUE} ORDER BY id`).all(automationId) as FireRow[];
    return rows.map(toFire);
  }

  cancelUnstartedDue(automationId: number, reason: string): void {
    this.db.prepare(`UPDATE automation_fires SET state = 'cancelled', cancel_requested = 1, reason = ?, reason_detail = NULL,
      waiting_since = NULL, ended_at = datetime('now') WHERE ${UNSTARTED_DUE}`).run(reason, automationId);
  }

  /** What a `due` fire is to start from, written after it was looked at. False when it is no longer to be started. */
  setSnapshot(id: number, snapshot: string, fingerprint: string): boolean {
    return this.db.prepare("UPDATE automation_fires SET snapshot_json = ?, approved_hash = ? WHERE id = ? AND state = 'reserved'")
      .run(snapshot, fingerprint, id).changes > 0;
  }

  setSkipped(id: number, reason: string): boolean {
    return this.db.prepare(`UPDATE automation_fires SET state = 'skipped', reason = ?, reason_detail = NULL, waiting_since = NULL,
      ended_at = datetime('now') WHERE id = ? AND state = 'reserved'`).run(reason, id).changes > 0;
  }

  hasNewerDue(automationId: number, fireId: number): boolean {
    return this.db.prepare("SELECT 1 FROM automation_fires WHERE automation_id = ? AND kind = 'due' AND id > ?")
      .get(automationId, fireId) !== undefined;
  }

  hasWaitingApproval(automationId: number): boolean {
    return this.db.prepare("SELECT 1 FROM automation_fires WHERE automation_id = ? AND state = 'waiting_approval'")
      .get(automationId) !== undefined;
  }

  find(id: number): AutomationFire | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM automation_fires WHERE id = ?`).get(id) as FireRow | undefined;
    return row ? toFire(row) : null;
  }

  findByRequest(requestId: string): (AutomationFire & { approvedHash: string }) | null {
    const row = this.db.prepare(`SELECT ${COLUMNS}, approved_hash FROM automation_fires WHERE start_request_id = ?`)
      .get(requestId) as (FireRow & { approved_hash: string }) | undefined;
    return row ? { ...toFire(row), approvedHash: row.approved_hash } : null;
  }

  /** What the fire starts from, as it was written with it. */
  startsFrom(id: number): { snapshot: string; fingerprint: string } {
    return this.db.prepare('SELECT snapshot_json AS snapshot, approved_hash AS fingerprint FROM automation_fires WHERE id = ?')
      .get(id) as { snapshot: string; fingerprint: string };
  }

  nextNumber(automationId: number): number {
    return this.db.prepare('SELECT COALESCE(MAX(number), 0) + 1 FROM automation_fires WHERE automation_id = ?').pluck().get(automationId) as number;
  }

  /** Newest first, those made before the fire `before` when it is named. */
  page(automationId: number, limit: number, before: number | null): AutomationFire[] {
    const rows = this.db.prepare(`SELECT ${COLUMNS} FROM automation_fires WHERE automation_id = ? AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?`)
      .all(automationId, before, before, limit) as FireRow[];
    return rows.map(toFire);
  }

  /** The fires something is still to be done about. */
  unfinished(): AutomationFire[] {
    const rows = this.db.prepare(`SELECT ${COLUMNS} FROM automation_fires WHERE state IN ('reserved', 'started') ORDER BY id`).all() as FireRow[];
    return rows.map(toFire);
  }

  /** The fires of an automation that may be at work: not ended, or ended with a partner not seen to have stopped. */
  mayBeAtWork(automationId: number): AutomationFire[] {
    const rows = this.db.prepare(`
      SELECT ${COLUMNS} FROM automation_fires f WHERE f.automation_id = ? AND (f.state IN ('reserved', 'started') OR ${PARTNER_NOT_STOPPED}) ORDER BY f.id
    `).all(automationId) as FireRow[];
    return rows.map(toFire);
  }

  /** The fire that waits for the end of this run, if one does. */
  startedWith(run: RunRef): AutomationFire | null {
    const requestId = this.db.prepare('SELECT start_request_id FROM runs WHERE id = ?').pluck().get(run.runId) as string | null | undefined;
    if (!requestId) return null;
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM automation_fires WHERE start_request_id = ? AND child_thread_id = ? AND state = 'started'`)
      .get(requestId, run.taskId) as FireRow | undefined;
    return row ? toFire(row) : null;
  }

  /** False when the fire is no longer to be given a thread. */
  setChildThread(id: number, childThreadId: number): boolean {
    return this.db.prepare("UPDATE automation_fires SET child_thread_id = ? WHERE id = ? AND state = 'reserved' AND child_thread_id IS NULL")
      .run(childThreadId, id).changes > 0;
  }

  setWaiting(id: number, reason: string, detail: string, since: string): void {
    this.db.prepare(`UPDATE automation_fires SET reason = ?, reason_detail = ?, waiting_since = COALESCE(waiting_since, ?)
      WHERE id = ? AND state = 'reserved'`).run(reason, detail, since, id);
  }

  /** False when the fire was no longer to be started. */
  setStarted(id: number, runId: number): boolean {
    return this.db.prepare(`UPDATE automation_fires SET state = 'started', run_id = ?, reason = NULL, reason_detail = NULL, waiting_since = NULL
      WHERE id = ? AND state = 'reserved'`).run(runId, id).changes > 0;
  }

  /** Keeps what was made for a fire that was already over. */
  recordUnwantedRun(id: number, runId: number): void {
    this.db.prepare("UPDATE automation_fires SET run_id = ?, reason_detail = 'A run was made after the fire was over, and was stopped' WHERE id = ?")
      .run(runId, id);
  }

  /** False, as of the other ways a fire ends, when the fire was not in a state it ends from: nothing was written. */
  setEnded(id: number, outcome: NonNullable<AutomationFire['outcome']>, reason: string | null): boolean {
    return this.db.prepare(`UPDATE automation_fires SET state = 'ended', outcome = ?, reason = ?, ended_at = datetime('now')
      WHERE id = ? AND state = 'started'`).run(outcome, reason, id).changes > 0;
  }

  /** Of a fire that has just ended with its run done: its worktree is to be looked at. */
  setCleanupDue(id: number, since: string): void {
    this.db.prepare("UPDATE automation_fires SET worktree_cleanup = 'pending', worktree_since = ? WHERE id = ?").run(since, id);
  }

  /** The removal did not happen: it is looked at again later. */
  setCleanupPending(id: number): void {
    this.db.prepare("UPDATE automation_fires SET worktree_cleanup = 'pending', worktree_path = NULL, worktree_branch = NULL WHERE id = ?").run(id);
  }

  /** Written right before the folder is removed: what a hub that goes away in the middle reads. */
  setCleanupRemoving(id: number, path: string, branch: string | null): void {
    this.db.prepare("UPDATE automation_fires SET worktree_cleanup = 'removing', worktree_path = ?, worktree_branch = ? WHERE id = ?")
      .run(path, branch, id);
  }

  setCleanupRemoved(id: number): void {
    this.db.prepare("UPDATE automation_fires SET worktree_cleanup = 'removed', worktree_code = NULL, worktree_detail = NULL WHERE id = ?").run(id);
  }

  /** `path`: the folder, by which one that is kept as partly removed or moved aside is looked at again. */
  setCleanupKept(id: number, code: NonNullable<FireCleanup['code']>, detail: string | null, path: string): void {
    this.db.prepare(`UPDATE automation_fires SET worktree_cleanup = 'kept', worktree_code = ?, worktree_detail = ?, worktree_path = ?
      WHERE id = ?`).run(code, detail, path, id);
  }

  /** Nothing is said of the worktree: it was gone already, or another run has taken this one's place. */
  dropCleanup(id: number): void {
    this.db.prepare('UPDATE automation_fires SET worktree_cleanup = NULL, worktree_path = NULL, worktree_branch = NULL WHERE id = ?').run(id);
  }

  /**
   * The fires whose worktree is still to be looked at, or was being removed; and those left partly removed or moved aside,
   * which may since have been finished or put back.
   */
  cleanupUnfinished(): number[] {
    return this.db.prepare(`SELECT id FROM automation_fires WHERE worktree_cleanup IN ('pending', 'removing')
      OR (worktree_cleanup = 'kept' AND worktree_code IN ('partly_removed', 'moved_aside')) ORDER BY id`).pluck().all() as number[];
  }

  /** The worktrees written on the runs of the automation's fires that are over, by server and path. */
  worktreesOfEndedFires(automationId: number): Array<{ serverName: string | null; path: string }> {
    return this.db.prepare(`SELECT DISTINCT r.server_name AS serverName, r.worktree_path AS path
      FROM automation_fires f JOIN runs r ON r.task_id = f.child_thread_id
      WHERE f.automation_id = ? AND f.state IN ('ended', 'failed', 'cancelled', 'skipped') AND r.worktree_path IS NOT NULL`)
      .all(automationId) as Array<{ serverName: string | null; path: string }>;
  }

  setFailed(id: number, reason: string, detail: string | null, runId: number | null): boolean {
    return this.db.prepare(`UPDATE automation_fires SET state = 'failed', reason = ?, reason_detail = ?, run_id = COALESCE(?, run_id), ended_at = datetime('now')
      WHERE id = ? AND state IN ('reserved', 'started')`).run(reason, detail, runId, id).changes > 0;
  }

  /** Ends a fire that has no run, so that it never starts. */
  setCancelled(id: number, reason: string): void {
    this.db.prepare(`UPDATE automation_fires SET state = 'cancelled', cancel_requested = 1, reason = ?, reason_detail = NULL, ended_at = datetime('now')
      WHERE id = ? AND state IN ('reserved', 'waiting_approval')`).run(reason, id);
  }

  /** Kept, so that a hub that goes away before the run has stopped still stops it. */
  requestCancel(id: number): void {
    this.db.prepare("UPDATE automation_fires SET cancel_requested = 1 WHERE id = ? AND state IN ('reserved', 'started')").run(id);
  }

  /**
   * Whether a thread is still as its fire made it: not put away, its title and description not written, and nothing of
   * `TRACES_OF_USE` in it.
   */
  isUntouched(threadId: number, title: string): boolean {
    const traces = Object.entries(TRACES_OF_USE).map(([table, of]) => `AND NOT EXISTS (SELECT 1 FROM ${table} WHERE ${of})`).join(' ');
    return this.db.prepare(`SELECT 1 FROM tasks t WHERE t.id = ? AND t.archived_at IS NULL AND t.title = ?
      AND COALESCE(t.description, '') = '' ${traces}`).get(threadId, title) !== undefined;
  }
}
