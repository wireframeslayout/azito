import { createHash } from 'crypto';
import type { SqliteDatabase } from '../../shared/db/Database';
import type { SessionCommand, SessionTurn, TurnKind, TurnNotice, TurnState } from './Session';

interface TurnRow {
  id: number;
  session_id: number;
  command_id: string;
  turn_kind: TurnKind;
  state: TurnState;
  reason: string | null;
  resolution: SessionTurn['resolution'];
  usage: string | null;
  notices: string | null;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
}

interface CommandRow {
  id: string;
  session_id: number;
  generation: number;
  kind: SessionCommand['kind'];
  body: string | null;
  body_hash: string | null;
  state: SessionCommand['state'];
  target_command_id: string | null;
  runner_instance: number | null;
}

const UNFINISHED = "state IN ('accepted', 'running')";

function toTurn(row: TurnRow): SessionTurn {
  return {
    id: row.id, sessionId: row.session_id, commandId: row.command_id, kind: row.turn_kind, state: row.state, reason: row.reason, resolution: row.resolution,
    usage: row.usage ? (JSON.parse(row.usage) as Record<string, unknown>) : null,
    notices: row.notices ? (JSON.parse(row.notices) as TurnNotice[]) : [],
    createdAt: row.created_at, startedAt: row.started_at, endedAt: row.ended_at,
  };
}

function toCommand(row: CommandRow): SessionCommand {
  return {
    id: row.id, sessionId: row.session_id, generation: row.generation, kind: row.kind, body: row.body, bodyHash: row.body_hash,
    state: row.state, targetCommandId: row.target_command_id, runnerInstance: row.runner_instance,
  };
}

export function hashBody(body: string): string {
  return createHash('sha256').update(body).digest('hex');
}

/** Turns, the commands that make them and the position read in the runner's output. */
export class SqliteTurnRepository {
  constructor(private readonly db: SqliteDatabase) {}

  transaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  /** Writes a command down, with its turn for a message. This is what "accepted" means: before anything is sent. */
  record(command: {
    id: string; sessionId: number; generation: number; kind: SessionCommand['kind']; body: string | null;
    /** What the sender wrote, when `body` has more than that: the hash is of this. */
    written?: string;
    turnKind?: TurnKind; targetCommandId?: string | null; runnerInstance?: number | null;
  }): void {
    this.transaction(() => {
      const { written, ...row } = command;
      const hashed = written ?? row.body;
      this.db.prepare(`
        INSERT INTO session_commands (id, session_id, generation, kind, body, body_hash, state, target_command_id, runner_instance)
        VALUES (@id, @sessionId, @generation, @kind, @body, @bodyHash, 'recorded', @targetCommandId, @runnerInstance)
      `).run({
        targetCommandId: null, runnerInstance: null, ...row, bodyHash: hashed === null ? null : hashBody(hashed),
      });
      if (command.kind === 'user') {
        this.db.prepare("INSERT INTO session_turns (session_id, command_id, turn_kind, state) VALUES (?, ?, ?, 'accepted')")
          .run(command.sessionId, command.id, command.turnKind ?? 'typed');
      }
    });
  }

  /** What still has to be delivered or decided, in the order it was accepted: unfinished messages and interrupts. */
  undelivered(sessionId: number): SessionCommand[] {
    const rows = this.db.prepare(`
      SELECT c.* FROM session_commands c LEFT JOIN session_turns t ON t.command_id = c.id
      WHERE c.session_id = ? AND c.state IN ('recorded', 'sent') AND (c.kind = 'interrupt' OR t.state IN ('accepted', 'running'))
      ORDER BY c.rowid
    `).all(sessionId) as CommandRow[];
    return rows.map(toCommand);
  }

  expire(id: string): void {
    this.db.prepare("UPDATE session_commands SET state = 'expired' WHERE id = ? AND state != 'received'").run(id);
  }

  command(id: string): SessionCommand | null {
    const row = this.db.prepare('SELECT * FROM session_commands WHERE id = ?').get(id) as CommandRow | undefined;
    return row ? toCommand(row) : null;
  }

  markSent(id: string): void {
    this.db.prepare("UPDATE session_commands SET state = 'sent', sent_at = datetime('now') WHERE id = ? AND state = 'recorded'").run(id);
  }

  markReceived(id: string): void {
    this.db.prepare("UPDATE session_commands SET state = 'received', received_at = datetime('now') WHERE id = ? AND state != 'received'").run(id);
  }

  turn(sessionId: number, turnId: number): SessionTurn | null {
    const row = this.db.prepare('SELECT * FROM session_turns WHERE id = ? AND session_id = ?').get(turnId, sessionId) as TurnRow | undefined;
    return row ? toTurn(row) : null;
  }

  turnOfCommand(commandId: string): SessionTurn | null {
    const row = this.db.prepare('SELECT * FROM session_turns WHERE command_id = ?').get(commandId) as TurnRow | undefined;
    return row ? toTurn(row) : null;
  }

  /** Whether a command ID is the notice of a message from another conversation. */
  isNoticeTurn(commandId: string): boolean {
    return this.db.prepare("SELECT 1 FROM session_turns WHERE command_id = ? AND turn_kind = 'notice'").get(commandId) !== undefined;
  }

  /** Whether the conversation already has a message a person typed. */
  hasTypedTurn(sessionId: number): boolean {
    return this.db.prepare("SELECT 1 FROM session_turns WHERE session_id = ? AND turn_kind = 'typed' LIMIT 1").get(sessionId) !== undefined;
  }

