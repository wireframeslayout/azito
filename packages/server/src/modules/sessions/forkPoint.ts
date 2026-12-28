import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { TranscriptEntry, TranscriptSource } from '../transcripts/sources/TranscriptSource';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import { FINISHED_TURN_STATES, type Session } from './Session';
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
  constructor(private readonly deps: ForkPointsDeps) {}

  /** Whether a fork has a turn that is over and has not been checked. Not before: the file is still being copied. */
  isDue(sessionId: number): boolean {
    const session = this.deps.sessions.find(sessionId);
    if (!session || session.problem !== null || session.archivedAt !== null) return false;
    const fork = forkOf(session);
    if (!fork || fork.verified) return false;
    return this.deps.turns.recent(sessionId, 100).some((turn) => FINISHED_TURN_STATES.includes(turn.state));
  }

  /**
   * Whether the fork went on from the reply asked for: that record is there and the next message of a person is one of this
   * conversation's own. A `claude` that did not cut there has the source's next message instead. Writes down the outcome;
   * true when the conversation was stopped for it.
   */
  async stopIfWrong(sessionId: number): Promise<boolean> {
    if (!this.isDue(sessionId)) return false;
    const session = this.deps.sessions.find(sessionId)!;
    const server = this.deps.serverRepo.findByName(session.serverName);
    if (!server) return false;
    const read = await this.deps.read(server, session, session.forkSource!.entryUuid);
    if (!read) return false;
    if (read.at >= 0) {
      const next = read.entries.slice(read.at + 1).find((entry) => entry.type === 'user');
      // Nothing of a person after it yet (a command only): looked at again after the next turn.
      if (!next) return false;
      if (this.deps.turns.command(next.uuid)?.sessionId === sessionId) {
        this.deps.sessions.markForkVerified(sessionId);
        return false;
      }
    }
    this.deps.sessions.setProblem(sessionId, 'fork_point_missing');
    return true;
  }
}
