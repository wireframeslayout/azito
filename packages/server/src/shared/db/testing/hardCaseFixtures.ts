import type Database from 'better-sqlite3';
import { applyMigrations } from '../Database';
import { FIRST_MIGRATION_OF_GENERATION } from '../generation/generations';

/**
 * A generation 1 database full of the cases a migration gets wrong: every status, traces of a run on tasks that say they never
 * ran, records that disagree with the status, conversation ids that differ between task, window and pane, one issue twice, the
 * highest id deleted, a task that was working when the old version stopped, and a reference that was broken already.
 * Every text value starts with `secret-` so that a test can show that a report does not carry it.
 */
export interface HardCases {
  /** One task per status, keyed by status, each with a full set of traces (`open` has none). */
  byStatus: Record<string, number>;
  /** `open` tasks that each have exactly one kind of trace. */
  openWithTrace: Record<'window' | 'worktree' | 'plan' | 'conversation' | 'log', number>;
  /** An open task nothing ever happened to. */
  untouched: number;
  /** An untrusted task whose execution was approved before it was ever started. */
  preApproved: number;
  runningNow: number;
  twiceImported: [number, number];
  /** The id of a task that was deleted and had the highest id. */
  deletedHighest: number;
}

/** Every task status; a test holds it against the one the code declares (`shared` does not import a module). */
export const FIXTURE_STATUSES = ['open', 'running', 'phase_review', 'pending_approval', 'waiting_input', 'review', 'in_progress', 'done', 'failed', 'archived'] as const;

const PANE_SESSIONS = JSON.stringify({ '1': '00000000-0000-4000-8000-000000000003', '2': '00000000-0000-4000-8000-000000000004' });

function insert(db: Database.Database, table: string, row: Record<string, unknown>): number {
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  return Number(db.prepare(sql).run(...Object.values(row)).lastInsertRowid);
}

function addTask(db: Database.Database, values: Record<string, unknown> = {}): number {
  return insert(db, 'tasks', { project_id: 1, unit_id: 1, title: 'secret-title', description: 'secret-description', ...values });
}

function addWindow(db: Database.Database, taskId: number, values: Record<string, unknown> = {}): number {
  return insert(db, 'windows', {
    owner_type: 'task', task_id: taskId, server_name: 'local', tmux_target: `secret-ws:task-${taskId}`, is_primary: 1,
    agent_session_id: '00000000-0000-4000-8000-000000000002', claude_pane_sessions: PANE_SESSIONS, ...values,
  });
}

function addLog(db: Database.Database, taskId: number | null, type = 'command'): number {
  return insert(db, 'execution_log', { task_id: taskId, unit_id: 1, type, content: `secret-log-${taskId}-${type}`, created_at: '2026-01-02 03:04:05' });
}

/** A task that ran: results, a window, a turn with its event, log lines, a token, a supervisor launch and a browser group. */
function addRanTask(db: Database.Database, status: string): number {
  const id = addTask(db, {
    status, current_phase: 'implementing', self_review_count: 1, tmux_window: 'secret-window', branch: 'secret-branch',
    worktree_path: `/secret/.worktrees/task-${status}`, worktree_branch: `secret-task-${status}`, base_branch: 'main',
    plan_markdown: 'secret-plan', summary_json: '{"secret-summary":1}', changed_files: 'secret-file', pr_url: 'secret-pr',
    agent_session_id: '00000000-0000-4000-8000-000000000001', server_name: 'local', created_at: '2026-01-01 00:00:00',
    pending_questions: status === 'waiting_input' ? '[{"text":"secret-question","type":"text"}]' : null,
    pending_operation: status === 'pending_approval' ? 'follow_up' : null,
    pending_operation_prior_status: status === 'pending_approval' ? 'review' : null,
    pending_follow_up_body: status === 'pending_approval' ? 'secret-comment' : null,
    input_trust: status === 'pending_approval' ? 'untrusted' : 'trusted',
    pending_follow_up_phases: status === 'pending_approval' ? '["implementing"]' : null,
    execution_approved_fingerprint_hash: status === 'review' ? 'secret-fingerprint' : null,
    distribution_repository_id: status === 'done' ? 1 : null,
  });
  const windowId = addWindow(db, id);
  const turnId = insert(db, 'agent_turns', { task_id: id, unit_id: 1, kind: 'phase', phase: 'implementing', nonce: 'secret-nonce', status: 'completed' });
  insert(db, 'agent_turn_events', { turn_id: turnId, type: 'complete', payload: '{"output":"secret-output"}', source: 'http' });
  addLog(db, id);
  addLog(db, id, 'user_comment');
  insert(db, 'task_tokens', { task_id: id, token_hash: `secret-hash-${id}`, window_generation: 1 });
  insert(db, 'supervisor_launches', { launch_id: `secret-launch-${id}`, server_name: 'local', target: `secret-ws:task-${id}`, task_id: id, window_id: windowId, bootstrap_hash: 'secret' });
  insert(db, 'browser_groups', { group_id: `secret-group-${id}`, server_name: 'local', task_id: id });
  return id;
}

