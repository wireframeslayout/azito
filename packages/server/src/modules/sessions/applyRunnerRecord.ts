import type { HarnessEvent, HarnessReader } from '../../shared/sessionRunner/harness/HarnessEvents';
import type { OutputRecord } from '../../shared/sessionRunner/protocol';
import { titleFromMessage } from './conversationTitle';
import type { SessionRequests } from './requests/SessionRequests';
import type { LastResult, Session } from './Session';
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
  requests: SessionRequests;
  /** How the lines of a conversation's harness are read; `harness`: as its row names it. */
  readerOf(harness: string): HarnessReader;
}

type EventOf<K extends HarnessEvent['kind']> = Extract<HarnessEvent, { kind: K }>;

function applyCommands(turns: SqliteTurnRepository, event: EventOf<'commands'>): boolean {
  for (const id of event.ids) {
    // The runner's word that claude has this message, in case its receipt was lost with a connection.
    turns.markReceived(id);
    if (event.started) turns.start(id);
    if (event.end) turns.finish(id, event.end, event.reason ?? null);
  }
  // Messages taken together have one result: its usage is counted once.
  if (event.usage && event.ids.length > 0) turns.setUsage(event.ids[0], event.usage);
  return event.ids.length > 0;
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
  // A runner of an earlier version could shorten the record to one without the IDs: there is nothing to name then.
  if (!Array.isArray(data.pids)) return false;
  const latest = turns.latest(sessionId);
  if (latest) turns.addNotice(latest.id, { kind: 'processes_maybe_left', pids: data.pids.map(Number) });
  return latest !== null;
}

const SCHEDULE_RECORDS = ['schedules_lost', 'schedules_unreadable', 'schedules_unsaved', 'schedules_copied'] as const;

function noteSchedules(turns: SqliteTurnRepository, sessionId: number, kind: (typeof SCHEDULE_RECORDS)[number], data: Record<string, unknown>): boolean {
  const latest = turns.latest(sessionId);
  if (!latest) return false;
  turns.addNotice(latest.id, kind === 'schedules_lost' ? { kind, descriptions: (data.descriptions as unknown[]).map(String) } : { kind });
  return true;
}

/** A scheduled turn is no turn of the hub's: the latest one says it, once. */
function noteRefused(turns: SqliteTurnRepository, sessionId: number): void {
  const latest = turns.latest(sessionId);
  if (latest && !latest.notices.some((notice) => notice.kind === 'request_refused')) turns.addNotice(latest.id, { kind: 'request_refused', reason: 'no_hub' });
}

/** The turn a notice belongs to: the one being worked on, else the latest. */
function currentTurnId(turns: SqliteTurnRepository, sessionId: number): number | null {
  const turn = turns.unfinished(sessionId).find((t) => t.state === 'running') ?? turns.latest(sessionId);
  return turn?.id ?? null;
}

/**
 * Each turn of the harness begins by naming its conversation. Another name than the row's means the harness started a new one
 * (`/clear`): the row follows, and the turn says that from here it is a new conversation.
 */
function followConversation({ sessions, turns }: RecordStores, sessionId: number, conversationId: string): boolean {
  const previous = sessions.find(sessionId)!.harnessSessionId;
  if (conversationId === previous) return false;
  if (!sessions.changeConversation(sessionId, previous, conversationId)) {
    // Another row has that ID: going on would resume the wrong conversation. Stopped, and said so.
    sessions.setProblem(sessionId, 'conversation_conflict');
    for (const turn of turns.unfinished(sessionId)) turns.finish(turn.commandId, 'failed', 'conversation_conflict');
    return true;
  }
  const turnId = currentTurnId(turns, sessionId);
  if (turnId !== null) turns.addNotice(turnId, { kind: 'conversation_reset', previousSessionId: previous });
  return true;
}

/** A title the harness made replaces only a name AZITO made from the first message. */
function applyTitle(sessions: SqliteSessionRepository, sessionId: number, raw: string | null): boolean {
  const title = raw === null ? null : titleFromMessage(raw);
  return title !== null && sessions.nameByTitle(sessionId, title);
}

