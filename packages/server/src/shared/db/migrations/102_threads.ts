import type Database from 'better-sqlite3';

export const version = 102;
export const description = 'Threads: a task can have no project, a parent thread (two levels), and the conversation to open first';

interface ExistingColumn {
  name: string;
  type: 'INTEGER' | 'TEXT';
  /** `pragma table_info.notnull` before this migration. */
  notNull: boolean;
  /** The rebuilt table makes this column nullable (only `project_id`). */
  dropNotNull?: true;
  /** `pragma table_info.dflt_value` before this migration: `'NULL'` is the SQL text, null is no default. */
  defaultValue: string | null;
  pk?: true;
  /** Clause not derived from `table_info` (the inline foreign key of `server_name`). */
  extra?: string;
}

/**
 * The columns of `tasks` before this migration, in `cid` order. This is the one list used both to check the existing table and
 * to build the copy into the rebuilt table: a column added to `tasks` by another migration makes this check stop the rebuild
 * instead of being dropped silently.
 */
const EXISTING_COLUMNS: readonly ExistingColumn[] = [
  { name: 'id', type: 'INTEGER', notNull: false, defaultValue: null, pk: true },
  { name: 'project_id', type: 'INTEGER', notNull: true, dropNotNull: true, defaultValue: null },
  { name: 'unit_id', type: 'INTEGER', notNull: false, defaultValue: null },
  { name: 'title', type: 'TEXT', notNull: true, defaultValue: null },
  { name: 'description', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'status', type: 'TEXT', notNull: true, defaultValue: "'open'" },
  { name: 'priority', type: 'INTEGER', notNull: false, defaultValue: '0' },
  { name: 'tmux_window', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'source', type: 'TEXT', notNull: true, defaultValue: "'local'" },
  { name: 'source_ref', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'created_at', type: 'TEXT', notNull: true, defaultValue: "datetime('now')" },
  { name: 'updated_at', type: 'TEXT', notNull: true, defaultValue: "datetime('now')" },
  { name: 'self_review_count', type: 'INTEGER', notNull: true, defaultValue: '0' },
  { name: 'self_review_max_attempts', type: 'INTEGER', notNull: false, defaultValue: 'NULL' },
  { name: 'require_plan_approval', type: 'INTEGER', notNull: true, defaultValue: '1' },
  { name: 'branch', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'changed_files', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'pr_url', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'worktree_path', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'worktree_branch', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'base_branch', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'plan_markdown', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'pending_questions', type: 'TEXT', notNull: false, defaultValue: 'NULL' },
  { name: 'review_subagent', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'implement_subagent', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'target_branch', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'summary_json', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'agent_session_id', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'skip_pr', type: 'INTEGER', notNull: true, defaultValue: '0' },
  { name: 'working_directory', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'server_name', type: 'TEXT', notNull: false, defaultValue: null, extra: 'REFERENCES servers(name) ON DELETE SET NULL' },
  { name: 'current_phase', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'input_trust', type: 'TEXT', notNull: true, defaultValue: "'trusted'" },
  { name: 'execution_approved_fingerprint_hash', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'pending_operation', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'pending_operation_window_id', type: 'INTEGER', notNull: false, defaultValue: null },
  { name: 'pending_operation_prior_status', type: 'TEXT', notNull: false, defaultValue: null },
  { name: 'created_by_kind', type: 'TEXT', notNull: true, defaultValue: "'operator'" },
  { name: 'created_by_id', type: 'INTEGER', notNull: false, defaultValue: null },
  { name: 'created_via_generation', type: 'INTEGER', notNull: false, defaultValue: null },
  { name: 'sleep_after_push', type: 'INTEGER', notNull: false, defaultValue: null },
  { name: 'distribution_repository_id', type: 'INTEGER', notNull: false, defaultValue: null },
  { name: 'pending_follow_up_body', type: 'TEXT', notNull: false, defaultValue: 'NULL' },
  { name: 'pending_follow_up_phases', type: 'TEXT', notNull: false, defaultValue: 'NULL' },
];

const EXPECTED_FOREIGN_KEYS = [
  { from: 'project_id', table: 'projects', to: 'id', onDelete: 'CASCADE' },
  { from: 'unit_id', table: 'units', to: 'id', onDelete: 'SET NULL' },
  { from: 'server_name', table: 'servers', to: 'name', onDelete: 'SET NULL' },
] as const;

const OLD_TABLE = 'tasks_old_102';

function quote(name: string): string {
  return `"${name}"`;
}

function describeColumn(column: { name: string; type: string; notNull: boolean; defaultValue: string | null; pk: boolean }): string {
  return `${column.name} ${column.type}${column.notNull ? ' NOT NULL' : ''}${column.defaultValue === null ? '' : ` DEFAULT ${column.defaultValue}`}${column.pk ? ' PRIMARY KEY' : ''}`;
}

