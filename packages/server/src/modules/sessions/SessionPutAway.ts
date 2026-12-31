import type { UnendedConversationView } from '@azito/contract';
import { hasSchedules } from '../../shared/sessionRunner/protocol';
import { mapWithConcurrency } from '../../shared/utils/mapWithConcurrency';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import type { IServerRepository } from '../servers/Server';
import type { IWindowRepository } from '../windows/Window';
import type { ArchiveOptions, ThreadConversationCloser } from '../threads/ThreadArchiveService';
import { removeStopped, type RemoveStoppedDeps } from './removeStopped';
import { HubStoppingError } from './stopGate';
import type { SessionRequests } from './requests/SessionRequests';
import { SessionError, type Session, type SessionCommand } from './Session';
import type { SessionDelivery } from './SessionDelivery';
import type { BackToChat, SessionHandoff } from './SessionHandoff';
import type { SessionRunners } from './SessionRunners';
import type { SessionService } from './SessionService';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SqliteTurnRepository } from './SqliteTurnRepository';

/** How long a conversation is given to stop by itself before its process is ended. */
const HALT_GRACE_MS = 10_000;
/** How many conversations of a project are ended at once. */
const ENDED_AT_ONCE = 4;

export interface SessionPutAwayDeps extends RemoveStoppedDeps {
  sessions: SqliteSessionRepository;
  turns: SqliteTurnRepository;
  requests: SessionRequests;
  delivery: SessionDelivery;
  service: Pick<SessionService, 'halt'>;
  handoff: Pick<SessionHandoff, 'toChat' | 'hasClaudeInWindow'>;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  windows: Pick<IWindowRepository, 'findById'>;
}

type Running = 'responding' | 'background' | 'scheduled' | 'in_terminal';

/** Why a command that has not ended is cut off: `archived` only where it is certain that `claude` never had it. */
type Cut = 'archived' | 'delivery_unknown';

const atWork = (session: Session, running: Running[]) => ({ number: session.number, title: session.title, running });

const refusal = (conversations: ReturnType<typeof atWork>[]): SessionError =>
  new SessionError(409, 'conversations_active', 'Conversations are still at work: confirm with `endConversations`', { conversations });

/** The same choice a person would make to get the conversation back from its CLI, or null when there is none to make. */
function answerTo(refused: SessionError, back: BackToChat): BackToChat | null {
  const details = refused.details as { running?: string; seen?: string | null };
  if (refused.code === 'terminal_running') return { ...back, end: true, endSeen: details.running! };
  if (refused.code === 'conversation_changed') return { ...back, conversation: 'terminal', seen: details.seen! };
  if (refused.code === 'conversation_unknown') return { ...back, conversation: 'chat', seen: details.seen ?? null };
  // The CLI moved to another chat's conversation, which cannot be taken over: this one goes on with its own.
  if (refused.code === 'conversation_taken') return { ...back, conversation: 'chat' };
  return null;
}

/** Stops and archives the conversations of a thread that is being archived. */
export class SessionPutAway implements ThreadConversationCloser {
  constructor(private readonly deps: SessionPutAwayDeps) {}

  assertIdle(threadIds: number[]): void {
    const conversations = threadIds
      .flatMap((threadId) => this.deps.sessions.openOfThread(threadId))
      .flatMap((session) => {
        const running = session.owner === 'cli' ? this.inTerminal(session) : this.runningOf(session);
        return running.length > 0 ? [atWork(session, running)] : [];
      });
    if (conversations.length > 0) throw refusal(conversations);
  }

