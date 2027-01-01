import type { RunEngine } from '../runs/Run';
import type { SqliteDatabase } from '../../shared/db/Database';
import type { TaskStatus } from '@azito/contract';
import { currentRunSql } from '../../shared/db/currentRun';
import { runNothingMergedSql } from '../../shared/db/nothingMerged';
import { runStoppedByPersonSql } from '../../shared/db/stoppedByPerson';
import type { ActionKind } from '../actions/Action';
import { latestItemIdSql } from '../workflows/batch/SqliteRunItemRepository';

export interface ThreadViewRow {
  id: number;
  title: string;
  projectId: number | null;
  parentId: number | null;
  mainSessionId: number | null;
  archivedAt: string | null;
  archivedWithParent: boolean;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  openSubthreads: number;
  openActions: { confirm: number; todo: number };
  run: { id: number; status: TaskStatus; engine: RunEngine; stoppedByPerson: boolean; nothingMerged: boolean } | null;
  batch: { parentThreadId: number; runId: number; held: boolean; state: ThreadBatchState } | null;
  automation: {
    enabled: boolean;
    pausedReason: string | null;
    nextRunAt: string | null;
    timeZone: string | null;
    waitingApproval: number;
    lastFailure: 'failed' | 'stopped' | null;
  } | null;
}

export type ThreadBatchState = 'waiting' | 'running' | 'confirm' | 'done' | 'skipped';

export interface ThreadConversationRow {
  id: number;
  taskId: number;
  number: number;
  title: string | null;
  projectId: number;
  archivedAt: string | null;
  updatedAt: string;
}

export interface ThreadViewFilter {
  projectId?: number | null;
  parentId?: number | null;
  archived: boolean;
  limit: number;
  offset: number;
  /** Leaves out the subthreads of fires that are over. */
  withoutDoneFires?: boolean;
}

interface ThreadDbRow {
  id: number;
  title: string;
  project_id: number | null;
  parent_id: number | null;
  main_session_id: number | null;
  archived_at: string | null;
  archived_with_parent: number;
  created_at: string;
  updated_at: string;
  last_activity_at: string;
  open_subthreads: number;
  open_confirms: number;
  open_todos: number;
  run_id: number | null;
  run_status: TaskStatus | null;
  run_engine: RunEngine | null;
  run_stopped_by_person: number;
  run_nothing_merged: number;
  batch_parent_id: number | null;
  batch_run_id: number | null;
  batch_held: number;
  batch_state: ThreadBatchState | null;
  automation_id: number | null;
  automation_enabled: number | null;
  automation_paused_reason: string | null;
  automation_next_at: string | null;
  automation_time_zone: string | null;
  automation_waiting: number;
  automation_last_failure: 'failed' | 'stopped' | null;
}

interface ConversationDbRow {
  id: number;
  task_id: number;
  number: number;
  title: string | null;
  project_id: number;
  archived_at: string | null;
  updated_at: string;
}

function automationOf(row: ThreadDbRow): ThreadViewRow['automation'] {
  if (row.automation_id === null) return null;
  return {
    enabled: row.automation_enabled === 1,
    pausedReason: row.automation_paused_reason,
    nextRunAt: row.automation_next_at,
    timeZone: row.automation_time_zone,
    waitingApproval: row.automation_waiting,
    lastFailure: row.automation_last_failure,
  };
}

function threadView(row: ThreadDbRow): ThreadViewRow {
  return {
    id: row.id,
    title: row.title,
    projectId: row.project_id,
    parentId: row.parent_id,
    mainSessionId: row.main_session_id,
    archivedAt: row.archived_at,
    archivedWithParent: row.archived_with_parent === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastActivityAt: row.last_activity_at,
    openSubthreads: row.open_subthreads,
    openActions: { confirm: row.open_confirms, todo: row.open_todos },
    batch: row.batch_parent_id === null || row.batch_run_id === null || row.batch_state === null ? null
      : { parentThreadId: row.batch_parent_id, runId: row.batch_run_id, held: row.batch_held === 1, state: row.batch_state },
    run: row.run_id === null || row.run_status === null || row.run_engine === null ? null : { id: row.run_id, status: row.run_status, engine: row.run_engine, stoppedByPerson: row.run_stopped_by_person === 1, nothingMerged: row.run_nothing_merged === 1 },
    automation: automationOf(row),
  };
}