function addOpenWithTraces(db: Database.Database): HardCases['openWithTrace'] {
  const window = addTask(db);
  addWindow(db, window, { sleeping: 1 });
  const log = addTask(db);
  addLog(db, log);
  return {
    window,
    log,
    worktree: addTask(db, { worktree_path: '/secret/.worktrees/task-w', worktree_branch: 'secret-w' }),
    plan: addTask(db, { plan_markdown: 'secret-plan' }),
    conversation: addTask(db, { agent_session_id: '00000000-0000-4000-8000-000000000005' }),
  };
}

/** The task the previous version was working on: a running turn, a live token and a registered supervisor. */
function addRunningNow(db: Database.Database): number {
  const id = addRanTask(db, 'running');
  insert(db, 'agent_turns', { task_id: id, unit_id: 1, kind: 'phase', phase: 'testing', nonce: 'secret-live', status: 'running' });
  db.prepare("UPDATE supervisor_launches SET status = 'active' WHERE task_id = ?").run(id);
  return id;
}

/** References that point nowhere, as an old database may hold them: history of a task that was deleted long ago. */
function addLeftovers(db: Database.Database): void {
  addLog(db, null);
  insert(db, 'task_tokens', { task_id: 9999, token_hash: 'secret-orphan', window_generation: 1 });
  db.pragma('foreign_keys = OFF');
  insert(db, 'tasks', { project_id: 9999, title: 'secret-orphan' });
  db.pragma('foreign_keys = ON');
}

function seedOwners(db: Database.Database): void {
  insert(db, 'units', { id: 1, name: 'secret-unit' });
  insert(db, 'projects', { id: 1, name: 'secret-project', default_unit_id: 1 });
}

/** Builds the fixture into an empty database. */
export function seedHardCases(db: Database.Database): HardCases {
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {}, FIRST_MIGRATION_OF_GENERATION[2]);
  seedOwners(db);
  const byStatus: Record<string, number> = { open: addTask(db) };
  for (const status of FIXTURE_STATUSES) {
    if (status !== 'open' && status !== 'running') byStatus[status] = addRanTask(db, status);
  }
  const runningNow = addRunningNow(db);
  byStatus.running = runningNow;
  const openWithTrace = addOpenWithTraces(db);
  // The status says nothing happened; the records say a turn is running.
  insert(db, 'agent_turns', { task_id: byStatus.open, unit_id: 1, kind: 'phase', nonce: 'secret-mismatch', status: 'running' });
  const issue = { source: 'github', source_ref: 'secret/repo#1', input_trust: 'untrusted' };
  const twiceImported: [number, number] = [addTask(db, issue), addTask(db, issue)];
  addLeftovers(db);
  const untouched = addTask(db);
  const preApproved = addTask(db, { input_trust: 'untrusted', execution_approved_fingerprint_hash: 'secret-preapproved' });
  const deletedHighest = addTask(db);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(deletedHighest);
  return { byStatus, openWithTrace, untouched, preApproved, runningNow, twiceImported, deletedHighest };
}
