import type { SqliteDatabase } from '../../../shared/db/Database';
import { readEach, type Unreadable } from '../../../shared/readEach';
import type { OpenRequest, PendingRequest, RequestKind, RequestState } from './PendingRequest';

export interface NewRequest {
  sessionId: number;
  turnId: number | null;
  generation: number;
  runnerInstance: number;
  requestId: string;
  kind: RequestKind;
  tool: string;
  input: Record<string, unknown> | null;
  suggestions: Record<string, unknown>[];
}

interface RequestRow {
  id: number;
  session_id: number;
  turn_id: number | null;
  generation: number;
  runner_instance: number;
  request_id: string;
  kind: RequestKind;
  tool_name: string;
  input: string | null;
  suggestions: string | null;
  response: string | null;
  state: RequestState;
  reason: string | null;
  created_at: string;
  answered_at: string | null;
  answer_id: string | null;
}

/** `sessions.permission_grants`. */
interface StoredGrants {
  /** The conversation `grants` were allowed in. */
  conversation: string;
  grants: string[];
  /** The conversations in which each start of the runner (`generation/instance`) was sent a rule. */
  told: Record<string, string[]>;
}

const WAITING = "state IN ('open', 'answered')";

function parse<T>(text: string | null, empty: T): T {
  return text === null ? empty : (JSON.parse(text) as T);
}

function toRequest(row: RequestRow): PendingRequest {
  return {
    id: row.id, sessionId: row.session_id, turnId: row.turn_id, generation: row.generation, runnerInstance: row.runner_instance,
    requestId: row.request_id, kind: row.kind, tool: row.tool_name, input: parse(row.input, null), suggestions: parse(row.suggestions, []),
    response: parse(row.response, null), state: row.state, reason: row.reason, createdAt: row.created_at, answeredAt: row.answered_at,
  };
}

export class SqliteRequestRepository {
  constructor(private readonly db: SqliteDatabase) {}

  waitingForUserOf(sessionIds: number[]): Set<number> {
    if (sessionIds.length === 0) return new Set();
    const rows = this.db.prepare(`SELECT DISTINCT session_id FROM pending_requests WHERE session_id IN (SELECT value FROM json_each(?)) AND state = 'open'`).all(JSON.stringify(sessionIds)) as Array<{session_id:number}>;
    return new Set(rows.map(({session_id}) => session_id));
  }

  /** Adds a request once; one seen first without its input (a shortened record) gets it when it comes. */
  add(request: NewRequest): PendingRequest {
    const input = request.input === null ? null : JSON.stringify(request.input);
    const suggestions = JSON.stringify(request.suggestions);
    this.db.prepare(`
      INSERT INTO pending_requests (session_id, turn_id, generation, runner_instance, request_id, kind, tool_name, input, suggestions, state)
      VALUES (@sessionId, @turnId, @generation, @runnerInstance, @requestId, @kind, @tool, @input, @suggestions, 'open')
      ON CONFLICT (session_id, request_id) DO UPDATE SET
        input = COALESCE(pending_requests.input, CASE WHEN pending_requests.state = 'open' THEN excluded.input END),
        suggestions = CASE WHEN pending_requests.input IS NULL AND pending_requests.state = 'open' THEN excluded.suggestions ELSE pending_requests.suggestions END
    `).run({ ...request, input, suggestions });
    return this.byRequestId(request.sessionId, request.requestId)!;
  }

  find(sessionId: number, id: number): PendingRequest | null {
    const row = this.db.prepare('SELECT * FROM pending_requests WHERE id = ? AND session_id = ?').get(id, sessionId) as RequestRow | undefined;
    return row ? toRequest(row) : null;
  }

  byRequestId(sessionId: number, requestId: string): PendingRequest | null {
    const row = this.db.prepare('SELECT * FROM pending_requests WHERE session_id = ? AND request_id = ?').get(sessionId, requestId) as RequestRow | undefined;
    return row ? toRequest(row) : null;
  }

  /** By its number alone, whichever conversation's it is. */
  findById(id: number): PendingRequest | null {
    const row = this.db.prepare('SELECT * FROM pending_requests WHERE id = ?').get(id) as RequestRow | undefined;
    return row ? toRequest(row) : null;
  }

  /** The ones of every conversation that wait for the user, oldest first; not those of archived conversations. */
  openAll(unreadable: Unreadable): OpenRequest[] {
    const rows = this.db.prepare(`
      SELECT pending_requests.*, sessions.task_id, sessions.project_id, sessions.harness FROM pending_requests JOIN sessions ON sessions.id = pending_requests.session_id
      WHERE pending_requests.state = 'open' AND sessions.archived_at IS NULL ORDER BY pending_requests.id
    `).all() as Array<RequestRow & { task_id: number | null; project_id: number; harness: string }>;
    return readEach(rows, (row) => ({ ...toRequest(row), taskId: row.task_id, projectId: row.project_id, harness: row.harness }), unreadable);
  }

