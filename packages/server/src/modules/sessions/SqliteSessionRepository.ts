import type { SqliteDatabase } from '../../shared/db/Database';
import type { Effort, PermissionMode, Session, SessionOwner } from './Session';

export interface NewSession {
  taskId: number | null;
  projectId: number;
  serverName: string;
  harnessSessionId: string;
  cwd: string;
  configDir: string | null;
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
}

export interface SessionSettings {
  title: string | null;
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
}

interface SessionRow {
  id: number;
  task_id: number | null;
  project_id: number;
  server_name: string;
  harness: 'claude';
  harness_session_id: string;
  cwd: string;
  config_dir: string | null;
  model: string | null;
  effort: Effort | null;
  permission_mode: PermissionMode;
  owner: SessionOwner;
  generation: number;
  runner_instance: number;
  window_id: number | null;
  cli_session_id: string | null;
  title: string | null;
  problem: Session['problem'];
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

function toSession(row: SessionRow): Session {
  return {
    id: row.id, taskId: row.task_id, projectId: row.project_id, serverName: row.server_name, harness: row.harness,
    harnessSessionId: row.harness_session_id, cwd: row.cwd, configDir: row.config_dir, model: row.model, effort: row.effort,
    permissionMode: row.permission_mode, owner: row.owner, generation: row.generation, runnerInstance: row.runner_instance,
    windowId: row.window_id, cliSessionId: row.cli_session_id,
    title: row.title, problem: row.problem, createdAt: row.created_at, updatedAt: row.updated_at, archivedAt: row.archived_at,
  };
}

export class SqliteSessionRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(data: NewSession): Session {
    const result = this.db.prepare(`
      INSERT INTO sessions (task_id, project_id, server_name, harness, harness_session_id, cwd, config_dir, model, effort, permission_mode)
      VALUES (@taskId, @projectId, @serverName, 'claude', @harnessSessionId, @cwd, @configDir, @model, @effort, @permissionMode)
    `).run(data);
    return this.find(Number(result.lastInsertRowid))!;
  }

  find(id: number): Session | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined;
    return row ? toSession(row) : null;
  }

  list(filter: { projectId?: number; archived: boolean }): Session[] {
    const rows = this.db.prepare(`
      SELECT * FROM sessions
      WHERE (archived_at IS NOT NULL) = @archived AND (@projectId IS NULL OR project_id = @projectId)
      ORDER BY updated_at DESC, id DESC
    `).all({ archived: filter.archived ? 1 : 0, projectId: filter.projectId ?? null }) as SessionRow[];
    return rows.map(toSession);
  }

  update(id: number, settings: SessionSettings): void {
    this.db.prepare(`
      UPDATE sessions SET title = @title, model = @model, effort = @effort, permission_mode = @permissionMode, updated_at = datetime('now')
      WHERE id = @id
    `).run({ id, ...settings });
  }

  /** Hands the conversation over: a new generation, and nothing of the last one's window. */
  setOwner(id: number, owner: 'chat' | 'cli'): void {
    this.db.prepare(`
      UPDATE sessions SET owner = ?, generation = generation + 1, window_id = NULL, cli_session_id = NULL, updated_at = datetime('now')
      WHERE id = ?
    `).run(owner, id);
  }

  setWindow(id: number, windowId: number): void {
    this.db.transaction(() => {
      // A window that was given another conversation before is this one's now.
      this.db.prepare('UPDATE sessions SET window_id = NULL WHERE window_id = ?').run(windowId);
      this.db.prepare('UPDATE sessions SET window_id = ? WHERE id = ?').run(windowId, id);
    })();
  }

  /** Whether a conversation the chat has, or had before, has this ID and the chat holds it now. */
  isChatOwned(harnessSessionId: string): boolean {
    return this.db.prepare(`
      SELECT 1 FROM sessions s
      WHERE s.owner = 'chat' AND s.archived_at IS NULL AND (
        s.harness_session_id = @id
        OR EXISTS (SELECT 1 FROM session_conversations c WHERE c.session_id = s.id AND c.harness_session_id = @id)
      )
    `).get({ id: harnessSessionId }) !== undefined;
  }

  /** Names a conversation that has no name; one a person gave stays. */
  nameIfUnnamed(id: number, title: string): void {
    this.db.prepare('UPDATE sessions SET title = ? WHERE id = ? AND title IS NULL').run(title, id);
  }

  touch(id: number): void {
    this.db.prepare("UPDATE sessions SET updated_at = datetime('now') WHERE id = ?").run(id);
  }

  archive(id: number): void {
    this.db.prepare("UPDATE sessions SET archived_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(id);
  }

  /** The harness gave the conversation a new ID: the row follows it and the old one is kept. False: another row has it. */
  changeConversation(id: number, previous: string, next: string): boolean {
    try {
      this.db.transaction(() => {
        this.db.prepare("UPDATE sessions SET harness_session_id = ?, updated_at = datetime('now') WHERE id = ?").run(next, id);
        this.db.prepare('INSERT OR IGNORE INTO session_conversations (session_id, harness_session_id) VALUES (?, ?)').run(id, previous);
      })();
      return true;
    } catch (err) {
      if ((err as { code?: string }).code !== 'SQLITE_CONSTRAINT_UNIQUE') throw err;
      return false;
    }
  }

  setProblem(id: number, problem: NonNullable<Session['problem']>): void {
    this.db.prepare("UPDATE sessions SET problem = ?, updated_at = datetime('now') WHERE id = ?").run(problem, id);
  }

  /** Every harness ID the conversation has had, the current one first. Empty when the row is gone. */
  conversationIds(id: number): string[] {
    const current = this.find(id)?.harnessSessionId;
    return current === undefined ? [] : [current, ...this.conversations(id).map((c) => c.harnessSessionId)];
  }

  /** Whether a headless conversation has or had this ID: its file is not to be taken for a terminal window's. */
  isHeadlessConversation(harnessSessionId: string): boolean {
    return this.db.prepare(`
      SELECT 1 FROM sessions WHERE harness_session_id = @id
      UNION ALL SELECT 1 FROM session_conversations WHERE harness_session_id = @id
    `).get({ id: harnessSessionId }) !== undefined;
  }

  conversations(id: number): { harnessSessionId: string; endedAt: string }[] {
    return this.db.prepare('SELECT harness_session_id AS harnessSessionId, ended_at AS endedAt FROM session_conversations WHERE session_id = ? ORDER BY rowid')
      .all(id) as { harnessSessionId: string; endedAt: string }[];
  }

  /** The number of the next runner of this conversation, saved before it is started. */
  nextRunnerInstance(id: number): number {
    const row = this.db.prepare('UPDATE sessions SET runner_instance = runner_instance + 1 WHERE id = ? RETURNING runner_instance')
      .get(id) as { runner_instance: number };
    return row.runner_instance;
  }

  isTrusted(projectId: number, serverName: string, realPath: string): boolean {
    return this.db.prepare('SELECT 1 FROM project_trust WHERE project_id = ? AND server_name = ? AND real_path = ?')
      .get(projectId, serverName, realPath) !== undefined;
  }

  trust(projectId: number, serverName: string, realPath: string): void {
    this.db.prepare('INSERT OR IGNORE INTO project_trust (project_id, server_name, real_path) VALUES (?, ?, ?)')
      .run(projectId, serverName, realPath);
  }
}