const openActionCount = (kind: ActionKind) =>
  `(SELECT COUNT(*) FROM actions a WHERE a.thread_id = t.id AND a.state = 'open' AND a.kind = '${kind}')`;

const CURRENT_RUN_JOIN = `LEFT JOIN runs run ON run.id = ${currentRunSql('t.id')}`;

/**
 * The thread's newest item of a batch, as long as it says something of the thread as it is: held, or settled with the
 * thread's newest run still one a batch made. A batch asks a person only while its step goes on.
 */
const BATCH_JOIN = `LEFT JOIN run_items item ON item.id = ${latestItemIdSql('t.id')}
    AND (item.ended_at IS NULL OR (item.state IN ('done', 'skipped') AND (run.id IS NULL
      OR EXISTS (SELECT 1 FROM run_item_attempts a JOIN run_items i ON i.id = a.item_id WHERE i.thread_id = t.id AND a.child_run_id = run.id))))
  LEFT JOIN run_steps item_step ON item_step.id = item.run_step_id
  LEFT JOIN runs item_run ON item_run.id = item_step.run_id`;

/**
 * The subthread `t` of a fire that is over and holds nothing for a person: the list of the automation's fires leads to it.
 * An automation that runs often makes thousands, which every read of the threads would carry. This is the one place that
 * says which of them are left out; a screen hides nothing of what it is given.
 *
 * It is left in while anything of it is a person's or at work: an unanswered action, a run that has not ended or has a
 * partner not seen to have stopped, a run made after the fire's own, a conversation that is not archived (one with
 * something scheduled too), or a terminal window. What is unread does not keep it.
 */
// Each is looked up by itself: where a pair `(thread, run)` is looked for and not found, SQLite goes through every pair, so
// every other thread costs as much as there are fires over.
const OF_A_FIRE_OVER = (column: 'child_thread_id' | 'run_id'): string => `SELECT f.${column} FROM automation_fires f
    WHERE f.${column} IS NOT NULL AND f.state NOT IN ('waiting_approval', 'reserved', 'started')`;

// The current run is looked up once: a thread without one holds nothing at work.
const DONE_FIRE = `t.id IN (${OF_A_FIRE_OVER('child_thread_id')})
  AND COALESCE((SELECT r.status IN ('review', 'done', 'failed', 'archived') AND r.id IN (${OF_A_FIRE_OVER('run_id')})
    FROM runs r WHERE r.id = ${currentRunSql('t.id')}), 1)
  AND NOT EXISTS (SELECT 1 FROM actions a WHERE a.thread_id = t.id AND a.state = 'open')
  AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.task_id = t.id AND s.archived_at IS NULL AND (s.for_step = 0 OR s.schedules_left = 1))
  AND t.id NOT IN (SELECT w.task_id FROM windows w WHERE w.task_id IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM runs r JOIN run_steps p ON p.run_id = r.id WHERE r.task_id = t.id AND p.stop_pending = 1)`;

/**
 * How the fire that ended last of those the automation made by itself came out, where it did not come out well. One a
 * person tried is not among them, and one a person stopped is nothing to attend to. Skipped and cancelled fires say
 * nothing of how a run came out.
 */
const LAST_FAILURE = `(SELECT CASE WHEN f.state = 'failed' THEN 'failed' WHEN f.outcome = 'stopped' AND f.reason IS NOT 'stopped_by_user' THEN 'stopped' END
    FROM automation_fires f WHERE f.automation_id = auto.id AND f.kind = 'due' AND f.state IN ('ended', 'failed')
    ORDER BY f.ended_at DESC, f.id DESC LIMIT 1)`;

