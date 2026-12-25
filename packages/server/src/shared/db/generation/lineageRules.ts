import type { LineageRule } from './lineage';

/** Where the current generation's migrations move data: a migration that copies or re-files rows adds its rule here. */

const RUN_COLUMNS = [
  'status', 'current_phase', 'self_review_count', 'tmux_window', 'worktree_path', 'worktree_branch', 'plan_markdown',
  'pending_questions', 'changed_files', 'summary_json', 'pr_url', 'agent_session_id', 'distribution_repository_id',
  'execution_approved_fingerprint_hash', 'pending_operation', 'pending_operation_window_id', 'pending_operation_prior_status',
  'pending_follow_up_body', 'pending_follow_up_phases',
] as const;

/** Columns both sides keep: the run records the value it started from. */
const SHARED_COLUMNS = ['unit_id', 'server_name', 'base_branch'] as const;

/** What a task with no run reads as. Every other run column of such a task is NULL. */
const WITHOUT_RUN: Partial<Record<(typeof RUN_COLUMNS)[number], string>> = { status: "'open'", self_review_count: '0' };

/**
 * Every task with what it reads as from here on: its migrated run, or the values of a task that never ran. A value that was
 * left behind therefore shows as a difference, whichever tasks the migration chose to give a run.
 */
const RUN_OF_EACH_TASK = `(
  SELECT task_id, created_at, ${SHARED_COLUMNS.join(', ')}, ${RUN_COLUMNS.join(', ')} FROM runs WHERE migrated = 1
  UNION ALL
  SELECT id, created_at, ${SHARED_COLUMNS.join(', ')}, ${RUN_COLUMNS.map((c) => `${WITHOUT_RUN[c] ?? 'NULL'} AS ${c}`).join(', ')}
  FROM tasks WHERE NOT EXISTS (SELECT 1 FROM runs WHERE runs.task_id = tasks.id)
)`;

const same = (column: string): { from: string; to: string } => ({ from: column, to: column });

const taskState: LineageRule = {
  name: 'task state to its run',
  migration: 93,
  from: { table: 'tasks', key: 'id' },
  to: { table: RUN_OF_EACH_TASK, key: 'task_id' },
  owner: { from: 'id', to: 'task_id' },
  content: [...RUN_COLUMNS, ...SHARED_COLUMNS].map(same),
  time: [same('created_at')],
};

/** A record of a task is under that task's run; one whose task is gone is under none. */
function recordsOf(table: string, time: string): LineageRule {
  const owner = `CASE WHEN ${table}.run_id IS NOT NULL THEN runs.task_id
    WHEN EXISTS (SELECT 1 FROM tasks WHERE tasks.id = ${table}.task_id) THEN NULL ELSE ${table}.task_id END`;
  return {
    name: `${table} under the run of its task`,
    migration: 93,
    from: { table, key: `${table}.rowid` },
    to: { table: `${table} LEFT JOIN runs ON runs.id = ${table}.run_id`, key: `${table}.rowid` },
    owner: { from: `${table}.task_id`, to: owner },
    content: [],
    time: [{ from: `${table}.${time}`, to: `${table}.${time}` }],
  };
}

export const LINEAGE_RULES: readonly LineageRule[] = [
  taskState,
  recordsOf('agent_turns', 'started_at'),
  recordsOf('execution_log', 'created_at'),
  recordsOf('windows', 'created_at'),
  recordsOf('supervisor_launches', 'created_at'),
  recordsOf('browser_groups', 'created_at'),
  recordsOf('task_tokens', 'issued_at'),
];
