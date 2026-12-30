import type { SqliteDatabase } from '../../shared/db/Database';
import { readEach, type Unreadable } from '../../shared/readEach';
import type { Action, ActionAnswer, ActionContent, ActionKind, ActionOrigin, ActionState, OpenAction, UndeliveredAnswer, FollowedAnswer } from './Action';

export interface ActionRow {
  id: number;
  request_id: string;
  thread_id: number;
  run_id: number | null;
  session_id: number | null;
  kind: ActionKind;
  title: string;
  detail: string;
  options: string;
  recommended: string | null;
  evidence: string;
  irreversible: number;
  blocks: string | null;
  rev: number;
  state: ActionState;
  answer: string | null;
  withdrawn_reason: string | null;
  created_at: string;
  updated_at: string;
  answered_at: string | null;
  delivered_at: string | null;
  delivery_reason: string | null;
}

const CLOSED_LIMIT = 100;

export function toAction(row: ActionRow): Action {
  return {
    id: row.id,
    requestId: row.request_id,
    threadId: row.thread_id,
    runId: row.run_id,
    sessionId: row.session_id,
    kind: row.kind,
    title: row.title,
    detail: row.detail,
    options: JSON.parse(row.options) as Action['options'],
    recommended: row.recommended,
    evidence: JSON.parse(row.evidence) as Action['evidence'],
    irreversible: row.irreversible === 1,
    blocks: row.blocks,
    rev: row.rev,
    state: row.state,
    answer: row.answer === null ? null : JSON.parse(row.answer) as ActionAnswer,
    withdrawnReason: row.withdrawn_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    answeredAt: row.answered_at,
    deliveredAt: row.delivered_at,
    deliveryReason: row.delivery_reason,
  };
}

/** The columns a content is written to, `kind` aside (it never changes). */
function contentColumns(content: ActionContent) {
  return {
    title: content.title,
    detail: content.detail,
    options: JSON.stringify(content.options),
    recommended: content.recommended,
    evidence: JSON.stringify(content.evidence),
    irreversible: content.irreversible ? 1 : 0,
    blocks: content.blocks,
  };
}

export class SqliteActionRepository {
  constructor(private readonly db: SqliteDatabase) {}

  transaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  insert(threadId: number, requestId: string, content: ActionContent, origin: ActionOrigin): number {
    const made = this.db
      .prepare(
        `INSERT INTO actions (request_id, thread_id, run_id, session_id, kind, title, detail, options, recommended, evidence, irreversible, blocks)
         VALUES (@requestId, @threadId, @runId, @sessionId, @kind, @title, @detail, @options, @recommended, @evidence, @irreversible, @blocks)`,
      )
      .run({ requestId, threadId, runId: origin.runId, sessionId: origin.sessionId, kind: content.kind, ...contentColumns(content) });
    return Number(made.lastInsertRowid);
  }

  find(id: number): Action | null {
    const row = this.db.prepare('SELECT * FROM actions WHERE id = ?').get(id) as ActionRow | undefined;
    return row ? toAction(row) : null;
  }

  findByRequestId(requestId: string): Action | null {
    const row = this.db.prepare('SELECT * FROM actions WHERE request_id = ?').get(requestId) as ActionRow | undefined;
    return row ? toAction(row) : null;
  }