  async close(threadId: number, options: ArchiveOptions): Promise<void> {
    for (;;) {
      const open = this.deps.sessions.openOfThread(threadId);
      if (open.length === 0) return;
      const results = await Promise.allSettled(open.map((session) => this.putAway(session.id, options)));
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
  }

  /**
   * Ends the processes of a project's conversations before it is deleted, without archiving them: a deletion that is
   * refused leaves them as they were, to be gone on with. A CLI that has something running is not ended. `left` is what
   * keeps the project from being deleted; `notStopped` is what `evenIfUnreachable` lets go of on a server out of reach.
   */
  async endForDeletion(projectId: number, { evenIfUnreachable }: { evenIfUnreachable: boolean }): Promise<{
    left: UnendedConversationView[];
    notStopped: UnendedConversationView[];
  }> {
    const results = await mapWithConcurrency(this.deps.sessions.openOfProject(projectId), ENDED_AT_ONCE, (session) => this.endOne(session));
    const failed = results.filter((result) => result !== null);
    const notStopped = evenIfUnreachable ? failed.filter((result) => result.reason === 'unreachable') : [];
    for (const { sessionId } of notStopped) {
      this.deps.runners.drop(sessionId);
      this.deps.tools.archived(sessionId);
    }
    return { left: failed.filter((result) => !notStopped.includes(result)), notStopped };
  }

  /**
   * Those of a project whose terminal is known, before anything is stopped, to refuse its deletion: a `claude` runs there,
   * or a workflow step at work is in it.
   */
  async refusingByTerminals(projectId: number): Promise<UnendedConversationView[]> {
    const refusing: UnendedConversationView[] = [];
    for (const session of this.deps.sessions.openOfProject(projectId)) {
      if (session.owner !== 'cli' || !this.deps.serverRepo.findByName(session.serverName)) continue;
      if (this.deps.sessions.atStepWork(session.id) || await this.hasClaude(session.id)) {
        refusing.push(this.unended(session, 'in_terminal', 'open in a terminal'));
      }
    }
    return refusing;
  }

  /** A window that cannot be looked at is found out when the conversation is ended. */
  private async hasClaude(sessionId: number): Promise<boolean> {
    try {
      return await this.deps.handoff.hasClaudeInWindow(sessionId);
    } catch (err) {
      if (err instanceof HubStoppingError) throw err;
      return false;
    }
  }

  /** Those of a project a CLI has in a window that is still there. */
  heldByTerminals(projectId: number): UnendedConversationView[] {
    return this.deps.sessions.openOfProject(projectId)
      .filter((session) => session.owner === 'cli' && this.inTerminal(session).length > 0)
      .map((session) => this.unended(session, 'in_terminal', 'open in a terminal'));
  }

  /** Looked at in the conversation's turn: a message taken before the project was closed may be starting its runner. */
  private neverRan(sessionId: number): Promise<boolean> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      const session = this.deps.sessions.find(sessionId)!;
      return session.owner === 'chat' && session.runnerInstance === 0 && !this.deps.runners.get(sessionId);
    });
  }

  private unended(session: Session, reason: UnendedConversationView['reason'], detail: string): UnendedConversationView {
    const windowId = session.owner === 'cli' ? session.windowId : null;
    return {
      sessionId: session.id,
      number: session.number,
      title: session.title,
      threadId: session.taskId,
      serverName: session.serverName,
      windowId,
      windowName: windowId === null ? null : this.deps.windows.findById(windowId)?.label ?? null,
      reason,
      detail,
    };
  }

  /** Null once nothing of the conversation runs. */
  private async endOne({ id }: Session): Promise<UnendedConversationView | null> {
    const session = this.deps.sessions.find(id);
    if (!session || session.archivedAt) return null;
    // There is no one to stop on a server that is not registered any more, and nothing that never had a runner.
    if (!this.deps.serverRepo.findByName(session.serverName)) return null;
    if (await this.neverRan(id)) return null;
    try {
      // Asked first: what follows may wait long on a server that cannot be reached.
      await this.deps.host.isRunning(id);
      if (session.owner === 'cli') await this.takeBack(id, { endConversations: false });
      const ended = await this.stopAndRemove(id, () => {
        this.cutOff(id);
        this.deps.requests.expireAll(id, 'archived');
      });
      return ended ? null : this.unended(session, 'not_stopped', 'it began something again while it was being stopped');
    } catch (err) {
      if (err instanceof HubStoppingError) throw err;
      const detail = err instanceof Error ? err.message : String(err);
      if (err instanceof AgentUnreachableError) return this.unended(session, 'unreachable', detail);
      const held = err instanceof SessionError && err.code === 'conversations_active';
      return this.unended(this.deps.sessions.find(id)!, held ? 'in_terminal' : 'not_stopped', detail);
    }
  }

  reopened(threadId: number): void {
    for (const session of this.deps.sessions.openOfThread(threadId)) this.deps.changed(session.id);
  }

  /** A CLI is not seen into: whatever it is doing, ending it is the person's to agree to. Not where there is none to end. */
  private inTerminal(session: Session): Running[] {
    const gone = session.windowState === 'cli_window_gone' || !this.deps.serverRepo.findByName(session.serverName);
    return gone ? [] : ['in_terminal'];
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

  private async putAway(sessionId: number, options: ArchiveOptions): Promise<void> {
    const session = this.deps.sessions.find(sessionId);
    if (!session || session.archivedAt) return;
    // There is no one to stop on a server that is not registered any more.
    if (!this.deps.serverRepo.findByName(session.serverName)) return this.archiveRow(sessionId);
    if (session.owner === 'cli') await this.takeBack(sessionId, options);
    // One that began something again is left to the next round.
    await this.stopAndRemove(sessionId, () => {
      this.cutOff(sessionId);
      this.deps.requests.expireAll(sessionId, 'archived');
      this.deps.sessions.archiveWithThread(sessionId);
    });
  }

  private archiveRow(sessionId: number): Promise<void> {
    const { sessions, requests, runners, tools, delivery } = this.deps;
    return delivery.exclusive(sessionId, async () => {
      const session = sessions.find(sessionId);
      if (!session || session.archivedAt) return;
      runners.drop(sessionId);
      if (session.owner === 'cli') sessions.setOwner(sessionId, 'chat', null);
      // Its ledger is on the server that is gone.
      this.breakPending(sessionId, (command) => (command.state === 'sent' ? 'delivery_unknown' : 'archived'));
      this.cutOff(sessionId);
      requests.expireAll(sessionId, 'archived');
      sessions.archiveWithThread(sessionId);
      tools.archived(sessionId);
      this.deps.changed(sessionId);
    });
  }

  /** Ends the CLI that has the conversation. What is not the conversation's stays running, and refuses where it has to. */
  private async takeBack(sessionId: number, { endConversations }: ArchiveOptions): Promise<void> {
    let back: BackToChat = { end: false, endSeen: null, conversation: null, seen: null };
    let last: string | null = null;
    for (;;) {
      try {
        return await this.deps.handoff.toChat(sessionId, back);
      } catch (err) {
        if (!(err instanceof SessionError)) throw err;
        // Archived by someone else meanwhile.
        if (err.code === 'archived') return;
        // A `claude` that began there since the person was asked, or in a window taken to be gone. Its `running` names
        // each one; with none named, agreeing ends nothing.
        if (!endConversations && err.code === 'terminal_running' && (err.details.running as string).includes('.')) {
          throw refusal([atWork(this.deps.sessions.find(sessionId)!, ['in_terminal'])]);
        }
        const next = err.code === last ? null : answerTo(err, back);
        if (!next) throw err;
        last = err.code;
        back = next;
      }
    }
  }

  /**
   * Stops it, ends its runner and marks it as `mark` does. False when it began something again, or is not the chat's to
   * stop any more: nothing was removed then.
   */
  private async stopAndRemove(sessionId: number, mark: () => void): Promise<boolean> {
    const { sessions, turns, runners, delivery, service } = this.deps;
    // Before the stop, which would send what is still waiting.
    await delivery.exclusive(sessionId, () => this.breakUndelivered(sessionId));
    await service.halt(sessionId, HALT_GRACE_MS);
    return delivery.exclusive(sessionId, async () => {
      const session = sessions.find(sessionId);
      if (!session || session.archivedAt || session.owner !== 'chat') return false;
      await this.breakUndelivered(sessionId);
      await delivery.catchUp(session);
      const { selfTurn, background } = runners.work(sessionId);
      if (runners.get(sessionId) && (selfTurn !== null || background.length > 0 || turns.unfinished(sessionId).length > 0)) return false;
      await removeStopped(this.deps, sessionId, mark);
      return true;
    });
  }

  /**
   * Cuts off what `claude` does not have yet: none of it is sent by itself. For what was sent without a receipt the
   * runner's ledger is asked; what it shows as delivered is received, and stopped with the rest.
   */
  private async breakUndelivered(sessionId: number): Promise<void> {
    const { sessions, turns, host } = this.deps;
    const sent = turns.undelivered(sessionId).some((command) => command.kind === 'user' && command.state === 'sent');
    const unreadable = (err: unknown): null => {
      if (err instanceof HubStoppingError) throw err;
      return null;
    };
    // Asked before the ledger is read: a ledger read after the runner was seen to have ended is final. While it may be alive,
    // what the ledger does not have yet may still arrive.
    const ended = sent && (await host.isRunning(sessionId).catch(unreadable)) === false;
    const ledger = sent
      ? await host.readLedger({ sessionId, sessionGeneration: sessions.find(sessionId)!.generation }).catch(unreadable)
      : null;
    this.breakPending(sessionId, (command) => {
      if (command.state !== 'sent') return 'archived';
      const phase = ledger?.get(command.id);
      if (phase === 'delivered') return null;
      return ledger && phase === undefined && ended ? 'archived' : 'delivery_unknown';
    });
  }

  /** `cut`: why this command is cut off, or null for one that `claude` turns out to have. */
  private breakPending(sessionId: number, cut: (command: SessionCommand) => Cut | null): void {
    const { turns } = this.deps;
    for (const command of turns.undelivered(sessionId)) {
      if (command.kind === 'interrupt') {
        turns.expire(command.id);
        continue;
      }
      const reason = cut(command);
      if (reason) turns.finish(command.id, 'broken', reason);
      else turns.markReceived(command.id);
    }
  }

  private cutOff(sessionId: number): void {
    for (const turn of this.deps.turns.unfinished(sessionId)) this.deps.turns.finish(turn.commandId, 'broken', 'archived');
  }
}
