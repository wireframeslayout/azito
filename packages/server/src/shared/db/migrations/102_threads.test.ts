import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';
import { foreignKeyViolations, GENERATION_CHECKS, takeBaseline } from '../generation/checks';
import { seedHardCases } from '../testing/hardCaseFixtures';

const opened: Database.Database[] = [];

afterEach(() => {
  while (opened.length > 0) opened.pop()!.close();
});

function track(db: Database.Database): Database.Database {
  opened.push(db);
  return db;
}

/** A database from just before migration 102 (generation 2, after migration 100). */
function beforeThreads(): Database.Database {
  const db = track(new Database(':memory:'));
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {}, 102);
  return db;
}

function insertRow(db: Database.Database, table: string, row: Record<string, unknown>): number {
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  return Number(db.prepare(sql).run(...Object.values(row)).lastInsertRowid);
}

function seedBase(db: Database.Database): void {
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  db.prepare("INSERT INTO units (id, name) VALUES (1, 'u')").run();
  db.prepare("INSERT INTO servers (name, type, host) VALUES ('s', 'local', 'localhost')").run();
}

function addTask(db: Database.Database, row: Record<string, unknown> = {}): number {
  return insertRow(db, 'tasks', { project_id: 1, title: 't', ...row });
}

function addRun(db: Database.Database, taskId: number): number {
  return insertRow(db, 'runs', { task_id: taskId, number: 1, status: 'running' });
}

function addWindow(db: Database.Database, taskId: number, runId: number): number {
  return insertRow(db, 'windows', {
    owner_type: 'task', task_id: taskId, server_name: 's', tmux_target: `ws:task-${taskId}`, is_primary: 1, run_id: runId,
  });
}

function addSession(db: Database.Database, taskId: number, harnessSessionId = 'hs-1'): number {
  return insertRow(db, 'sessions', {
    task_id: taskId, project_id: 1, server_name: 's', harness: 'claude', harness_session_id: harnessSessionId,
    cwd: '/work', permission_mode: 'default',
  });
}

function addLog(db: Database.Database, taskId: number, runId: number): number {
  return insertRow(db, 'execution_log', { task_id: taskId, unit_id: 1, type: 'command', content: 'c', run_id: runId });
}