  countOpenOfSession(sessionId: number): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM actions WHERE session_id = ? AND state = 'open'").get(sessionId) as { n: number };
    return row.n;
  }

  answerIdOf(id: number): string | null {
    const row = this.db.prepare('SELECT answer_id FROM actions WHERE id = ?').get(id) as { answer_id: string | null } | undefined;
    return row ? row.answer_id : null;
  }

  /** False when the action is not open at that `rev`: nothing is written. */
  answer(id: number, rev: number, answer: ActionAnswer, answerId: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE actions
         SET state = CASE WHEN session_id IS NULL THEN 'done' ELSE 'answered' END,
             answer = ?, answer_id = ?, answer_seq = (SELECT COALESCE(MAX(answer_seq), 0) + 1 FROM actions),
             answered_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ? AND state = 'open' AND rev = ?`,
      )
      .run(JSON.stringify(answer), answerId, id, rev);
    return result.changes === 1;
  }

  /** The ID of the message that carries the answer: the answer's own, or of the one that went on with it. */
  answerCommandOf(id: number): string | null {
    const row = this.db.prepare('SELECT COALESCE(delivery_command_id, answer_id) AS command_id FROM actions WHERE id = ?').get(id) as { command_id: string | null } | undefined;
    return row ? row.command_id : null;
  }

  /** The conversation goes on with a cut-off answer in a message of another ID. */
  answerContinued(from: string, to: string): void {
    this.db.prepare('UPDATE actions SET delivery_command_id = ? WHERE COALESCE(delivery_command_id, answer_id) = ?').run(to, from);
  }

  /**
   * Handed-over answers whose message can still change what is noted of them: its turn is not over, or was over within
   * the last day.
   */
  followed(): FollowedAnswer[] {
    const rows = this.db
      .prepare(
        `SELECT a.id, a.delivered_at AS deliveredAt, a.delivery_reason AS deliveryReason, a.delivery_command_id IS NOT NULL AS continued,
                t.state AS turnState, t.started_at AS turnStartedAt, t.reason AS turnReason, c.state AS commandState
         FROM actions a JOIN session_turns t ON t.command_id = COALESCE(a.delivery_command_id, a.answer_id)
         JOIN session_commands c ON c.id = t.command_id
         WHERE a.state = 'done' AND (t.ended_at IS NULL OR t.ended_at >= datetime('now', '-1 day'))`,
      )
      .all() as Array<Omit<FollowedAnswer, 'continued'> & { continued: number }>;
    return rows.map((row) => ({ ...row, continued: row.continued === 1 }));
  }

  markCutOff(id: number, reason: string): boolean {
    const result = this.db
      .prepare("UPDATE actions SET delivery_reason = ? WHERE id = ? AND state = 'done' AND delivery_reason IS NULL")
      .run(reason, id);
    return result.changes === 1;
  }

  markArrived(id: number): boolean {
    const result = this.db
      .prepare("UPDATE actions SET delivered_at = COALESCE(delivered_at, datetime('now')), delivery_reason = NULL WHERE id = ? AND delivery_reason IS NOT NULL")
      .run(id);
    return result.changes === 1;
  }

  /** Answers their conversations do not have yet, in the order they were given. */
  undelivered(unreadable: Unreadable): UndeliveredAnswer[] {
    const rows = this.db
      .prepare("SELECT *, COALESCE(delivery_command_id, answer_id) AS command_id FROM actions WHERE state = 'answered' ORDER BY answered_at, answer_seq, id")
      .all() as Array<ActionRow & { command_id: string }>;
    return readEach(rows, (row) => ({ action: toAction(row), commandId: row.command_id }), unreadable);
  }

  // Nothing of the delivery writes `updated_at`: the thread's activity reads a later one of a `done` action as done by someone.
  // False: the action was not waiting to be delivered (or, for the last, has that reason), and nothing is written.

  markDelivered(id: number): boolean {
    const result = this.db
      .prepare("UPDATE actions SET state = 'done', delivered_at = datetime('now'), delivery_reason = NULL WHERE id = ? AND state = 'answered'")
      .run(id);
    return result.changes === 1;
  }

  markUndeliverable(id: number, reason: string): boolean {
    const result = this.db
      .prepare("UPDATE actions SET state = 'done', delivery_reason = ? WHERE id = ? AND state = 'answered'")
      .run(reason, id);
    return result.changes === 1;
  }

  setDeliveryReason(id: number, reason: string): boolean {
    const result = this.db
      .prepare("UPDATE actions SET delivery_reason = ? WHERE id = ? AND state = 'answered' AND delivery_reason IS NOT ?")
      .run(reason, id, reason);
    return result.changes === 1;
  }

  edit(id: number, rev: number, content: ActionContent): void {
    this.db
      .prepare(
        `UPDATE actions
         SET title = @title, detail = @detail, options = @options, recommended = @recommended, evidence = @evidence,
             irreversible = @irreversible, blocks = @blocks, rev = rev + 1, updated_at = datetime('now')
         WHERE id = @id AND state = 'open' AND rev = @rev`,
      )
      .run({ id, rev, ...contentColumns(content) });
  }

  withdraw(id: number, reason: string): void {
    this.db
      .prepare(
        "UPDATE actions SET state = 'withdrawn', withdrawn_reason = ?, updated_at = datetime('now') WHERE id = ? AND state = 'open'",
      )
      .run(reason, id);
  }

  /** Open actions, oldest first, without those of archived threads. */
  openItems(threadId?: number): Action[] {
    return this.openRows(threadId).map(toAction);
  }

  /** `openItems` of every thread with its project; a row that cannot be read is left out. */
  openItemsWithProject(unreadable: Unreadable): OpenAction[] {
    return readEach(this.openRows(), (row) => ({ ...toAction(row), projectId: row.project_id }), unreadable);
  }

  private openRows(threadId?: number): Array<ActionRow & { project_id: number | null }> {
    return this.db
      .prepare(
        `SELECT actions.*, tasks.project_id FROM actions JOIN tasks ON tasks.id = actions.thread_id
         WHERE actions.state = 'open' AND tasks.archived_at IS NULL ${threadId === undefined ? '' : 'AND actions.thread_id = ?'}
         ORDER BY actions.id`,
      )
      .all(...(threadId === undefined ? [] : [threadId])) as Array<ActionRow & { project_id: number | null }>;
  }

  /** The actions answered or withdrawn last; of a thread, with those of its sub-threads. */
  closedItems(threadId?: number): Action[] {
    const ofThread = 'AND thread_id IN (SELECT id FROM tasks WHERE id = ? OR parent_id = ?)';
    const rows = this.db
      .prepare(
        `SELECT * FROM actions
         WHERE state IN ('answered', 'done', 'withdrawn') ${threadId === undefined ? '' : ofThread}
         ORDER BY COALESCE(answered_at, updated_at) DESC, id DESC LIMIT ${CLOSED_LIMIT}`,
      )
      .all(...(threadId === undefined ? [] : [threadId, threadId])) as ActionRow[];
    return rows.map(toAction);
  }
}