  /** Whether the request was answered with this ID. Kept after it is closed. */
  answeredWith(id: number, sessionId: number, answerId: string): boolean {
    return this.db.prepare('SELECT 1 FROM pending_requests WHERE id = ? AND session_id = ? AND answer_id = ?').get(id, sessionId, answerId) !== undefined;
  }

  /** The ones still waiting (for the user, or to reach claude), oldest first. */
  waiting(sessionId: number): PendingRequest[] {
    const rows = this.db.prepare(`SELECT * FROM pending_requests WHERE session_id = ? AND ${WAITING} ORDER BY id`).all(sessionId) as RequestRow[];
    return rows.map(toRequest);
  }

  /** Every waiting one, and the latest `limit` of the closed ones; oldest first. */
  list(sessionId: number, limit: number): PendingRequest[] {
    const rows = this.db.prepare(`
      SELECT * FROM pending_requests WHERE session_id = @sessionId AND (${WAITING} OR id IN (
        SELECT id FROM pending_requests WHERE session_id = @sessionId AND NOT (${WAITING}) ORDER BY id DESC LIMIT @limit
      )) ORDER BY id
    `).all({ sessionId, limit }) as RequestRow[];
    return rows.map(toRequest);
  }

  /** Writes an answer down. False: it was not open any more (answered first by another, or expired). */
  answer(id: number, response: Record<string, unknown>, answerId: string | null): boolean {
    return this.db.prepare(`
      UPDATE pending_requests SET state = 'answered', response = ?, answer_id = ?, answered_at = datetime('now') WHERE id = ? AND state = 'open'
    `).run(JSON.stringify(response), answerId, id).changes > 0;
  }

  /** Ends a waiting request and drops its text. */
  close(id: number, state: 'delivered' | 'expired', reason: string | null): boolean {
    return this.db.prepare(`
      UPDATE pending_requests SET state = ?, reason = ?, input = NULL, suggestions = NULL, response = NULL, closed_at = datetime('now')
      WHERE id = ? AND ${WAITING}
    `).run(state, reason, id).changes > 0;
  }

  /** The open requests no one has been told of yet; each is returned once. */
  takeUnannounced(sessionId: number): PendingRequest[] {
    const rows = this.db.prepare("UPDATE pending_requests SET announced = 1 WHERE session_id = ? AND state = 'open' AND announced = 0 RETURNING *")
      .all(sessionId) as RequestRow[];
    return rows.map(toRequest);
  }

  /** What was allowed in the conversation the row is in now. What was allowed before a `/clear` is not. */
  grants(sessionId: number): Set<string> {
    const { current, stored } = this.storedGrants(sessionId);
    return new Set(stored.conversation === current ? stored.grants : []);
  }

  grant(sessionId: number, grants: string[]): void {
    const { current, stored } = this.storedGrants(sessionId);
    const all = [...new Set([...this.grants(sessionId), ...grants])];
    this.storeGrants(sessionId, { ...stored, conversation: current, grants: all });
  }

  /** A start of the runner was sent a rule for the conversation the row is in now: its `claude` keeps it while it lives. */
  told(sessionId: number, launch: string): void {
    const { current, stored } = this.storedGrants(sessionId);
    const conversations = [...new Set([...(stored.told[launch] ?? []), current])];
    this.storeGrants(sessionId, { ...stored, told: { ...stored.told, [launch]: conversations } });
  }

  /** Whether that start was told a rule in a conversation other than the current one. Nothing allowed later takes it back. */
  holdsEarlierRules(sessionId: number, launch: string): boolean {
    const { current, stored } = this.storedGrants(sessionId);
    return (stored.told[launch] ?? []).some((conversation) => conversation !== current);
  }

  /** For when every earlier start is known to have ended. */
  forgetLaunches(sessionId: number): void {
    const { stored } = this.storedGrants(sessionId);
    if (Object.keys(stored.told).length > 0) this.storeGrants(sessionId, { ...stored, told: {} });
  }

  private storedGrants(sessionId: number): { current: string; stored: StoredGrants } {
    const row = this.db.prepare('SELECT harness_session_id, permission_grants FROM sessions WHERE id = ?').get(sessionId) as
      { harness_session_id: string; permission_grants: string | null } | undefined;
    return { current: row?.harness_session_id ?? '', stored: parse(row?.permission_grants ?? null, { conversation: '', grants: [], told: {} }) };
  }

  private storeGrants(sessionId: number, stored: StoredGrants): void {
    this.db.prepare('UPDATE sessions SET permission_grants = ? WHERE id = ?').run(JSON.stringify(stored), sessionId);
  }
}
