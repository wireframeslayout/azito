import type { ThreadReference } from '@azito/contract';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { toReference, type ReferenceRow } from '../references/SqliteThreadReferenceRepository';

/** The code points `String.prototype.trim` removes: SQLite's own `trim` takes only spaces. */
const BLANKS = [9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279];

export interface ArtifactReference {
  /** What names the target: the same pull request in two threads has the same key. */
  key: string;
  reference: ThreadReference;
}

export interface ArtifactNote {
  threadId: number;
  version: number;
  updatedAt: string;
}

/** Each method is one query, however many threads are asked about. */
export class SqliteThreadArtifactRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /** The thread and its sub-threads; empty when there is no such thread. */
  family(threadId: number): number[] {
    const rows = this.db.prepare('SELECT id FROM tasks WHERE id = ? OR parent_id = ?').all(threadId, threadId) as { id: number }[];
    return rows.some((row) => row.id === threadId) ? rows.map((row) => row.id) : [];
  }

  /** Pull requests and marked references, oldest first. */
  references(threadIds: number[]): ArtifactReference[] {
    const rows = this.db.prepare(
      `SELECT * FROM thread_references
       WHERE thread_id IN (SELECT value FROM json_each(?)) AND (kind = 'pull_request' OR artifact = 1) ORDER BY id`,
    ).all(JSON.stringify(threadIds)) as ReferenceRow[];
    return rows.map((row) => ({ key: row.target_key, reference: toReference(row) }));
  }

  /** The notes that say something. */
  notes(threadIds: number[]): ArtifactNote[] {
    return this.db.prepare(
      `SELECT thread_id AS threadId, version, updated_at AS updatedAt FROM thread_notes
       WHERE thread_id IN (SELECT value FROM json_each(?)) AND trim(body, char(${BLANKS.join(', ')})) <> ''`,
    ).all(JSON.stringify(threadIds)) as ArtifactNote[];
  }

  /** Every conversation of the threads, those of workflow steps too: what they made is the thread's. */
  conversationThreads(threadIds: number[]): Map<number, number> {
    const rows = this.db.prepare('SELECT id, task_id AS threadId FROM sessions WHERE task_id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(threadIds)) as { id: number; threadId: number }[];
    return new Map(rows.map((row) => [row.id, row.threadId]));
  }
}