  /** How many messages a person typed in the conversation. */
  countTypedTurns(sessionId: number): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM session_turns WHERE session_id = ? AND turn_kind = 'typed'").get(sessionId) as { count: number };
    return row.count;
  }

  /** The latest `limit` turns, oldest first. */
  recent(sessionId: number, limit: number): SessionTurn[] {
    const rows = this.db.prepare('SELECT * FROM session_turns WHERE session_id = ? ORDER BY id DESC LIMIT ?').all(sessionId, limit) as TurnRow[];
    return rows.reverse().map(toTurn);
  }

  unfinished(sessionId: number): SessionTurn[] {
    const rows = this.db.prepare(`SELECT * FROM session_turns WHERE session_id = ? AND ${UNFINISHED} ORDER BY id`).all(sessionId) as TurnRow[];
    return rows.map(toTurn);
  }

  /** A broken turn the user has not decided about yet. */
  unresolved(sessionId: number): SessionTurn | null {
    const row = this.db.prepare("SELECT * FROM session_turns WHERE session_id = ? AND state = 'broken' AND resolution IS NULL ORDER BY id LIMIT 1")
      .get(sessionId) as TurnRow | undefined;
    return row ? toTurn(row) : null;
  }

  /** Activity flags for a set of conversations, loaded with one query. */
  activitySignals(sessionIds: number[]): Map<number, { unresolved: boolean; unfinished: boolean }> {
    const result = new Map(sessionIds.map((id) => [id, { unresolved: false, unfinished: false }]));
    if (sessionIds.length === 0) return result;
    const rows = this.db.prepare(`SELECT session_id, state, resolution FROM session_turns WHERE session_id IN (SELECT value FROM json_each(?)) AND (state = 'broken' OR ${UNFINISHED})`).all(JSON.stringify(sessionIds)) as Array<{session_id:number;state:string;resolution:string|null}>;
    for (const row of rows) {
      const flags = result.get(row.session_id);
      if (!flags) continue;
      if (row.state === 'broken' && row.resolution === null) flags.unresolved = true;
      if (row.state === 'accepted' || row.state === 'running') flags.unfinished = true;
    }
    return result;
  }

  start(commandId: string): void {
    this.db.prepare("UPDATE session_turns SET state = 'running', started_at = datetime('now') WHERE command_id = ? AND state = 'accepted'").run(commandId);
  }

  /** Ends a turn that is not over yet. The text is dropped, except for a broken turn, which may be continued. */
  finish(commandId: string, state: TurnState, reason: string | null): void {
    const changed = this.db.prepare(`
      UPDATE session_turns SET state = ?, reason = ?, ended_at = datetime('now') WHERE command_id = ? AND ${UNFINISHED}
    `).run(state, reason, commandId).changes;
    if (changed > 0 && state !== 'broken') this.dropBody(commandId);
  }

  /**
   * Every turn of a fork that was not made as asked has failed, also one that had ended. A text still kept stays, to be shown.
   */
  failFork(sessionId: number, reason: string): void {
    this.db.prepare("UPDATE session_turns SET state = 'failed', reason = ?, ended_at = COALESCE(ended_at, datetime('now')) WHERE session_id = ?")
      .run(reason, sessionId);
  }

  /** Cuts off what `claude` does not have yet of one conversation: none of it is sent by itself. */
  breakUndelivered(sessionId: number, reason: string): void {
    this.transaction(() => {
      for (const command of this.undelivered(sessionId)) {
        if (command.kind === 'interrupt') this.expire(command.id);
        else this.finish(command.id, 'broken', reason);
      }
    });
  }

  /**
   * Every turn that has not ended is cut off, and interrupts not yet taken are dropped: nothing of them is sent again by
   * itself.
   */
  breakUnfinished(reason: string): void {
    this.transaction(() => {
      const open = this.db.prepare(`SELECT command_id AS id FROM session_turns WHERE ${UNFINISHED}`).all() as { id: string }[];
      for (const { id } of open) this.finish(id, 'broken', reason);
      this.db.prepare("UPDATE session_commands SET state = 'expired' WHERE kind = 'interrupt' AND state != 'received'").run();
    });
  }

  setUsage(commandId: string, usage: Record<string, unknown>): void {
    this.db.prepare('UPDATE session_turns SET usage = ? WHERE command_id = ?').run(JSON.stringify(usage), commandId);
  }

  latest(sessionId: number): SessionTurn | null {
    return this.recent(sessionId, 1)[0] ?? null;
  }

  addNotice(turnId: number, notice: TurnNotice): void {
    const row = this.db.prepare('SELECT * FROM session_turns WHERE id = ?').get(turnId) as TurnRow;
    const notices = toTurn(row).notices;
    if (notices.some((n) => JSON.stringify(n) === JSON.stringify(notice))) return;
    this.db.prepare('UPDATE session_turns SET notices = ? WHERE id = ?').run(JSON.stringify([...notices, notice]), turnId);
  }

  resolve(turnId: number, resolution: 'continued' | 'ended'): void {
    const turn = this.db.prepare('UPDATE session_turns SET resolution = ? WHERE id = ? RETURNING command_id').get(resolution, turnId) as { command_id: string };
    this.dropBody(turn.command_id);
  }

  cursor(sessionId: number, generation: number): number {
    const row = this.db.prepare('SELECT seq FROM session_cursors WHERE session_id = ? AND generation = ?').get(sessionId, generation) as { seq: number } | undefined;
    return row?.seq ?? 0;
  }

  setCursor(sessionId: number, generation: number, seq: number): void {
    this.db.prepare(`
      INSERT INTO session_cursors (session_id, generation, seq) VALUES (?, ?, ?)
      ON CONFLICT (session_id, generation) DO UPDATE SET seq = excluded.seq
    `).run(sessionId, generation, seq);
  }

  private dropBody(commandId: string): void {
    this.db.prepare('UPDATE session_commands SET body = NULL WHERE id = ?').run(commandId);
  }
}
