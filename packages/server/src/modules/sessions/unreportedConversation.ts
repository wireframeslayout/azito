// A hook is sent once and given up after seconds: what a CLI did while the hub was stopped or out of reach (a `/clear`) is
// never reported, and the record still names the conversation before. The files say it: a conversation in the same folders
// that nothing of the hub knows, begun after the recorded one was last written.
import type { ServerConfig } from '../servers/Server';
import { AGENT_LIST_MAX_LIMIT } from '../transcripts/sources/agentTranscriptProtocol';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import type { IWindowRepository } from '../windows/Window';
import type { ClaudeFolderOf } from './claudeFolder';
import { conversationHarness, terminalOf } from './harness/conversationHarnesses';
import type { Session } from './Session';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import { asRecorded } from './startMode';

export interface UnreportedDeps {
  sessions: Pick<SqliteSessionRepository, 'knownConversationIds'>;
  windows: Pick<IWindowRepository, 'findAll' | 'findById'>;
  transcriptSourceProvider: TranscriptSourceProvider;
  claudeFolder: ClaudeFolderOf;
  warn(message: string): void;
}

/** The window's time is the hub's, a file's its machine's: a margin on the side that asks. */
const CLOCK_MARGIN_MS = 5 * 60_000;

const writtenAt = (window: { createdAt: string } | undefined | null): number => (
  window ? Date.parse(`${window.createdAt.replace(' ', 'T')}Z`) - CLOCK_MARGIN_MS : 0
);

/** Whether a file of this ID was ever seen, whichever folder it was looked for in. */
const wasWritten = (session: Pick<Session, 'seenConversations'>, harnessSessionId: string): boolean => (
  session.seenConversations.some((key) => (JSON.parse(key) as [string, string | null])[0] === harnessSessionId)
);

/** What of a conversation is looked at: one not written down yet can be asked about too. */
export type AskedSession = Pick<Session, 'id' | 'harness' | 'cliOpened' | 'cliSessionId' | 'cliConfigDir' | 'configDir' | 'cwd' | 'windowId' | 'seenConversations'>;

/** True when the CLI may be in a conversation it did not report, or when that cannot be told. */
export function unreportedConversation(deps: UnreportedDeps): (server: ServerConfig, session: AskedSession) => Promise<boolean> {
  return async (server, session) => {
    // With nothing recorded it is not known anyway.
    if (!session.cliOpened || session.cliSessionId === null || session.cliConfigDir === null) return false;
    try {
      const configDir = asRecorded(session, session.cliConfigDir, (await terminalOf(session.harness).folderOf(deps, server)).folder);
      const source = deps.transcriptSourceProvider.forConversation(server, conversationHarness(session.harness).records.agent, configDir);
      if (!source) throw new Error(`The conversation files of ${server.name} cannot be read`);
      const known = new Set([
        ...deps.sessions.knownConversationIds(server.name),
        ...deps.windows.findAll().filter((w) => w.serverName === server.name).map((w) => w.agentSessionId),
      ]);
      const window = session.windowId === null ? null : deps.windows.findById(session.windowId);
      const recorded = await source.getSessionMtimeMs(session.cliSessionId);
      // A file that was there and is not found: this is not where it is (a folder that cannot be read, or an agent that reads
      // its own folder whatever the CLI's is). One never seen to be written says nothing either way, so a conversation begun
      // in the CLI and not yet seen is not protected by this.
      if (recorded === null && wasWritten(session, session.cliSessionId)) return true;
      const after = Math.max(recorded ?? 0, writtenAt(window));
      const listed = await source.listSessions(AGENT_LIST_MAX_LIMIT, { metadataOnly: true });
      // The newest of every folder, cut before the folders are told apart: what was cut off may be newer than the recorded one.
      if (listed.length >= AGENT_LIST_MAX_LIMIT && Math.min(...listed.map((s) => s.mtimeMs)) > after) return true;
      for (const found of listed) {
        if (found.cwd !== session.cwd || known.has(found.sessionId) || found.mtimeMs <= after) continue;
        if ((await source.getSessionCreatedMs(found.sessionId) ?? found.mtimeMs) > after) return true;
      }
      return false;
    } catch (err) {
      deps.warn(`[sessions] conversation ${session.id}: whether its CLI moved on unreported cannot be told: ${err instanceof Error ? err.message : String(err)}`);
      return true;
    }
  };
}

export type CliCertainty = (server: ServerConfig, session: Session) => Promise<boolean>;

/** Whether what is recorded of a CLI's conversation may be gone on with: nothing is waiting to be placed, and nothing went unreported. */
export function cliCertainty(deps: UnreportedDeps & { settle(serverName: string): Promise<boolean>; sessions: Pick<SqliteSessionRepository, 'find'> }): CliCertainty {
  const unreported = unreportedConversation(deps);
  return async (server, session) => {
    const settled = await deps.settle(server.name);
    // Read again: placing what was waiting writes the record.
    return settled && !await unreported(server, deps.sessions.find(session.id)!);
  };
}

/** The same, of a conversation as it is about to be written down. */
export function unwrittenCertainty(deps: UnreportedDeps & { settle(serverName: string): Promise<boolean> }): (server: ServerConfig, session: AskedSession) => Promise<boolean> {
  const unreported = unreportedConversation(deps);
  return async (server, session) => await deps.settle(server.name) && !await unreported(server, session);
}
