import type Database from 'better-sqlite3';

export const version = 93;
export const description = 'runs: one row per execution of a task, its immutable snapshots, and run_id on the records of a run';

/** Columns of `tasks` that belong to a run from here on, with the value a run that never happened has (SQL). */
const RUN_STATE: ReadonlyArray<readonly [column: string, initial: string]> = [
  ['status', "'open'"],
  ['current_phase', 'NULL'],
  ['self_review_count', '0'],
  ['tmux_window', 'NULL'],
  ['worktree_path', 'NULL'],
  ['worktree_branch', 'NULL'],
  ['plan_markdown', 'NULL'],
  ['pending_questions', 'NULL'],
  ['changed_files', 'NULL'],
  ['summary_json', 'NULL'],
  ['pr_url', 'NULL'],
  ['agent_session_id', 'NULL'],
  ['distribution_repository_id', 'NULL'],
  ['execution_approved_fingerprint_hash', 'NULL'],
  ['pending_operation', 'NULL'],
  ['pending_operation_window_id', 'NULL'],
  ['pending_operation_prior_status', 'NULL'],
  ['pending_follow_up_body', 'NULL'],
  ['pending_follow_up_phases', 'NULL'],
];

/** Approval and gate state can be recorded before anything ran: it alone does not make a run a started one. */
const NOT_A_TRACE: readonly string[] = [
  'execution_approved_fingerprint_hash', 'pending_operation', 'pending_operation_window_id',
  'pending_operation_prior_status', 'pending_follow_up_body', 'pending_follow_up_phases',
];

const RECORD_TABLES = ['agent_turns', 'execution_log', 'windows', 'supervisor_launches', 'browser_groups', 'task_tokens'] as const;

/** Where the earliest trace of a task's run may be dated from. */
const DATED_RECORDS: ReadonlyArray<readonly [table: string, column: string]> = [
  ['execution_log', 'created_at'],
  ['agent_turns', 'started_at'],
];

