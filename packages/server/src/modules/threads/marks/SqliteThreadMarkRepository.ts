import type { ThreadMarks } from '@azito/contract';
import type { SqliteDatabase } from '../../../shared/db/Database';

const ISO = (column: string): string => `strftime('%Y-%m-%dT%H:%M:%fZ', julianday(${column}))`;

type ActionMark = ThreadMarks['actions'][number];
type SubthreadMark = ThreadMarks['subthreads'][number];

/** What the conversations of a thread made, from the hub's own records. What no conversation is known to have made is left out. */
export class SqliteThreadMarkRepository {
  constructor(private readonly db: SqliteDatabase) {}

  list(threadId: number): ThreadMarks {
    const actions = this.db
      .prepare(`SELECT id, session_id AS sessionId, kind, state, ${ISO('created_at')} AS at
        FROM actions WHERE thread_id = ? AND session_id IS NOT NULL ORDER BY id`)
      .all(threadId) as ActionMark[];
    const subthreads = this.db
      .prepare(`SELECT id AS threadId, created_by_session_id AS sessionId, title, archived_at IS NOT NULL AS archived, ${ISO('created_at')} AS at
        FROM tasks WHERE parent_id = ? AND created_by_session_id IS NOT NULL ORDER BY id`)
      .all(threadId) as Array<Omit<SubthreadMark, 'archived'> & { archived: number }>;
    return { actions, subthreads: subthreads.map((mark) => ({ ...mark, archived: mark.archived === 1 })) };
  }
}
