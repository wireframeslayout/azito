import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { ConversationSource, TranscriptEntry } from '../transcripts/sources/TranscriptSource';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import { conversationHarness, findConversationHarness } from './harness/conversationHarnesses';
import { FINISHED_TURN_STATES, type Session, type SessionProblem } from './Session';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SqliteTurnRepository } from './SqliteTurnRepository';
import { forkOf } from './startMode';
import { HubStoppingError } from './stopGate';

export interface ForkPointsDeps {
  sessions: SqliteSessionRepository;
  turns: SqliteTurnRepository;
  serverRepo: IServerRepository;
  read: ReadFork;
  warn(message: string): void;
}

/** Reads back as far as `uuid`, or all of it (`whole`). Null: the conversation has no file. Rejects when the records cannot be read. */
export type ReadFork = (server: ServerConfig, session: Session, uuid: string, whole?: boolean) => Promise<ReadBack | null>;

export function forkRecords(transcriptSourceProvider: TranscriptSourceProvider): ReadFork {
  return async (server, session, uuid, whole = false) => {
    const source = transcriptSourceProvider.forConversation(server, conversationHarness(session.harness).records.agent, session.configDir);
    if (!source) throw new Error(`The conversation files of ${server.name} cannot be read`);
    return readBack(source, session.harnessSessionId, uuid, whole);
  };
}

/** The end of a conversation, read back as far as asked; `at` is where `uuid` first stands, -1 when it is not there. */
export interface ReadBack {
  entries: TranscriptEntry[];
  at: number;
  /** Whether there is more before `entries`. */
  hasOlder: boolean;
}

async function readBack(source: ConversationSource, harnessSessionId: string, uuid: string, whole: boolean): Promise<ReadBack | null> {
  const end = await source.readSession(harnessSessionId);
  if (!end) return null;
  let { entries, startOffset, hasOlder } = end;
  while (hasOlder && (whole || !entries.some((entry) => entry.uuid === uuid))) {
    const older = await source.readSessionBefore(harnessSessionId, startOffset);
    if (!older) return null;
    entries = [...older.entries, ...entries];
    hasOlder = older.hasOlder && older.prevOffset < startOffset;
    startOffset = older.prevOffset;
  }
  return { entries, at: entries.findIndex((entry) => entry.uuid === uuid), hasOlder };
}

/** What a conversation is made of. The harness's own lines (summaries, notices) say nothing of where it was cut. */
const SPOKEN: ReadonlySet<TranscriptEntry['type']> = new Set(['user', 'assistant', 'tool', 'command']);

/** Whether a fork was made where it was asked for. */
export class ForkPoints {
  /** How many turns had ended when a fork was last read: its file is read once for each turn that ends. */
  private readonly read = new Map<number, number>();

  constructor(private readonly deps: ForkPointsDeps) {}

  /** Whether a fork has a turn that ended since it was last read, and is not checked. Not before one: it is still being copied. */
  isDue(sessionId: number): boolean {
    const session = this.deps.sessions.find(sessionId);
    if (!session || session.problem !== null || session.archivedAt !== null || !findConversationHarness(session.harness)) return false;
    const fork = forkOf(session);
    if (!fork || fork.verified) return false;
    return this.endedTurns(sessionId) > (this.read.get(sessionId) ?? 0);
  }

  /**
   * Whether the fork went on from the reply asked for: that record is there, and after it no line the source has after it
   * comes before this conversation's own first message or command. A `claude` that did not cut there copies those lines.
   * Writes down the outcome; the problem the conversation was stopped with, or null.
   */
  async stopIfWrong(sessionId: number): Promise<SessionProblem | null> {
    if (!this.isDue(sessionId)) return null;
    const session = this.deps.sessions.find(sessionId)!;
    const server = this.deps.serverRepo.findByName(session.serverName);
    if (!server) return null;
    const ended = this.endedTurns(sessionId);
    const { entryUuid } = session.forkSource!;
    let back = await this.deps.read(server, session, entryUuid);
    let problem = back && await this.judge(server, session, back);
    // A line written again (after a compaction) is the source's only if it was not taken over: all that was is looked at.
    if (problem === 'fork_point_missing' && back!.at >= 0 && back!.hasOlder) {
      back = await this.deps.read(server, session, entryUuid, true);
      problem = back && await this.judge(server, session, back);
    }
    this.read.set(sessionId, ended);
    if (!back) return null;
    if (problem) this.deps.sessions.setProblem(sessionId, problem);
    return problem;
  }