const THREAD_SELECT = `
  SELECT t.id, t.title, t.project_id, t.parent_id, t.main_session_id, t.archived_at, t.archived_with_parent,
    t.created_at, t.updated_at,
    MAX(t.updated_at, COALESCE((SELECT MAX(s.updated_at) FROM sessions s WHERE s.task_id = t.id AND s.for_step = 0), t.updated_at)) AS last_activity_at,
    (SELECT COUNT(*) FROM tasks child WHERE child.parent_id = t.id AND child.archived_at IS NULL) AS open_subthreads,
    ${openActionCount('confirm')} AS open_confirms,
    ${openActionCount('todo')} AS open_todos,
    run.id AS run_id,
    run.status AS run_status,
    run.engine AS run_engine,
    ${runStoppedByPersonSql('run')} AS run_stopped_by_person,
    ${runNothingMergedSql('run')} AS run_nothing_merged,
    item_run.task_id AS batch_parent_id,
    item_run.id AS batch_run_id,
    item.ended_at IS NULL AS batch_held,
    CASE WHEN item.state = 'merging' THEN 'running'
      WHEN item.state = 'confirm' AND item_step.state != 'running' THEN 'waiting'
      ELSE item.state END AS batch_state,
    auto.id AS automation_id,
    auto.enabled AS automation_enabled,
    auto.paused_reason AS automation_paused_reason,
    CASE WHEN auto.enabled = 1 THEN auto.next_at END AS automation_next_at,
    json_extract(auto.trigger_json, '$.timeZone') AS automation_time_zone,
    (SELECT COUNT(*) FROM automation_fires f WHERE f.automation_id = auto.id AND f.state = 'waiting_approval') AS automation_waiting,
    ${LAST_FAILURE} AS automation_last_failure
  FROM tasks t ${CURRENT_RUN_JOIN}
  LEFT JOIN automations auto ON auto.thread_id = t.id
  ${BATCH_JOIN}`;

export class SqliteThreadViewRepository {
  constructor(private readonly db: SqliteDatabase) {}

  list(filter: ThreadViewFilter): { threads: ThreadViewRow[]; total: number; conversations: ThreadConversationRow[] } {
    const { where, params } = this.where(filter);
    const total = (this.db.prepare(`SELECT COUNT(*) AS total FROM tasks t ${where}`).get(...params) as { total: number }).total;
    const rows = this.db.prepare(`${THREAD_SELECT} ${where} ORDER BY last_activity_at DESC, t.id DESC LIMIT ? OFFSET ?`)
      .all(...params, filter.limit, filter.offset) as ThreadDbRow[];
    return { threads: rows.map(threadView), total, conversations: this.conversations(rows.map((row) => row.id)) };
  }

  hasAutomation(id: number): boolean {
    return this.db.prepare('SELECT 1 FROM automations WHERE thread_id = ?').get(id) !== undefined;
  }

  find(id: number): ThreadViewRow | null {
    const row = this.db.prepare(`${THREAD_SELECT} WHERE t.id = ?`).get(id) as ThreadDbRow | undefined;
    return row ? threadView(row) : null;
  }

  /** The subthreads but those of fires that are over, which are only counted (`doneFireChildren`). */
  children(parentId: number): ThreadViewRow[] {
    const rows = this.db.prepare(`${THREAD_SELECT} WHERE t.parent_id = ? AND NOT (${DONE_FIRE}) ORDER BY last_activity_at DESC, t.id DESC`)
      .all(parentId) as ThreadDbRow[];
    return rows.map(threadView);
  }

  /** Those not archived. */
  doneFireChildren(parentId: number): number {
    return this.db.prepare(`SELECT COUNT(*) FROM tasks t WHERE t.parent_id = ? AND t.archived_at IS NULL AND ${DONE_FIRE}`)
      .pluck().get(parentId) as number;
  }

  conversations(taskIds: number[]): ThreadConversationRow[] {
    if (taskIds.length === 0) return [];
    const rows = this.db.prepare(`
      SELECT id, task_id, number, title, project_id, archived_at, updated_at
      FROM sessions WHERE for_step = 0 AND task_id IN (SELECT value FROM json_each(?))
      ORDER BY task_id, id
    `).all(JSON.stringify(taskIds)) as ConversationDbRow[];
    return rows.map((row) => ({
      id: row.id,
      taskId: row.task_id,
      number: row.number,
      title: row.title,
      projectId: row.project_id,
      archivedAt: row.archived_at,
      updatedAt: row.updated_at,
    }));
  }

  private where(filter: ThreadViewFilter): { where: string; params: Array<number> } {
    const conditions: string[] = [];
    const params: number[] = [];
    if (filter.projectId !== undefined) {
      conditions.push(filter.projectId === null ? 't.project_id IS NULL' : 't.project_id = ?');
      if (filter.projectId !== null) params.push(filter.projectId);
    }
    if (filter.parentId !== undefined) {
      conditions.push(filter.parentId === null ? 't.parent_id IS NULL' : 't.parent_id = ?');
      if (filter.parentId !== null) params.push(filter.parentId);
    }
    conditions.push(filter.archived ? 't.archived_at IS NOT NULL' : 't.archived_at IS NULL');
    if (filter.withoutDoneFires) conditions.push(`NOT (${DONE_FIRE})`);
    return { where: `WHERE ${conditions.join(' AND ')}`, params };
  }
}
