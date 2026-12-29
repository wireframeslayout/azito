import { hasSchedules } from '../../shared/sessionRunner/protocol';
import type { IServerRepository } from '../servers/Server';
import type { ThreadConversationCloser } from '../threads/ThreadArchiveService';
import { removeStopped, type RemoveStoppedDeps } from './removeStopped';
import type { SessionRequests } from './requests/SessionRequests';
import { SessionError, type Session } from './Session';
import type { SessionDelivery } from './SessionDelivery';
import type { BackToChat, SessionHandoff } from './SessionHandoff';
import type { SessionRunners } from './SessionRunners';
import type { SessionService } from './SessionService';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SqliteTurnRepository } from './SqliteTurnRepository';

/** How long a conversation is given to stop by itself before its process is ended. */
const HALT_GRACE_MS = 10_000;

export interface SessionPutAwayDeps extends RemoveStoppedDeps {
  sessions: SqliteSessionRepository;
  turns: SqliteTurnRepository;
  requests: SessionRequests;
  delivery: SessionDelivery;
  service: Pick<SessionService, 'halt'>;
  handoff: Pick<SessionHandoff, 'toChat'>;
  serverRepo: Pick<IServerRepository, 'findByName'>;
}

type Running = 'responding' | 'background' | 'scheduled';

/** The same choice a person would make to get the conversation back from its CLI, or null when there is none to make. */
function answerTo(refusal: SessionError, back: BackToChat): BackToChat | null {
  const details = refusal.details as { running?: string; seen?: string | null };
  if (refusal.code === 'terminal_running') return { ...back, end: true, endSeen: details.running! };
  if (refusal.code === 'conversation_changed') return { ...back, conversation: 'terminal', seen: details.seen! };
  if (refusal.code === 'conversation_unknown') return { ...back, conversation: 'chat', seen: details.seen ?? null };
  return null;
}

/** Stops and archives the conversations of a thread that is being archived. */
export class SessionPutAway implements ThreadConversationCloser {
  constructor(private readonly deps: SessionPutAwayDeps) {}

  assertIdle(threadIds: number[]): void {
    const conversations = threadIds
      .flatMap((threadId) => this.deps.sessions.openOfThread(threadId))
      .filter((session) => session.owner === 'chat')
      .flatMap((session) => {
        const running = this.runningOf(session);
        return running.length > 0 ? [{ number: session.number, title: session.title, running }] : [];
      });
    if (conversations.length === 0) return;
    throw new SessionError(409, 'conversations_active', 'Conversations are still at work: confirm with `endConversations`', { conversations });
  }

  async close(threadId: number): Promise<void> {
    for (;;) {
      const open = this.deps.sessions.openOfThread(threadId);
      if (open.length === 0) return;
      const results = await Promise.allSettled(open.map((session) => this.putAway(session.id)));
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
  }

  reopened(threadId: number): void {
    for (const session of this.deps.sessions.openOfThread(threadId)) this.deps.changed(session.id);
  }

  private runningOf(session: Session): Running[] {
    const { turns, runners } = this.deps;
    const { selfTurn, background } = runners.work(session.id);
    const running: Running[] = [];
    if (selfTurn !== null || turns.unfinished(session.id).length > 0 || runners.isLost(session.id)) running.push('responding');
    if (background.length > 0) running.push('background');
    if (hasSchedules(runners.schedulesOf(session))) running.push('scheduled');
    return running;
  }

  private async putAway(sessionId: number): Promise<void> {
    const session = this.deps.sessions.find(sessionId);
    if (!session || session.archivedAt) return;
    // There is no one to stop on a server that is not registered any more.
    if (!this.deps.serverRepo.findByName(session.serverName)) return this.archiveRow(sessionId);
    if (session.owner === 'cli') await this.takeBack(sessionId);
    await this.stopAndRemove(sessionId);
  }

  private archiveRow(sessionId: number): Promise<void> {
    const { sessions, turns, requests, runners, tools, delivery } = this.deps;
    return delivery.exclusive(sessionId, async () => {
      const session = sessions.find(sessionId);
      if (!session || session.archivedAt) return;
      runners.drop(sessionId);
      if (session.owner === 'cli') sessions.setOwner(sessionId, 'chat', null);
      this.cutOff(sessionId);
      turns.breakUndelivered(sessionId, 'archived');
      requests.expireAll(sessionId, 'archived');
      sessions.archiveWithThread(sessionId);
      tools.archived(sessionId);
      this.deps.changed(sessionId);
    });
  }

  /** Ends the CLI that has the conversation. What is not the conversation's stays running, and refuses where it has to. */
  private async takeBack(sessionId: number): Promise<void> {
    let back: BackToChat = { end: false, endSeen: null, conversation: null, seen: null };
    let last: string | null = null;
    for (;;) {
      try {
        return await this.deps.handoff.toChat(sessionId, back);
      } catch (err) {
        if (!(err instanceof SessionError)) throw err;
        // Archived by someone else meanwhile.
        if (err.code === 'archived') return;
        const next = err.code === last ? null : answerTo(err, back);
        if (!next) throw err;
        last = err.code;
        back = next;
      }
    }
  }

  /** Leaves a conversation that began something again to the next round. */
  private async stopAndRemove(sessionId: number): Promise<void> {
    const { sessions, turns, requests, runners, delivery, service } = this.deps;
    // Before the stop, which would send what is still waiting.
    await delivery.exclusive(sessionId, async () => turns.breakUndelivered(sessionId, 'archived'));
    await service.halt(sessionId, HALT_GRACE_MS);
    await delivery.exclusive(sessionId, async () => {
      const session = sessions.find(sessionId);
      if (!session || session.archivedAt || session.owner !== 'chat') return;
      turns.breakUndelivered(sessionId, 'archived');
      await delivery.catchUp(session);
      const { selfTurn, background } = runners.work(sessionId);
      if (runners.get(sessionId) && (selfTurn !== null || background.length > 0 || turns.unfinished(sessionId).length > 0)) return;
      await removeStopped(this.deps, sessionId, () => {
        this.cutOff(sessionId);
        requests.expireAll(sessionId, 'archived');
        sessions.archiveWithThread(sessionId);
      });
    });
  }

  private cutOff(sessionId: number): void {
    for (const turn of this.deps.turns.unfinished(sessionId)) this.deps.turns.finish(turn.commandId, 'broken', 'archived');
  }
}
