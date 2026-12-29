import type { SqliteDatabase } from '../../../shared/db/Database';
import { ThreadError } from '../Thread';
import { ThreadNoteError, type ThreadNote, type ThreadNoteVersion, type ThreadNoteVersionSummary, type ThreadNoteWrite, type ThreadNoteWriter } from './ThreadNote';

interface NoteRow {
  thread_id: number; body: string; version: number; updated_by_kind: 'operator' | 'session'; updated_by_id: number | null; updated_at: string;
}

const noteColumns = 'thread_id, body, version, updated_by_kind, updated_by_id, updated_at';

function fromRow(row: NoteRow): ThreadNote {
  return {
    threadId: row.thread_id,
    body: row.body,
    version: row.version,
    updatedBy: row.updated_by_kind === 'operator' ? { kind: 'operator' } : { kind: 'session', sessionId: row.updated_by_id! },
    updatedAt: row.updated_at,
  };
}

const emptyNote = (threadId: number): ThreadNote => ({ threadId, body: '', version: 0, updatedBy: null, updatedAt: null });

export class SqliteThreadNoteRepository {
  constructor(private readonly db: SqliteDatabase) {}

  find(threadId: number): ThreadNote {
    this.requireThread(threadId);
    const row = this.db.prepare(`SELECT ${noteColumns} FROM thread_notes WHERE thread_id = ?`).get(threadId) as NoteRow | undefined;
    return row ? fromRow(row) : emptyNote(threadId);
  }

  listVersions(threadId: number): ThreadNoteVersionSummary[] {
    this.requireThread(threadId);
    const rows = this.db.prepare('SELECT thread_id, version, updated_by_kind, updated_by_id, updated_at FROM thread_note_versions WHERE thread_id = ? ORDER BY version DESC')
      .all(threadId) as Array<Pick<NoteRow, 'thread_id' | 'version' | 'updated_by_kind' | 'updated_by_id' | 'updated_at'>>;
    return rows.map((row) => ({
      threadId: row.thread_id,
      version: row.version,
      updatedBy: row.updated_by_kind === 'operator' ? { kind: 'operator' } : { kind: 'session', sessionId: row.updated_by_id! },
      updatedAt: row.updated_at,
    }));
  }

  findVersion(threadId: number, version: number): ThreadNoteVersion {
    this.requireThread(threadId);
    const row = this.db.prepare(`SELECT ${noteColumns} FROM thread_note_versions WHERE thread_id = ? AND version = ?`).get(threadId, version) as NoteRow | undefined;
    if (!row) throw new ThreadNoteError('note_version_not_found');
    return { ...fromRow(row), updatedAt: row.updated_at };
  }

  write(threadId: number, input: ThreadNoteWrite, by: ThreadNoteWriter): ThreadNote {
    return this.db.transaction(() => {
      const thread = this.requireThread(threadId);
      if (thread.archived_at !== null) throw new ThreadError('thread_archived', `Thread ${threadId} is archived`);
      const currentRow = this.db.prepare(`SELECT ${noteColumns} FROM thread_notes WHERE thread_id = ?`).get(threadId) as NoteRow | undefined;
      const current = currentRow ? fromRow(currentRow) : emptyNote(threadId);
      if (input.body === current.body) return current;
      if (input.baseVersion !== current.version) throw new ThreadNoteError('note_changed', current);

      const version = current.version + 1;
      const updatedAt = new Date().toISOString();
      this.db.prepare(`INSERT INTO thread_notes (${noteColumns}) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(thread_id) DO UPDATE SET body = excluded.body, version = excluded.version,
          updated_by_kind = excluded.updated_by_kind, updated_by_id = excluded.updated_by_id, updated_at = excluded.updated_at`)
        .run(threadId, input.body, version, by.kind, by.kind === 'operator' ? null : by.sessionId, updatedAt);
      this.db.prepare(`INSERT INTO thread_note_versions (${noteColumns}) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(threadId, input.body, version, by.kind, by.kind === 'operator' ? null : by.sessionId, updatedAt);
      // The latest 20, and the last one a person wrote: a conversation that writes often does not push it out.
      this.db.prepare(`DELETE FROM thread_note_versions WHERE thread_id = ? AND version NOT IN
        (SELECT version FROM thread_note_versions WHERE thread_id = ? ORDER BY version DESC LIMIT 20)
        AND version IS NOT (SELECT MAX(version) FROM thread_note_versions WHERE thread_id = ? AND updated_by_kind = 'operator')`)
        .run(threadId, threadId, threadId);
      return { threadId, body: input.body, version, updatedBy: by, updatedAt };
    })();
  }

  private requireThread(threadId: number): { archived_at: string | null } {
    const row = this.db.prepare('SELECT archived_at FROM tasks WHERE id = ?').get(threadId) as { archived_at: string | null } | undefined;
    if (!row) throw new ThreadError('thread_not_found', `Thread ${threadId} does not exist`);
    return row;
  }
}