  /** Marks the fork checked when it is shown to be right. */
  private async judge(server: ServerConfig, session: Session, { entries, at, hasOlder }: ReadBack): Promise<SessionProblem | null> {
    if (at < 0) {
      // A copy begins with the source's lines. A version that knows nothing of forks starts the ID as a new conversation.
      const first = entries.find((entry) => SPOKEN.has(entry.type));
      if (!hasOlder && first && this.isOwn(session, first)) {
        this.deps.sessions.markForkNotCarried(session.id);
        return null;
      }
      // No turn that went through: it ended while the copy was being written.
      const completed = this.deps.turns.recent(session.id, 100).some((turn) => turn.state === 'completed');
      return completed ? 'fork_point_missing' : 'fork_incomplete';
    }
    const takenOver = new Set(entries.slice(0, at + 1).map((entry) => entry.uuid));
    const added = entries.slice(at + 1).filter((entry) => SPOKEN.has(entry.type) && !takenOver.has(entry.uuid));
    const own = added.findIndex((entry) => this.isOwn(session, entry));
    // What stands before it may be Claude Code's own writing, or the source's next lines: only the source's record tells.
    const unknown = own < 0 ? added : added.slice(0, own);
    if (unknown.length > 0) {
      const copied = await this.holdsAfterCut(server, session, unknown.map((entry) => entry.uuid));
      if (copied === null) return null;
      if (copied) return 'fork_point_missing';
    }
    // Without one of its own yet, it is looked at again after the next turn.
    if (own >= 0) this.deps.sessions.markForkVerified(session.id);
    return null;
  }

  /** This conversation's own message or command (`/compact`). */
  private isOwn(session: Session, entry: TranscriptEntry): boolean {
    return (entry.type === 'user' || entry.type === 'command') && this.deps.turns.command(entry.uuid)?.sessionId === session.id;
  }

  /** Whether the source holds one of `uuids` after the reply forked from; null when that cannot be told, which stops nothing. */
  private async holdsAfterCut(server: ServerConfig, session: Session, uuids: readonly string[]): Promise<boolean | null> {
    const { harnessSessionId, configDir, entryUuid } = session.forkSource!;
    const unchecked = (reason: string): null => {
      this.deps.warn(`[sessions] conversation ${session.id}: the fork is left unchecked: ${reason}`);
      return null;
    };
    try {
      const source = { ...session, harnessSessionId, configDir };
      const holds = ({ entries, at }: ReadBack): boolean => entries.slice(at + 1).some((entry) => uuids.includes(entry.uuid));
      const back = await this.deps.read(server, source, entryUuid);
      if (!back) return unchecked('the file of the conversation it was forked from was not found');
      if (back.at < 0) return unchecked('the reply is not in the conversation it was forked from');
      if (holds(back) || !back.hasOlder) return holds(back);
      // The reply may have been written again since (a compaction): what stood after it at first is further back.
      const whole = await this.deps.read(server, source, entryUuid, true);
      return whole ? holds(whole) : unchecked('the file of the conversation it was forked from was not found');
    } catch (err) {
      if (err instanceof HubStoppingError) throw err;
      // Thrown on, it would keep the next message of this conversation from being sent.
      return unchecked(`the conversation it was forked from could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private endedTurns(sessionId: number): number {
    return this.deps.turns.recent(sessionId, 100).filter((turn) => FINISHED_TURN_STATES.includes(turn.state)).length;
  }
}
