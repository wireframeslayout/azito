import type { ConversationTools } from './ConversationTools';
import type { IRunnerHost } from './host/IRunnerHost';
import type { SessionRunners } from './SessionRunners';
import type { SqliteSessionRepository } from './SqliteSessionRepository';

export interface RemoveStoppedDeps {
  sessions: Pick<SqliteSessionRepository, 'find' | 'setSchedulesUnknown'>;
  runners: SessionRunners;
  host: IRunnerHost;
  tools: ConversationTools;
  changed(sessionId: number): void;
}

/**
 * What is left to do with a conversation that does nothing any more: its runner is ended, its files removed and `archive`
 * marks the row. The caller holds the conversation.
 */
export async function removeStopped(deps: RemoveStoppedDeps, sessionId: number, archive: () => void): Promise<void> {
  const session = deps.sessions.find(sessionId)!;
  const { schedules, schedulesUnknown } = deps.runners.schedulesOf(session);
  // `claude` brings these back on a resume, and the runner's own list goes with its files: a restored conversation has to
  // be told to stay for them.
  if (schedulesUnknown || session.schedulesLeft || schedules.some((schedule) => schedule.survivesRestart)) {
    deps.sessions.setSchedulesUnknown(sessionId, true);
  }
  await deps.runners.retire(sessionId);
  await deps.runners.assertNoOtherProcess(sessionId);
  // Seen to be gone: a restored conversation is not to be taken to be at work.
  deps.runners.forgetLost(sessionId);
  await deps.host.remove(sessionId);
  archive();
  deps.tools.archived(sessionId);
  deps.changed(sessionId);
}