function createTables(db: Database.Database): void {
  // AUTOINCREMENT: tokens, supervisor launches and browser groups keep a run id after its row is gone, so none is reused.
  db.exec(`
    CREATE TABLE runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      current_phase TEXT,
      self_review_count INTEGER NOT NULL DEFAULT 0,
      unit_id INTEGER,
      server_name TEXT,
      base_branch TEXT,
      tmux_window TEXT,
      worktree_path TEXT,
      worktree_branch TEXT,
      plan_markdown TEXT,
      pending_questions TEXT,
      changed_files TEXT,
      summary_json TEXT,
      pr_url TEXT,
      agent_session_id TEXT,
      distribution_repository_id INTEGER,
      execution_approved_fingerprint_hash TEXT,
      approval_format INTEGER NOT NULL DEFAULT 1,
      approved_snapshot_id INTEGER,
      pending_operation TEXT,
      pending_operation_window_id INTEGER,
      pending_operation_prior_status TEXT,
      pending_follow_up_body TEXT,
      pending_follow_up_phases TEXT,
      migrated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      started_at TEXT,
      ended_at TEXT,
      end_reason TEXT CHECK (end_reason IN ('superseded', 'withdrawn')),
      UNIQUE (task_id, number)
    );
    CREATE UNIQUE INDEX idx_runs_one_working ON runs(task_id)
      WHERE status IN ('running', 'in_progress', 'waiting_input', 'phase_review', 'pending_approval');

    CREATE TABLE run_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('execution', 'migrated', 'inherited')),
      content TEXT NOT NULL,
      fingerprint TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX idx_run_snapshots_run ON run_snapshots(run_id, id);
    CREATE TRIGGER run_snapshots_are_not_rewritten BEFORE UPDATE ON run_snapshots
    BEGIN SELECT RAISE(ABORT, 'a run snapshot is never rewritten'); END;

    -- A run has ended while its status says nothing is working and it has begun; a resumed run has not ended.
    CREATE TRIGGER runs_end_follows_status AFTER UPDATE OF status ON runs WHEN NEW.status IS NOT OLD.status
    BEGIN
      UPDATE runs SET ended_at = CASE WHEN NEW.status IN ('running', 'in_progress', 'waiting_input', 'phase_review', 'pending_approval', 'open')
        THEN NULL ELSE datetime('now') END WHERE id = NEW.id;
    END;

    -- A run that goes to work has begun, also one that only waited for an execution and was continued instead.
    CREATE TRIGGER runs_working_has_begun AFTER UPDATE OF status ON runs
    WHEN NEW.status IN ('running', 'in_progress') AND NEW.started_at IS NULL
    BEGIN
      UPDATE runs SET started_at = datetime('now') WHERE id = NEW.id;
    END;

    -- What a closed run tried to write and was not allowed to: the write's name only, never a value.
    CREATE TABLE run_discarded_writes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      write TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

function addRunIds(db: Database.Database): void {
  // Tokens, supervisor launches and browser groups outlive their task, as their task_id does: no foreign key.
  const referencing = new Set(['agent_turns', 'execution_log', 'windows']);
  for (const table of RECORD_TABLES) {
    const reference = referencing.has(table) ? ' REFERENCES runs(id) ON DELETE SET NULL' : '';
    db.exec(`ALTER TABLE ${table} ADD COLUMN run_id INTEGER${reference}`);
    db.exec(`CREATE INDEX idx_${table}_run_id ON ${table}(run_id)`);
  }
}

/** True for a task that shows any trace of having run. */
function tracesOfARun(): string {
  const columns = RUN_STATE.filter(([column]) => !NOT_A_TRACE.includes(column)).map(([column, initial]) => `t.${column} IS NOT ${initial}`);
  const records = RECORD_TABLES.map((table) => `EXISTS (SELECT 1 FROM ${table} r WHERE r.task_id = t.id)`);
  return [...columns, ...records].join(' OR ');
}

/** When the run began, as far as the records say: its earliest dated record, or the task's creation. */
function startOfRun(): string {
  const earliest = DATED_RECORDS.map(([table, column]) => `SELECT MIN(${column}) AS at FROM ${table} WHERE task_id = t.id`).join(' UNION ALL ');
  return `COALESCE((SELECT MIN(at) FROM (${earliest})), t.created_at)`;
}

/**
 * One run for each task that shows a trace of one, holding what the task row held. A task with nothing but an approval or a
 * gate block gets a run that has not started; an untouched open task gets none.
 */
function moveRunState(db: Database.Database): void {
  const columns = RUN_STATE.map(([column]) => column);
  const trace = tracesOfARun();
  const gateState = RUN_STATE.filter(([column]) => NOT_A_TRACE.includes(column)).map(([column, initial]) => `t.${column} IS NOT ${initial}`).join(' OR ');
  // A run that may still be working, or has not begun, has no end.
  const unended = "('running', 'in_progress', 'waiting_input', 'phase_review', 'pending_approval', 'open')";
  db.exec(`
    INSERT INTO runs (task_id, number, unit_id, server_name, base_branch, ${columns.join(', ')}, migrated, created_at, started_at, ended_at)
    SELECT t.id, 1, t.unit_id, t.server_name, t.base_branch, ${columns.map((c) => `t.${c}`).join(', ')}, 1, t.created_at,
      CASE WHEN ${trace} THEN ${startOfRun()} END,
      CASE WHEN t.status NOT IN ${unended} THEN t.updated_at END
    FROM tasks t WHERE ${trace} OR ${gateState}
  `);
}

/** Every record of a task goes to its migrated run: which older attempt it was from is not known, and is not guessed. */
function fileRecords(db: Database.Database): void {
  for (const table of RECORD_TABLES) {
    db.exec(`
      UPDATE ${table} SET run_id = (SELECT id FROM runs WHERE runs.task_id = ${table}.task_id AND runs.number = 1)
      WHERE task_id IS NOT NULL
    `);
  }
}

/** The Unit as it is now; what it was when the task ran is not known. It is history only, never an approval. */
function snapshotMigratedUnits(db: Database.Database): void {
  db.exec(`
    INSERT INTO run_snapshots (run_id, kind, content)
    SELECT runs.id, 'migrated', json_object('unitAtMigration', json_object(
        'id', u.id, 'name', u.name, 'unitType', u.unit_type, 'systemPrompt', u.system_prompt, 'phaseConfig', u.phase_config,
        'workerType', u.worker_type, 'workerModel', u.worker_model, 'workerExtraArgs', u.worker_extra_args,
        'workerExecutionMode', u.worker_execution_mode, 'workerRuntime', u.worker_runtime,
        'selfReviewMaxAttempts', u.self_review_max_attempts, 'reviewSubagent', u.review_subagent,
        'implementSubagent', u.implement_subagent, 'sleepAfterPush', u.sleep_after_push))
    FROM runs
    JOIN tasks ON tasks.id = runs.task_id
    LEFT JOIN projects ON projects.id = tasks.project_id
    JOIN units u ON u.id = COALESCE(tasks.unit_id, projects.default_unit_id)
    WHERE runs.migrated = 1
  `);
}

export function up(db: Database.Database): void {
  createTables(db);
  addRunIds(db);
  moveRunState(db);
  fileRecords(db);
  snapshotMigratedUnits(db);
}
