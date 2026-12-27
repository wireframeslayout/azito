import type { SqliteDatabase } from '../../shared/db/Database';

/** A conversation that has a W-number: a chat, or a terminal window that has none of its own yet. */
export interface SessionTarget { kind: 'session'; id: number; number: number; title: string | null; archivedAt: string | null; projectId: number }
export interface WindowTarget { kind: 'window'; id: number; number: number }
export type ConversationTarget = SessionTarget | WindowTarget;

export interface EnabledPeerRow {
  sessionId: number;
  number: number;
  title: string | null;
  project: string;
  cwd: string;
}

interface TargetRow {
  id: number;
  number: number;
  title: string | null;
  archived_at: string | null;
  project_id: number;
}

/** Turns W-numbers into the conversations they name. The numbers come from one sequence shared by chats and windows. */
export class Conversations {
  constructor(private readonly db: SqliteDatabase) {}

  /** The conversation a number names: a chat first, then a CLI window (its chat), then a terminal window. */
  resolveNumber(number: number): ConversationTarget | null {
    const byNumber = this.session("WHERE number = ?", [number]);
    if (byNumber) return byNumber;
    const byWindow = this.session('WHERE window_id = ?', [number]);
    if (byWindow) return byWindow;
    const window = this.db.prepare('SELECT id FROM windows WHERE id = ?').get(number) as { id: number } | undefined;
    return window ? { kind: 'window', id: window.id, number: window.id } : null;
  }

  resolveSession(sessionId: number): SessionTarget | null {
    return this.session('WHERE id = ?', [sessionId]);
  }

  /** Whether the conversation takes part in messaging now. */
  isEnabled(target: ConversationTarget): boolean {
    if (target.kind === 'window') {
      const row = this.db.prepare('SELECT messaging_enabled AS enabled FROM windows WHERE id = ?').get(target.id) as { enabled: number } | undefined;
      return row?.enabled === 1;
    }
    const row = this.db.prepare('SELECT messaging_enabled AS enabled FROM sessions WHERE id = ?').get(target.id) as { enabled: number } | undefined;
    return row?.enabled === 1;
  }

  setEnabled(target: ConversationTarget, enabled: boolean): void {
    if (target.kind === 'window') {
      this.db.prepare('UPDATE windows SET messaging_enabled = ? WHERE id = ?').run(enabled ? 1 : 0, target.id);
      return;
    }
    this.db.prepare('UPDATE sessions SET messaging_enabled = ? WHERE id = ?').run(enabled ? 1 : 0, target.id);
  }

  /** The chats that accept messages now, other than `sessionId`. */
  enabledPeers(sessionId: number): EnabledPeerRow[] {
    return this.db.prepare(`
      SELECT s.id AS sessionId, s.number AS number, s.title AS title, p.name AS project, s.cwd AS cwd
      FROM sessions s JOIN projects p ON p.id = s.project_id
      WHERE s.messaging_enabled = 1 AND s.archived_at IS NULL AND s.id != ?
      ORDER BY s.number
    `).all(sessionId) as EnabledPeerRow[];
  }

  private session(where: string, params: unknown[]): SessionTarget | null {
    const row = this.db.prepare(`SELECT id, number, title, archived_at, project_id FROM sessions ${where}`).get(...params) as TargetRow | undefined;
    if (!row || row.number == null) return null;
    return { kind: 'session', id: row.id, number: row.number, title: row.title, archivedAt: row.archived_at, projectId: row.project_id };
  }
}
