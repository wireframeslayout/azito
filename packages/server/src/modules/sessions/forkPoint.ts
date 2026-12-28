import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { ConversationSource, TranscriptEntry } from '../transcripts/sources/TranscriptSource';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import { FINISHED_TURN_STATES, type Session, type SessionProblem } from './Session';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SqliteTurnRepository } from './SqliteTurnRepository';
import { forkOf } from './startMode';

export interface ForkPointsDeps {
  sessions: SqliteSessionRepository;
  turns: SqliteTurnRepository;
  serverRepo: IServerRepository;
  read: ReadFork;
}

/** Reads back as far as `uuid`, or all of it (`whole`). Null: the conversation has no file. Rejects when the records cannot be read. */
export type ReadFork = (server: ServerConfig, session: Session, uuid: string, whole?: boolean) => Promise<ReadBack | null>;

export function forkRecords(transcriptSourceProvider: TranscriptSourceProvider): ReadFork {
  return async (server, session, uuid, whole = false) => {
    const source = transcriptSourceProvider.forConversation(server, session.configDir);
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
    if (!session || session.problem !== null || session.archivedAt !== null) return false;
    const fork = forkOf(session);
    if (!fork || fork.verified) return false;
    return this.endedTurns(sessionId) > (this.read.get(sessionId) ?? 0);
  }

  /**
   * Whether the fork went on from the reply asked for: that record is there, and after it nothing of the source comes before
   * this conversation's own first message or command. A `claude` that did not cut there has the source's lines in between.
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
    let problem = back && this.judge(sessionId, back);
    // A line written again (after a compaction) is the source's only if it was not taken over: all that was is looked at.
    if (problem === 'fork_point_missing' && back!.at >= 0 && back!.hasOlder) {
      back = await this.deps.read(server, session, entryUuid, true);
      problem = back && this.judge(sessionId, back);
    }
    this.read.set(sessionId, ended);
    if (!back) return null;
    if (problem) this.deps.sessions.setProblem(sessionId, problem);
    return problem;
  }

  /** Marks the fork checked when it is shown to be right. */
  private judge(sessionId: number, { entries, at }: ReadBack): SessionProblem | null {
    if (at < 0) {
      // No turn that went through: it ended while the copy was being written.
      const completed = this.deps.turns.recent(sessionId, 100).some((turn) => turn.state === 'completed');
      return completed ? 'fork_point_missing' : 'fork_incomplete';
    }
    const takenOver = new Set(entries.slice(0, at + 1).map((entry) => entry.uuid));
    for (const entry of entries.slice(at + 1)) {
      if (!SPOKEN.has(entry.type) || takenOver.has(entry.uuid)) continue;
      // The first line that is new: this conversation's own message or command (`/compact`), or the source's next one.
      const own = (entry.type === 'user' || entry.type === 'command') && this.deps.turns.command(entry.uuid)?.sessionId === sessionId;
      if (!own) return 'fork_point_missing';
      this.deps.sessions.markForkVerified(sessionId);
      return null;
    }
    // Nothing of this conversation's yet: looked at again after the next turn.
    return null;
  }

  private endedTurns(sessionId: number): number {
    return this.deps.turns.recent(sessionId, 100).filter((turn) => FINISHED_TURN_STATES.includes(turn.state)).length;
  }
}
