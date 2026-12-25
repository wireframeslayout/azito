import { readClaudeEvent, requestIdOf, type ClaudeEvent } from '../../shared/sessionRunner/records';
import type { OutputRecord } from '../../shared/sessionRunner/protocol';
import type { Session } from './Session';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SqliteTurnRepository } from './SqliteTurnRepository';

export interface Applied {
  /** False: the record had been applied before. */
  fresh: boolean;
  /** Turns or the conversation changed, so whoever is watching should reload them. */
  changed: boolean;
}

export interface RecordStores {
  sessions: SqliteSessionRepository;
  turns: SqliteTurnRepository;
}

function applyEvent(turns: SqliteTurnRepository, event: ClaudeEvent): boolean {
  for (const id of event.commandIds) {
    // The runner's word that claude has this message, in case its receipt was lost with a connection.
    turns.markReceived(id);
    if (event.started) turns.start(id);
    if (event.end) turns.finish(id, event.end, event.reason ?? null);
  }
  // Messages taken together have one result: its usage is counted once.
  if (event.usage && event.commandIds.length > 0) turns.setUsage(event.commandIds[0], event.usage);
  return event.commandIds.length > 0;
}

/**
 * `claude` is gone: what it is known to have been given and had not finished is broken. A message without a receipt is left:
 * its receipt, or the runner's ledger, says whether `claude` ever had it. Background tasks it took with it are noted.
 */
function claudeGone(turns: SqliteTurnRepository, sessionId: number, data: Record<string, unknown>): boolean {
  const said = typeof data.stderrTail === 'string' ? data.stderrTail.trim().slice(-500) : '';
  const reason = said ? `claude_exited: ${said}` : 'claude_exited';
  const given = turns.unfinished(sessionId).filter((turn) => turns.command(turn.commandId)?.state === 'received');
  for (const turn of given) turns.finish(turn.commandId, 'broken', reason);
  const tasks = Array.isArray(data.background) ? data.background.map(String) : [];
  const latest = tasks.length > 0 ? turns.latest(sessionId) : null;
  if (latest) turns.addNotice(latest.id, { kind: 'background_ended', tasks });
  return given.length > 0 || latest !== null;
}

function noteMaybeLeft(turns: SqliteTurnRepository, sessionId: number, data: Record<string, unknown>): boolean {
  const latest = turns.latest(sessionId);
  if (latest) turns.addNotice(latest.id, { kind: 'processes_maybe_left', pids: (data.pids as unknown[]).map(Number) });
  return latest !== null;
}

/** The turn a notice belongs to: the one being worked on, else the latest. */
function currentTurnId(turns: SqliteTurnRepository, sessionId: number): number | null {
  const turn = turns.unfinished(sessionId).find((t) => t.state === 'running') ?? turns.latest(sessionId);
  return turn?.id ?? null;
}

function recordRefusal(turns: SqliteTurnRepository, sessionId: number, data: Record<string, unknown>): boolean {
  const turnId = currentTurnId(turns, sessionId);
  if (turnId === null) return false;
  const tool = (data.request as { tool_name?: unknown } | undefined)?.tool_name;
  turns.addNotice(turnId, { kind: 'request_refused', requestId: String(data.request_id), tool: typeof tool === 'string' ? tool : 'unknown' });
  return true;
}

/**
 * Each turn of `claude` begins by naming its conversation. Another name than the row's means the harness started a new one
 * (`/clear`): the row follows, and the turn says that from here it is a new conversation.
 */
function followConversation({ sessions, turns }: RecordStores, sessionId: number, data: Record<string, unknown>): boolean {
  if (data.type !== 'system' || data.subtype !== 'init' || typeof data.session_id !== 'string') return false;
  const previous = sessions.find(sessionId)!.harnessSessionId;
  if (data.session_id === previous) return false;
  if (!sessions.changeConversation(sessionId, previous, data.session_id)) {
    // Another row has that ID: going on would resume the wrong conversation. Stopped, and said so.
    sessions.setProblem(sessionId, 'conversation_conflict');
    for (const turn of turns.unfinished(sessionId)) turns.finish(turn.commandId, 'failed', 'conversation_conflict');
    return true;
  }
  const turnId = currentTurnId(turns, sessionId);
  if (turnId !== null) turns.addNotice(turnId, { kind: 'conversation_reset', previousSessionId: previous });
  return true;
}

function applyData(stores: RecordStores, sessionId: number, record: OutputRecord): boolean {
  const { turns } = stores;
  if (record.source === 'runner' && record.data.type === 'processes_maybe_left') return noteMaybeLeft(turns, sessionId, record.data);
  if (record.source === 'runner') return record.data.type === 'claude_exit' && claudeGone(turns, sessionId, record.data);
  if (requestIdOf(record.data)) return recordRefusal(turns, sessionId, record.data);
  return followConversation(stores, sessionId, record.data) || applyEvent(turns, readClaudeEvent(record.data));
}

/** Applies one record and the position read, in one transaction. */
export function applyRunnerRecord(stores: RecordStores, session: Session, record: OutputRecord): Applied {
  const { turns } = stores;
  return turns.transaction(() => {
    if (record.seq <= turns.cursor(session.id, session.generation)) return { fresh: false, changed: false };
    const changed = applyData(stores, session.id, record);
    // A record that could not be taken in is not marked as read.
    if (stores.sessions.find(session.id)!.problem === null) turns.setCursor(session.id, session.generation, record.seq);
    return { fresh: true, changed };
  });
}
