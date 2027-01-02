import type { SqliteDatabase } from '../../shared/db/Database';
import { ThreadError, type NewThread, type Thread, type ThreadFilter, type ThreadOrigin } from './Thread';

interface ThreadRow {
  id: number;
  title: string;
  project_id: number | null;
  parent_id: number | null;
  main_session_id: number | null;
  archived_at: string | null;
  archived_with_parent: number;
  thread_origin: ThreadOrigin | null;
  created_at: string;
  updated_at: string;
}

const THREAD_COLUMNS = 'id, title, project_id, parent_id, main_session_id, archived_at, archived_with_parent, thread_origin, created_at, updated_at';

function toThread(row: ThreadRow): Thread {
  return {
    id: row.id,
    title: row.title,
    projectId: row.project_id,
    parentId: row.parent_id,
    mainSessionId: row.main_session_id,
    archivedAt: row.archived_at,
    archivedWithParent: row.archived_with_parent === 1,
    origin: row.thread_origin,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Gives a thread whose title follows its main conversation that conversation's title; without one it is left. */
export function followMainTitle(db: SqliteDatabase, threadId: number): void {
  db.prepare(
    "UPDATE tasks SET title = COALESCE((SELECT title FROM sessions WHERE id = tasks.main_session_id), '') WHERE id = ? AND title_from_main = 1 AND main_session_id IS NOT NULL",
  ).run(threadId);
}

/** Threads live in `tasks`: a thread with a project is a task, one without is cross-project. */
export class SqliteThreadRepository {
  constructor(private readonly db: SqliteDatabase) {}

  transaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  create(input: NewThread): Thread {
    return this.db.transaction((): Thread => {
      const parentId = input.parentId ?? null;
      if (parentId !== null) {
        const parent = this.db.prepare('SELECT id, parent_id, archived_at FROM tasks WHERE id = ?').get(parentId) as
          | { id: number; parent_id: number | null; archived_at: string | null }
          | undefined;
        if (!parent) throw new ThreadError('parent_not_found', `Parent thread ${parentId} does not exist`);
        if (parent.archived_at !== null) {
          throw new ThreadError('parent_archived', `Parent thread ${parentId} is archived; restore the parent thread first`);
        }
        if (parent.parent_id !== null) throw new ThreadError('too_deep', `Thread ${parentId} already has a parent`);
        if (input.projectId === null) {
          throw new ThreadError('project_required', 'A thread with a parent requires a project');
        }
      }
      if (input.projectId !== null) {
        const project = this.db.prepare('SELECT 1 FROM projects WHERE id = ?').get(input.projectId);
        if (!project) throw new ThreadError('project_not_found', `Project ${input.projectId} does not exist`);
      }
      const made = this.db
        .prepare("INSERT INTO tasks (project_id, parent_id, title, description, source, source_ref, thread_origin, input_trust, created_by_session_id) VALUES (?, ?, ?, ?, ?, ?, 'thread', ?, ?)")
        .run(
          input.projectId, parentId, input.title, input.description ?? null, input.issue?.source ?? 'local', input.issue?.url ?? null,
          input.outside ? 'untrusted' : 'trusted', input.createdBySessionId ?? null,
        );
      const thread = this.find(Number(made.lastInsertRowid));
      if (!thread) throw new Error('Inserted thread is missing');
      return thread;
    })();
  }

  /** The sub-threads that say what they were made from, those put away last. */
  madeFrom(parentId: number): Array<{ id: number; source: string; sourceRef: string; archived: boolean }> {
    const rows = this.db
      .prepare(`SELECT id, source, source_ref, archived_at FROM tasks WHERE parent_id = ? AND source != 'local' AND source_ref IS NOT NULL
        ORDER BY (archived_at IS NOT NULL), id`)
      .all(parentId) as { id: number; source: string; source_ref: string; archived_at: string | null }[];
    return rows.map(({ id, source, source_ref, archived_at }) => ({ id, source, sourceRef: source_ref, archived: archived_at !== null }));
  }

  /** A chat's thread stops being one: it is no longer removed or put away along with its last conversation. */
  keepWithoutConversations(id: number): void {
    this.db.prepare("UPDATE tasks SET thread_origin = 'thread' WHERE id = ? AND thread_origin = 'chat'").run(id);
  }

  find(id: number): Thread | null {
    const row = this.db.prepare(`SELECT ${THREAD_COLUMNS} FROM tasks WHERE id = ?`).get(id) as ThreadRow | undefined;
    return row ? toThread(row) : null;
  }

  list(filter: ThreadFilter = {}): Thread[] {
    const conditions: string[] = [];
    const params: Array<number | null> = [];
    if (filter.projectId !== undefined) {
      conditions.push(filter.projectId === null ? 'project_id IS NULL' : 'project_id = ?');
      if (filter.projectId !== null) params.push(filter.projectId);
    }
    if (filter.parentId !== undefined) {
      conditions.push(filter.parentId === null ? 'parent_id IS NULL' : 'parent_id = ?');
      if (filter.parentId !== null) params.push(filter.parentId);
    }
    if (filter.archived !== undefined) {
      conditions.push(filter.archived ? 'archived_at IS NOT NULL' : 'archived_at IS NULL');
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT ${THREAD_COLUMNS} FROM tasks ${where} ORDER BY updated_at DESC, id DESC`)
      .all(...params) as ThreadRow[];
    return rows.map(toThread);
  }

  /** False, and nothing written, while a conversation of the thread is open: the check and the mark are one statement. */
  markArchived(id: number, withParent: boolean): boolean {
    const result = this.db
      .prepare(
        "UPDATE tasks SET archived_at = COALESCE(archived_at, datetime('now')), archived_with_parent = ?, updated_at = datetime('now') WHERE id = ? AND NOT EXISTS (SELECT 1 FROM sessions WHERE task_id = tasks.id AND archived_at IS NULL)",
      )
      .run(withParent ? 1 : 0, id);
    if (result.changes > 0) return true;
    if (!this.find(id)) throw new ThreadError('thread_not_found', `Thread ${id} does not exist`);
    return false;
  }

  markUnarchived(id: number): void {
    const result = this.db
      .prepare("UPDATE tasks SET archived_at = NULL, archived_with_parent = 0, updated_at = datetime('now') WHERE id = ?")
      .run(id);
    if (result.changes === 0) throw new ThreadError('thread_not_found', `Thread ${id} does not exist`);
  }

  hasOpenConversations(threadId: number): boolean {
    return this.db.prepare('SELECT 1 FROM sessions WHERE task_id = ? AND archived_at IS NULL').get(threadId) !== undefined;
  }

  /** Brings back what was archived with the thread: for a thread whose archiving stopped half way, which was never marked. */
  restoreConversations(threadId: number): void {
    this.db.prepare('UPDATE sessions SET archived_at = NULL, archived_with_thread = 0 WHERE task_id = ? AND archived_with_thread = 1').run(threadId);
  }

  setArchivedWithParent(id: number, withParent: boolean): void {
    const result = this.db.prepare('UPDATE tasks SET archived_with_parent = ? WHERE id = ?').run(withParent ? 1 : 0, id);
    if (result.changes === 0) throw new ThreadError('thread_not_found', `Thread ${id} does not exist`);
  }

  rename(id: number, title: string): void {
    const result = this.db
      .prepare("UPDATE tasks SET title = ?, title_from_main = 0, updated_at = datetime('now') WHERE id = ?")
      .run(title, id);
    if (result.changes === 0) throw new ThreadError('thread_not_found', `Thread ${id} does not exist`);
  }

  setMainSession(id: number, sessionId: number | null): void {
    this.db.transaction((): void => {
      const thread = this.db.prepare('SELECT id FROM tasks WHERE id = ?').get(id);
      if (!thread) throw new ThreadError('thread_not_found', `Thread ${id} does not exist`);
      if (sessionId !== null) {
        const session = this.db.prepare('SELECT task_id, for_step FROM sessions WHERE id = ?').get(sessionId) as
          | { task_id: number | null; for_step: number }
          | undefined;
        if (!session) throw new ThreadError('session_not_found', `Session ${sessionId} does not exist`);
        if (session.for_step === 1) throw new ThreadError('step_session_not_openable', `Step session ${sessionId} cannot be the main conversation`);
        if (session.task_id !== id) {
          throw new ThreadError('session_not_in_thread', `Session ${sessionId} does not belong to thread ${id}`);
        }
      }
      this.db
        .prepare("UPDATE tasks SET main_session_id = ?, updated_at = datetime('now') WHERE id = ?")
        .run(sessionId, id);
      followMainTitle(this.db, id);
    })();
  }
}