/** Stops the rebuild when `tasks` is not the table this migration was written to copy: a column added elsewhere is never dropped. */
function assertExistingTable(db: Database.Database): void {
  const actual = db.pragma('table_info(tasks)') as Array<{ cid: number; name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>;
  if (actual.length !== EXISTING_COLUMNS.length) {
    throw new Error(`migration 102: tasks has ${actual.length} columns, expected ${EXISTING_COLUMNS.length}; update EXISTING_COLUMNS before rebuilding`);
  }
  for (let index = 0; index < EXISTING_COLUMNS.length; index++) {
    const column = EXISTING_COLUMNS[index];
    const found = actual[index];
    const expected = { name: column.name, type: column.type, notNull: column.notNull, defaultValue: column.defaultValue, pk: column.pk === true };
    const seen = { name: found.name, type: found.type, notNull: found.notnull === 1, defaultValue: found.dflt_value, pk: found.pk === 1 };
    if (seen.name !== expected.name || seen.type !== expected.type || seen.notNull !== expected.notNull || seen.defaultValue !== expected.defaultValue || seen.pk !== expected.pk) {
      throw new Error(`migration 102: tasks column ${index} is ${describeColumn(seen)}, expected ${describeColumn(expected)}`);
    }
  }
  const foreignKeys = (db.pragma('foreign_key_list(tasks)') as Array<{ from: string; table: string; to: string; on_delete: string }>)
    .map((key) => `${key.from}->${key.table}.${key.to}:${key.on_delete}`)
    .sort();
  const expectedForeignKeys = EXPECTED_FOREIGN_KEYS.map((key) => `${key.from}->${key.table}.${key.to}:${key.onDelete}`).sort();
  if (JSON.stringify(foreignKeys) !== JSON.stringify(expectedForeignKeys)) {
    throw new Error(`migration 102: tasks foreign keys are ${foreignKeys.join(', ')}, expected ${expectedForeignKeys.join(', ')}`);
  }
}

function columnDefinition(column: ExistingColumn): string {
  const clauses = [quote(column.name), column.type];
  if (column.pk) clauses.push('PRIMARY KEY AUTOINCREMENT');
  if (column.notNull && !column.dropNotNull) clauses.push('NOT NULL');
  if (column.defaultValue !== null) {
    clauses.push(column.defaultValue.includes('(') ? `DEFAULT (${column.defaultValue})` : `DEFAULT ${column.defaultValue}`);
  }
  if (column.extra) clauses.push(column.extra);
  return clauses.join(' ');
}

function readTasksSequence(db: Database.Database): number | null {
  const hasSequence = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'").get();
  if (!hasSequence) return null;
  const row = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'tasks'").get() as { seq: number } | undefined;
  return row ? row.seq : null;
}

function restoreTasksSequence(db: Database.Database, previous: number | null): void {
  if (previous === null) return;
  const row = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'tasks'").get() as { seq: number } | undefined;
  if (row) db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tasks'").run(previous);
  else db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('tasks', ?)").run(previous);
}

function rebuildTasks(db: Database.Database, previousSequence: number | null): void {
  const columns = EXISTING_COLUMNS.map((column) => quote(column.name)).join(', ');
  const before = (db.prepare(`SELECT COUNT(*) AS n FROM ${OLD_TABLE}`).get() as { n: number }).n;
  db.exec(`
    INSERT INTO tasks (${columns})
    SELECT ${columns} FROM ${OLD_TABLE}
  `);
  const copied = (db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n;
  if (copied !== before) throw new Error(`migration 102: copied ${copied} of ${before} tasks`);
  db.exec(`DROP TABLE ${OLD_TABLE}`);
  restoreTasksSequence(db, previousSequence);
}

/** The constraints of the rebuilt table: the old foreign keys kept, and the two new references on the new columns. */
function createTasks(db: Database.Database): void {
  db.exec(`
    CREATE TABLE tasks (
      ${EXISTING_COLUMNS.map(columnDefinition).join(',\n      ')},
      parent_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
      main_session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (unit_id) REFERENCES units(id) ON DELETE SET NULL
    )
  `);
}

export function up(db: Database.Database): void {
  assertExistingTable(db);
  const previousSequence = readTasksSequence(db);
  db.exec(`ALTER TABLE tasks RENAME TO ${OLD_TABLE}`);
  createTasks(db);
  rebuildTasks(db, previousSequence);
  db.exec('CREATE INDEX idx_tasks_created_by ON tasks(created_by_kind, created_by_id, created_via_generation)');
  db.exec('CREATE INDEX idx_tasks_parent ON tasks(parent_id)');
}
