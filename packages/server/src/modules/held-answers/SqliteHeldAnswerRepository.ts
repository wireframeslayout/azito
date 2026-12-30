import { OPERATOR_PRINCIPAL, type Principal, type PrincipalClass } from '../../shared/auth/Principal';
import type { SqliteDatabase } from '../../shared/db/Database';
import type { SourceKind } from './AnswerSource';
import type { HeldAnswer, HeldAnswerState, NewHeldAnswer } from './HeldAnswer';

interface HeldAnswerRow {
  id: string;
  source: SourceKind;
  item_id: string;
  rev: string;
  title: string | null;
  answer: string | null;
  answer_hash: string;
  actor_class: PrincipalClass | null;
  actor_id: number | null;
  state: HeldAnswerState;
  reason_code: string | null;
  reason: string | null;
  send_at: number;
  created_at: string;
  closed_at: string | null;
}

function actorOf({ actor_class, actor_id }: HeldAnswerRow): Principal {
  // Rows from before this was kept were all answered with the UI token.
  if (actor_class === null) return OPERATOR_PRINCIPAL;
  return {
    class: actor_class,
    ...(actor_id !== null && { id: actor_id }),
    // Holding an answer takes an operator or a client with that scope, so that is the scope a client had.
    ...(actor_class === 'client' && { scope: 'operator' as const }),
  };
}

function toHeldAnswer(row: HeldAnswerRow): HeldAnswer {
  return {
    id: row.id, source: row.source, itemId: row.item_id, rev: row.rev, title: row.title,
    answer: row.answer === null ? null : (JSON.parse(row.answer) as unknown), answerHash: row.answer_hash, actor: actorOf(row), state: row.state,
    reasonCode: row.reason_code, reason: row.reason, sendAt: row.send_at, createdAt: row.created_at, closedAt: row.closed_at,
  };
}

/** Every change of state names the state it starts from, and reports whether it was the one that made it. */
export class SqliteHeldAnswerRepository {
  constructor(private readonly db: SqliteDatabase) {}

  transaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  find(id: string): HeldAnswer | null {
    const row = this.db.prepare('SELECT * FROM held_answers WHERE id = ?').get(id) as HeldAnswerRow | undefined;
    return row ? toHeldAnswer(row) : null;
  }

  /** Held or being sent: at most one per item. */
  isPending(source: SourceKind, itemId: string): boolean {
    return this.db.prepare("SELECT 1 FROM held_answers WHERE source = ? AND item_id = ? AND state IN ('held', 'sending')")
      .get(source, itemId) !== undefined;
  }

  /** Held, being sent and returned ones, oldest first. */
  visible(): HeldAnswer[] {
    return this.where("state IN ('held', 'sending', 'returned')");
  }

  /** The ones still to be sent, oldest first. */
  unsent(): HeldAnswer[] {
    return this.where("state IN ('held', 'sending')");
  }

  insert({ answer, actor, ...row }: NewHeldAnswer): HeldAnswer {
    this.db.prepare(`
      INSERT INTO held_answers (id, source, item_id, rev, title, answer, answer_hash, actor_class, actor_id, state, send_at)
      VALUES (@id, @source, @itemId, @rev, @title, @answer, @answerHash, @actorClass, @actorId, 'held', @sendAt)
    `).run({ ...row, answer: JSON.stringify(answer), actorClass: actor.class, actorId: actor.id ?? null });
    return this.find(row.id)!;
  }

  take(id: string): boolean {
    return this.db.prepare("UPDATE held_answers SET state = 'sending' WHERE id = ? AND state = 'held'").run(id).changes > 0;
  }

  sent(id: string): boolean {
    return this.finish(id, 'sending', 'sent');
  }

  cancel(id: string): boolean {
    return this.finish(id, 'held', 'cancelled');
  }

  /** The answer and the title stay, to be answered again. */
  returned(id: string, reasonCode: string, reason: string): boolean {
    return this.db.prepare("UPDATE held_answers SET state = 'returned', reason_code = ?, reason = ? WHERE id = ? AND state = 'sending'")
      .run(reasonCode, reason, id).changes > 0;
  }

  /** A returned one is done with. Its reason goes too: it may quote what was asked. */
  close(id: string): boolean {
    return this.db.prepare(`
      UPDATE held_answers SET state = 'closed', answer = NULL, title = NULL, reason = NULL, closed_at = datetime('now')
      WHERE id = ? AND state = 'returned'
    `).run(id).changes > 0;
  }

  returnedFor(source: SourceKind, itemId: string): HeldAnswer[] {
    const rows = this.db.prepare("SELECT * FROM held_answers WHERE source = ? AND item_id = ? AND state = 'returned'")
      .all(source, itemId) as HeldAnswerRow[];
    return rows.map(toHeldAnswer);
  }

  private finish(id: string, from: 'held' | 'sending', to: 'sent' | 'cancelled'): boolean {
    return this.db.prepare(`
      UPDATE held_answers SET state = ?, answer = NULL, title = NULL, closed_at = datetime('now') WHERE id = ? AND state = ?
    `).run(to, id, from).changes > 0;
  }

  private where(condition: string): HeldAnswer[] {
    const rows = this.db.prepare(`SELECT * FROM held_answers WHERE ${condition} ORDER BY created_at, rowid`).all() as HeldAnswerRow[];
    return rows.map(toHeldAnswer);
  }
}
