import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { TranscriptEntry, TranscriptSource } from '../transcripts/sources/TranscriptSource';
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

/** Null: the conversation has no file. Rejects when the records cannot be read. */
export type ReadFork = (server: ServerConfig, session: Session, uuid: string) => Promise<ReadBack | null>;

export function forkRecords(transcriptSourceProvider: TranscriptSourceProvider): ReadFork {
  return async (server, session, uuid) => {
    const source = transcriptSourceProvider.forServer(server, session.configDir)?.find((s) => s.agentType === 'claude');
    if (!source) throw new Error(`The conversation files of ${server.name} cannot be read`);
    return readBack(source, session.harnessSessionId, uuid);
  };
}

/** The end of a conversation, read back as far as the record `uuid`; `at` is -1 when it is not there. */
export interface ReadBack {
  entries: TranscriptEntry[];
  at: number;
}

async function readBack(source: TranscriptSource, harnessSessionId: string, uuid: string): Promise<ReadBack | null> {
  const end = await source.readSession(harnessSessionId);
  if (!end) return null;
  let { entries, startOffset, hasOlder } = end;
  while (hasOlder && !entries.some((entry) => entry.uuid === uuid)) {
    const older = await source.readSessionBefore(harnessSessionId, startOffset);
    if (!older) return null;
    entries = [...older.entries, ...entries];
    hasOlder = older.hasOlder && older.prevOffset < startOffset;
    startOffset = older.prevOffset;
  }
  return { entries, at: entries.findIndex((entry) => entry.uuid === uuid) };
}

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
   * Whether the fork went on from the reply asked for: that record is there and the next message of a person is one of this
   * conversation's own. A `claude` that did not cut there has the source's next message instead. Writes down the outcome;
   * the problem the conversation was stopped with, or null.
   */
  async stopIfWrong(sessionId: number): Promise<SessionProblem | null> {
    if (!this.isDue(sessionId)) return null;
    const session = this.deps.sessions.find(sessionId)!;
    const server = this.deps.serverRepo.findByName(session.serverName);
    if (!server) return null;
    const ended = this.endedTurns(sessionId);
    const back = await this.deps.read(server, session, session.forkSource!.entryUuid);
    this.read.set(sessionId, ended);
    if (!back) return null;
    const problem = this.judge(sessionId, back);
    if (problem) this.deps.sessions.setProblem(sessionId, problem);
    return problem;
  }

  private judge(sessionId: number, { entries, at }: ReadBack): SessionProblem | null {
    if (at < 0) {
      // No turn that went through: it ended while the copy was being written.
      const completed = this.deps.turns.recent(sessionId, 100).some((turn) => turn.state === 'completed');
      return completed ? 'fork_point_missing' : 'fork_incomplete';
    }
    const after = entries.slice(at + 1);
    const own = (uuid: string): boolean => this.deps.turns.command(uuid)?.sessionId === sessionId;
    const next = after.find((entry) => entry.type === 'user');
    if (next && !own(next.uuid)) return 'fork_point_missing';
    // A command (`/compact`) is recorded as one: it says as much as a message does.
    if (next || after.some((entry) => entry.type === 'command' && own(entry.uuid))) this.deps.sessions.markForkVerified(sessionId);
    return null;
  }

  private endedTurns(sessionId: number): number {
    return this.deps.turns.recent(sessionId, 100).filter((turn) => FINISHED_TURN_STATES.includes(turn.state)).length;
  }
}