const REPLY_KEPT = 500;

function resultOf({ end, reason, reply }: EventOf<'turn_ended'>): LastResult {
  return { end, reason, reply: [...reply].slice(0, REPLY_KEPT).join('') };
}

/** What the runner itself saw: claude ending, and what became of a request. */
function applyRunnerData({ sessions, turns, requests }: RecordStores, sessionId: number, data: Record<string, unknown>): boolean {
  if (data.type === 'request_answered') return requests.delivered(sessionId, String(data.request_id));
  if (data.type === 'request_gone') {
    const expired = requests.expire(sessionId, String(data.request_id), String(data.reason));
    if (expired && data.reason === 'no_hub') noteRefused(turns, sessionId);
    return expired;
  }
  if (data.type !== 'claude_exit') return false;
  const expired = requests.expireAll(sessionId, 'claude_exited');
  // A turn of its own or background work it took with it has no result of its own.
  if (data.selfTurn === true || data.background !== undefined) sessions.setLastResult(sessionId, { end: 'broken', reason: 'claude_exited', reply: '' });
  return claudeGone(turns, sessionId, data) || expired;
}

/** What one event of a line of the harness changes; false for what the runner alone acts on. */
function applyEvent(stores: RecordStores, sessionId: number, event: HarnessEvent): boolean {
  const { sessions, turns, requests } = stores;
  switch (event.kind) {
    // The harness gave the request up (the turn was stopped).
    case 'request_cancelled':
      return requests.expire(sessionId, event.requestId, 'cancelled');
    case 'title':
      return applyTitle(sessions, sessionId, event.title);
    case 'request': {
      const { generation, runnerInstance } = sessions.find(sessionId)!;
      requests.receive({ sessionId, generation, runnerInstance, turnId: currentTurnId(turns, sessionId) }, event);
      return true;
    }
    case 'turn_ended':
      sessions.setLastResult(sessionId, resultOf(event));
      if (!startedAnew(turns, sessionId)) sessions.markSeen(sessionId);
      return false;
    case 'conversation':
      return followConversation(stores, sessionId, event.conversationId);
    case 'commands':
      return applyCommands(turns, event);
    default:
      return false;
  }
}

function applyData(stores: RecordStores, session: Session, record: OutputRecord): boolean {
  const { turns } = stores;
  const { data } = record;
  if (record.source === 'runner' && data.type === 'processes_maybe_left') return noteMaybeLeft(turns, session.id, data);
  const schedules = record.source === 'runner' ? SCHEDULE_RECORDS.find((kind) => kind === data.type) : undefined;
  if (schedules) return noteSchedules(turns, session.id, schedules, data);
  if (record.source === 'runner') return applyRunnerData(stores, session.id, data);
  // Every event is applied, in order, before it is said whether any changed something.
  const changes = stores.readerOf(session.harness).events(data).map((event) => applyEvent(stores, session.id, event));
  return changes.includes(true);
}

/** Whether the turn at work is the one that began a new conversation (`/clear`): that one may have no file yet. */
function startedAnew(turns: SqliteTurnRepository, sessionId: number): boolean {
  const turn = turns.unfinished(sessionId).find((t) => t.state === 'running') ?? turns.latest(sessionId);
  return turn?.notices.some((notice) => notice.kind === 'conversation_reset') ?? false;
}

/** Applies one record and the position read, in one transaction. */
export function applyRunnerRecord(stores: RecordStores, session: Session, record: OutputRecord): Applied {
  const { turns } = stores;
  return turns.transaction(() => {
    if (record.seq <= turns.cursor(session.id, session.generation)) return { fresh: false, changed: false };
    const changed = applyData(stores, session, record);
    // A record that could not be taken in is not marked as read.
    if (stores.sessions.find(session.id)!.problem === null) turns.setCursor(session.id, session.generation, record.seq);
    return { fresh: true, changed };
  });
}
