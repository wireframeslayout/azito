import { readClaudeEvent, requestIdOf, type ClaudeEvent } from '../../shared/sessionRunner/records';
import type { OutputRecord } from '../../shared/sessionRunner/protocol';
import type { Session } from './Session';
import type { SqliteTurnRepository } from './SqliteTurnRepository';

export interface Applied {
  /** False: the record had been applied before. */
  fresh: boolean;
  /** Turns changed, so whoever is watching should reload them. */
  changed: boolean;
}

function applyEvent(turns: SqliteTurnRepository, event: ClaudeEvent): boolean {
  for (const id of event.commandIds) {
    // The runner's word that claude has this message, in case its receipt was lost with a connection.
    turns.markReceived(id);
    if (event.started) turns.start(id);
    if (event.end) turns.finish(id, event.end, event.reason ?? null);
    if (event.usage) turns.setUsage(id, event.usage);
  }
  return event.commandIds.length > 0;
}

/**
 * `claude` is gone: what it is known to have been given and had not finished is broken. A message without a receipt is left:
 * its receipt, or the runner's ledger, says whether `claude` ever had it.
 */
function breakGivenTurns(turns: SqliteTurnRepository, sessionId: number, stderr: unknown): boolean {
  const said = typeof stderr === 'string' ? stderr.trim().slice(-500) : '';
  const reason = said ? `claude_exited: ${said}` : 'claude_exited';
  const given = turns.unfinished(sessionId).filter((turn) => turns.command(turn.commandId)?.state === 'received');
  for (const turn of given) turns.finish(turn.commandId, 'broken', reason);
  return given.length > 0;
}

function recordRefusal(turns: SqliteTurnRepository, sessionId: number, data: Record<string, unknown>): boolean {
  const unfinished = turns.unfinished(sessionId);
  const turn = unfinished.find((t) => t.state === 'running') ?? unfinished[0];
  if (!turn) return false;
  const tool = (data.request as { tool_name?: unknown } | undefined)?.tool_name;
  turns.addNotice(turn.id, { kind: 'request_refused', requestId: String(data.request_id), tool: typeof tool === 'string' ? tool : 'unknown' });
  return true;
}

/** Applies one record and the position read, in one transaction. */
export function applyRunnerRecord(turns: SqliteTurnRepository, session: Session, record: OutputRecord): Applied {
  return turns.transaction(() => {
    if (record.seq <= turns.cursor(session.id, session.generation)) return { fresh: false, changed: false };
    let changed = false;
    if (record.source === 'runner') {
      if (record.data.type === 'claude_exit') changed = breakGivenTurns(turns, session.id, record.data.stderrTail);
    } else if (requestIdOf(record.data)) {
      changed = recordRefusal(turns, session.id, record.data);
    } else {
      changed = applyEvent(turns, readClaudeEvent(record.data));
    }
    turns.setCursor(session.id, session.generation, record.seq);
    return { fresh: true, changed };
  });
}
