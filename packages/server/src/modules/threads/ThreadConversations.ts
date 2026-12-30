import type { SqliteDatabase } from '../../shared/db/Database';
import { followMainTitle } from './SqliteThreadRepository';
import { ThreadError } from './Thread';
import { SqliteThreadReferenceRepository } from './references/SqliteThreadReferenceRepository';
import type { AddReferenceBody } from '@azito/contract';

export interface ConversationPlace {
  /** Null: a thread is made for the conversation. */
  threadId: number | null;
  projectId: number;
  /** A workflow step's conversation: it needs a thread and is never the one to open first. */
  forStep: boolean;
  /** With `threadId` null: the thread is one the user makes along with its first conversation, not a chat's own. */
  newThread?: NewConversationThread;
}

export interface NewConversationThread {
  /** Null: across projects. */
  projectId: number | null;
  /** Null: the thread is named after its conversation. */
  title: string | null;
  issueReference?: AddReferenceBody;
}

interface LooseConversation {
  id: number;
  project_id: number;
  title: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

/** The oldest conversation of a thread that is not a step's; one that is not archived before one that is. */
const FIRST_CONVERSATION =
  '(SELECT s.id FROM sessions s WHERE s.task_id = tasks.id AND s.for_step = 0 ORDER BY s.archived_at IS NOT NULL, s.id LIMIT 1)';

/**
 * Which thread a conversation is in (`sessions.task_id`). Takes no `ThreadGate` lock: nothing is awaited between the
 * checks and the write, and a step's conversation is made from inside a run that may hold it.
 */
export class ThreadConversations {
  private readonly references: SqliteThreadReferenceRepository;

  constructor(private readonly db: SqliteDatabase, references = new SqliteThreadReferenceRepository(db)) {
    this.references = references;
  }

  /** Writes a conversation into its thread in one transaction; `insert` gets the thread's id and writes the row. */
  add<T extends { id: number }>(place: ConversationPlace, insert: (threadId: number) => T): T {
    return this.db.transaction((): T => {
      const threadId = this.threadOf(place);
      if (place.newThread?.issueReference) this.references.add(threadId, place.newThread.issueReference, { kind: 'operator' });
      const conversation = insert(threadId);
      // A step's conversation is never picked (`FIRST_CONVERSATION`).
      this.fillMain(threadId);
      return conversation;
    })();
  }

  /** Undoes `add` for a conversation that did not go on: `remove` deletes its row, and the thread made for it goes with it. */
  takeBack(sessionId: number, remove: () => void): void {
    this.db.transaction(() => {
      const thread = this.db
        .prepare("SELECT t.id FROM sessions s JOIN tasks t ON t.id = s.task_id WHERE s.id = ? AND t.thread_origin = 'chat'")
        .get(sessionId) as { id: number } | undefined;
      remove();
      if (!thread) return;
      this.db
        .prepare(`
          DELETE FROM tasks WHERE id = @thread
            AND NOT EXISTS (SELECT 1 FROM sessions WHERE task_id = @thread)
            AND NOT EXISTS (SELECT 1 FROM runs WHERE task_id = @thread)
            AND NOT EXISTS (SELECT 1 FROM tasks child WHERE child.parent_id = @thread)
        `)
        .run({ thread: thread.id });
    })();
  }