describe('migration 102: threads', () => {
  it('keeps every existing row and column value, makes project_id nullable, and adds the two new columns and indexes', () => {
    const db = beforeThreads();
    seedBase(db);
    addTask(db, {
      id: 7, unit_id: 1, server_name: 's', title: 't1', description: 'd1', status: 'review', priority: 5,
      tmux_window: 'win', source: 'github', source_ref: '#7', self_review_count: 3, self_review_max_attempts: 4,
      require_plan_approval: 0, branch: 'b', changed_files: '["a"]', pr_url: 'u', worktree_path: '/w',
      worktree_branch: 'wb', base_branch: 'main', plan_markdown: '# plan', pending_questions: '[]',
      review_subagent: '{"enabled":true,"provider":"p","model":"m"}', implement_subagent: '{"enabled":false,"provider":"p","model":"m"}',
      target_branch: 'dev', summary_json: '{}', agent_session_id: 'sid', skip_pr: 1, working_directory: '/work',
      current_phase: 'testing', input_trust: 'untrusted', execution_approved_fingerprint_hash: 'fp',
      pending_operation: 'follow_up', pending_operation_window_id: 9, pending_operation_prior_status: 'review',
      created_by_kind: 'task', created_by_id: 3, created_via_generation: 2, sleep_after_push: 60,
      distribution_repository_id: 4, pending_follow_up_body: 'body', pending_follow_up_phases: '["review"]',
      created_at: '2025-01-02 03:04:05', updated_at: '2025-01-03 03:04:05',
    });
    addTask(db, { id: 8, title: 't2' });

    const infoBefore = db.pragma('table_info(tasks)') as Array<{ cid: number; name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>;
    const columnsBefore = infoBefore.map((c) => c.name);
    const rowsBefore = db.prepare(`SELECT ${columnsBefore.map((c) => `"${c}"`).join(', ')} FROM tasks ORDER BY id`).all();

    applyMigrations(db, {});

    const info = db.pragma('table_info(tasks)') as Array<{ cid: number; name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>;
    expect(info.slice(0, infoBefore.length)).toEqual(infoBefore.map((column) => (column.name === 'project_id' ? { ...column, notnull: 0 } : column)));
    expect(info.slice(infoBefore.length).map((c) => c.name)).toEqual(['parent_id', 'main_session_id', 'archived_at', 'archived_with_parent', 'thread_origin', 'title_from_main']);
    expect(info.find((c) => c.name === 'parent_id')?.notnull).toBe(0);
    expect(info.find((c) => c.name === 'main_session_id')?.notnull).toBe(0);

    const rowsAfter = db.prepare(`SELECT ${columnsBefore.map((c) => `"${c}"`).join(', ')} FROM tasks ORDER BY id`).all();
    expect(rowsAfter).toEqual(rowsBefore);
    expect(db.prepare('SELECT id, parent_id, main_session_id FROM tasks ORDER BY id').all()).toEqual([
      { id: 7, parent_id: null, main_session_id: null },
      { id: 8, parent_id: null, main_session_id: null },
    ]);

    const foreignKeys = (db.pragma('foreign_key_list(tasks)') as Array<{ from: string; table: string; to: string; on_delete: string }>)
      .map((key) => `${key.from}->${key.table}.${key.to}:${key.on_delete}`)
      .sort();
    expect(foreignKeys).toEqual([
      'main_session_id->sessions.id:SET NULL',
      'parent_id->tasks.id:SET NULL',
      'project_id->projects.id:CASCADE',
      'server_name->servers.name:SET NULL',
      'unit_id->units.id:SET NULL',
    ]);

    const indexes = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'tasks' ORDER BY name").all();
    expect(indexes).toEqual([
      { name: 'idx_tasks_created_by', sql: 'CREATE INDEX idx_tasks_created_by ON tasks(created_by_kind, created_by_id, created_via_generation)' },
      { name: 'idx_tasks_parent', sql: 'CREATE INDEX idx_tasks_parent ON tasks(parent_id)' },
    ]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'tasks_old%'").all()).toEqual([]);
    for (const table of ['runs', 'windows', 'sessions', 'execution_log', 'agent_turns', 'run_discarded_writes']) {
      const ddl = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string }).sql;
      expect(ddl, table).not.toContain('tasks_old_102');
      expect(ddl, table).toContain('REFERENCES tasks');
    }
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.prepare('SELECT version FROM _migrations WHERE version = 102').get()).toEqual({ version: 102 });
  });

  it('keeps the rows that point at a task through runs, windows, sessions, logs, turns, tokens and discarded writes', () => {
    const db = beforeThreads();
    seedBase(db);
    const taskId = addTask(db);
    const runId = addRun(db, taskId);
    const windowId = addWindow(db, taskId, runId);
    const sessionId = addSession(db, taskId);
    const logId = addLog(db, taskId, runId);
    const turnId = insertRow(db, 'agent_turns', { task_id: taskId, unit_id: 1, kind: 'phase', nonce: 'n', run_id: runId });
    const tokenId = insertRow(db, 'task_tokens', { task_id: taskId, token_hash: 'h', window_generation: 1, run_id: runId });
    insertRow(db, 'run_discarded_writes', { task_id: taskId, run_id: runId, write: 'w' });

    applyMigrations(db, {});

    expect(db.prepare('SELECT task_id FROM runs WHERE id = ?').get(runId)).toEqual({ task_id: taskId });
    expect(db.prepare('SELECT task_id, run_id FROM windows WHERE id = ?').get(windowId)).toEqual({ task_id: taskId, run_id: runId });
    expect(db.prepare('SELECT task_id FROM sessions WHERE id = ?').get(sessionId)).toEqual({ task_id: taskId });
    expect(db.prepare('SELECT task_id, run_id FROM execution_log WHERE id = ?').get(logId)).toEqual({ task_id: taskId, run_id: runId });
    expect(db.prepare('SELECT task_id, run_id FROM agent_turns WHERE id = ?').get(turnId)).toEqual({ task_id: taskId, run_id: runId });
    expect(db.prepare('SELECT task_id, run_id FROM task_tokens WHERE id = ?').get(tokenId)).toEqual({ task_id: taskId, run_id: runId });
    expect(db.prepare('SELECT COUNT(*) AS n FROM run_discarded_writes WHERE task_id = ?').get(taskId)).toEqual({ n: 1 });
    expect(db.pragma('foreign_key_check')).toEqual([]);

    db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);

    expect(db.prepare('SELECT id FROM runs WHERE id = ?').get(runId)).toBeUndefined();
    expect(db.prepare('SELECT id FROM windows WHERE id = ?').get(windowId)).toBeUndefined();
    expect(db.prepare('SELECT id FROM agent_turns WHERE id = ?').get(turnId)).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS n FROM run_discarded_writes WHERE task_id = ?').get(taskId)).toEqual({ n: 0 });
    expect(db.prepare('SELECT task_id FROM sessions WHERE id = ?').get(sessionId)).toEqual({ task_id: null });
    expect(db.prepare('SELECT task_id, run_id FROM execution_log WHERE id = ?').get(logId)).toEqual({ task_id: null, run_id: null });
    expect(db.prepare('SELECT task_id, run_id FROM task_tokens WHERE id = ?').get(tokenId)).toEqual({ task_id: taskId, run_id: runId });
  });

  it('clears parent_id when the parent is deleted and main_session_id when the session is deleted', () => {
    const db = beforeThreads();
    seedBase(db);
    const parentId = addTask(db);
    const childId = addTask(db);
    applyMigrations(db, {});

    db.prepare('UPDATE tasks SET parent_id = ? WHERE id = ?').run(parentId, childId);
    const sessionId = addSession(db, childId);
    db.prepare('UPDATE tasks SET main_session_id = ? WHERE id = ?').run(sessionId, childId);
    expect(db.prepare('SELECT parent_id, main_session_id FROM tasks WHERE id = ?').get(childId)).toEqual({ parent_id: parentId, main_session_id: sessionId });

    db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
    expect(db.prepare('SELECT parent_id, main_session_id FROM tasks WHERE id = ?').get(childId)).toEqual({ parent_id: parentId, main_session_id: null });

    db.prepare('DELETE FROM tasks WHERE id = ?').run(parentId);
    expect(db.prepare('SELECT parent_id, main_session_id FROM tasks WHERE id = ?').get(childId)).toEqual({ parent_id: null, main_session_id: null });
  });

  it('never issues a task id again after the highest row was deleted before the migration', () => {
    const db = beforeThreads();
    seedBase(db);
    addTask(db, { id: 42 });
    db.prepare('DELETE FROM tasks WHERE id = 42').run();

    applyMigrations(db, {});

    const id = Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (NULL, 'thread')").run().lastInsertRowid);
    expect(id).toBeGreaterThan(42);
  });

  it('migrates a database with no tasks rows', () => {
    const db = beforeThreads();
    seedBase(db);
    expect(db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 });

    applyMigrations(db, {});

    expect(db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 });
    const made = db.prepare("INSERT INTO tasks (project_id, title) VALUES (NULL, 'first')").run();
    expect(db.prepare('SELECT id, title, project_id, parent_id, main_session_id FROM tasks WHERE id = ?').get(Number(made.lastInsertRowid))).toEqual({
      id: Number(made.lastInsertRowid), title: 'first', project_id: null, parent_id: null, main_session_id: null,
    });
  });

  it('migrates a database whose sqlite_sequence has no row for tasks', () => {
    const db = beforeThreads();
    seedBase(db);
    addTask(db, { id: 1 });
    addTask(db, { id: 2 });
    db.prepare("DELETE FROM sqlite_sequence WHERE name = 'tasks'").run();
    expect(db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'tasks'").get()).toBeUndefined();

    applyMigrations(db, {});

    expect(db.prepare('SELECT id FROM tasks ORDER BY id').all()).toEqual([{ id: 1 }, { id: 2 }]);
    const id = Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (NULL, 'next')").run().lastInsertRowid);
    expect(id).toBeGreaterThan(2);
  });

  it('stops before rebuilding when the tasks table has a column the migration does not know', () => {
    const db = beforeThreads();
    seedBase(db);
    addTask(db, { id: 1, title: 'keep' });
    db.exec('ALTER TABLE tasks ADD COLUMN surprise TEXT');

    expect(() => applyMigrations(db, {})).toThrow(/migration 102/);

    const columns = (db.pragma('table_info(tasks)') as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toContain('surprise');
    expect(db.prepare('SELECT id, title FROM tasks').all()).toEqual([{ id: 1, title: 'keep' }]);
    expect(db.prepare('SELECT version FROM _migrations WHERE version = 102').get()).toBeUndefined();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'tasks_old%'").all()).toEqual([]);
  });

  it('passes every check of a generation build from the hard cases, keeping the deleted highest id unused', () => {
    const db = track(new Database(':memory:'));
    const cases = seedHardCases(db);
    const sourceViolations = foreignKeyViolations(db);
    const baseline = takeBaseline(db);

    applyMigrations(db, {});

    for (const check of GENERATION_CHECKS) {
      expect(() => check.run({ copy: db, baseline, sourceViolations, appliedBefore: new Set() }), check.name).not.toThrow();
    }
    const id = Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (NULL, 'thread')").run().lastInsertRowid);
    expect(id).toBeGreaterThan(cases.deletedHighest);
  });
});