  /**
   * Archives one conversation the user archived, in one transaction with what that does to its thread: a chat's thread with
   * nothing left goes with it, and otherwise another conversation opens first. Returns the thread's id when its row changed.
   */
  archiveOne(sessionId: number, archive: () => void): number | null {
    return this.db.transaction((): number | null => {
      archive();
      const thread = this.db
        .prepare('SELECT t.id, t.thread_origin, t.main_session_id, t.archived_at FROM sessions s JOIN tasks t ON t.id = s.task_id WHERE s.id = ?')
        .get(sessionId) as { id: number; thread_origin: string | null; main_session_id: number | null; archived_at: string | null } | undefined;
      if (!thread || thread.archived_at !== null) return null;
      if (thread.thread_origin === 'chat' && this.isEmpty(thread.id)) {
        this.db.prepare('UPDATE sessions SET archived_with_thread = 1 WHERE id = ?').run(sessionId);
        this.db.prepare("UPDATE tasks SET archived_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(thread.id);
        return thread.id;
      }
      if (thread.main_session_id !== sessionId) return null;
      const changed = this.db
        .prepare(`
          UPDATE tasks SET main_session_id = next.id, updated_at = datetime('now')
          FROM (SELECT id FROM sessions WHERE task_id = @thread AND for_step = 0 AND archived_at IS NULL ORDER BY updated_at DESC, id DESC LIMIT 1) AS next
          WHERE tasks.id = @thread
        `)
        .run({ thread: thread.id }).changes;
      if (changed === 0) return null;
      followMainTitle(this.db, thread.id);
      return thread.id;
    })();
  }

  /** No run, no active subthread and no conversation that is not archived. */
  private isEmpty(threadId: number): boolean {
    return this.db
      .prepare(`
        SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM runs WHERE task_id = @thread)
          AND NOT EXISTS (SELECT 1 FROM tasks WHERE parent_id = @thread AND archived_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM sessions WHERE task_id = @thread AND archived_at IS NULL)
      `)
      .get({ thread: threadId }) !== undefined;
  }

  /** Gives every conversation without a thread one of its own, and a thread without a main conversation its first one. Returns how many threads were made. */
  adoptLoose(): number {
    return this.db.transaction((): number => {
      const loose = this.db
        .prepare('SELECT id, project_id, title, created_at, updated_at, archived_at FROM sessions WHERE task_id IS NULL AND for_step = 0 ORDER BY id')
        .all() as LooseConversation[];
      for (const conversation of loose) this.adopt(conversation);
      const unfilled = this.db
        .prepare(`SELECT id FROM tasks WHERE main_session_id IS NULL AND ${FIRST_CONVERSATION} IS NOT NULL`)
        .all() as Array<{ id: number }>;
      for (const { id } of unfilled) this.fillMain(id);
      return loose.length;
    })();
  }

  private threadOf({ threadId, projectId, newThread }: ConversationPlace): number {
    if (threadId !== null) return this.openThread(threadId, projectId);
    return newThread ? this.makeUserThread(newThread) : this.makeChatThread(projectId);
  }

  private openThread(threadId: number, projectId: number): number {
    const thread = this.db.prepare('SELECT project_id, archived_at FROM tasks WHERE id = ?').get(threadId) as
      | { project_id: number | null; archived_at: string | null }
      | undefined;
    if (!thread) throw new ThreadError('thread_not_found', `Thread ${threadId} does not exist`);
    if (thread.archived_at !== null) throw new ThreadError('thread_archived', `Thread ${threadId} is archived; restore the thread first`);
    if (thread.project_id !== null && thread.project_id !== projectId) {
      throw new ThreadError('project_mismatch', `Thread ${threadId} is of another project`);
    }
    return threadId;
  }

  private makeChatThread(projectId: number): number {
    const made = this.db
      .prepare("INSERT INTO tasks (project_id, title, thread_origin, title_from_main) VALUES (?, '', 'chat', 1)")
      .run(projectId);
    return Number(made.lastInsertRowid);
  }

  /** Of origin `thread`: archiving its last chat does not take it along (`archiveOne`). */
  private makeUserThread({ projectId, title }: NewConversationThread): number {
    const made = this.db
      .prepare("INSERT INTO tasks (project_id, title, thread_origin, title_from_main) VALUES (?, ?, 'thread', ?)")
      .run(projectId, title ?? '', title === null ? 1 : 0);
    return Number(made.lastInsertRowid);
  }

  /** The conversation's `updated_at` is left alone: the list of conversations is ordered by it. */
  private adopt(conversation: LooseConversation): void {
    const made = this.db
      .prepare(
        "INSERT INTO tasks (project_id, title, thread_origin, title_from_main, created_at, updated_at, archived_at) VALUES (?, ?, 'chat', 1, ?, ?, ?)",
      )
      .run(conversation.project_id, conversation.title ?? '', conversation.created_at, conversation.updated_at, conversation.archived_at);
    this.db
      .prepare('UPDATE sessions SET task_id = ?, archived_with_thread = ? WHERE id = ?')
      .run(Number(made.lastInsertRowid), conversation.archived_at === null ? 0 : 1, conversation.id);
  }

  private fillMain(threadId: number): void {
    const filled = this.db
      .prepare(`UPDATE tasks SET main_session_id = ${FIRST_CONVERSATION} WHERE id = ? AND main_session_id IS NULL`)
      .run(threadId);
    if (filled.changes > 0) followMainTitle(this.db, threadId);
  }
}
