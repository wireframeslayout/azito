import { randomUUID } from 'crypto';
import { runGit } from '../git/runGit';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { ThreadConversations } from '../threads/ThreadConversations';
import { addToThread } from './addToThread';
import type { ReadFork } from './forkPoint';
import { conversationHarness } from './harness/conversationHarnesses';
import { SessionError, type Session } from './Session';
import type { SessionDelivery } from './SessionDelivery';
import { assertChatHasIt, assertNoProblem, type SessionRunners } from './SessionRunners';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import { assertTrusted, type StartLocationPolicy } from './StartLocationPolicy';
import { forkOf } from './startMode';

export interface SessionForksDeps {
  sessions: SqliteSessionRepository;
  delivery: SessionDelivery;
  runners: Pick<SessionRunners, 'schedulesOf'>;
  locations: StartLocationPolicy;
  records: ReadFork;
  threads: Pick<ThreadConversations, 'add'>;
  transportFactory: TransportFactory;
  changed(sessionId: number): void;
  warn(message: string): void;
}

export interface ForkRequest {
  /** Made by the sender: the same one makes one conversation. */
  requestId: string;
  /** The reply to fork from. */
  entryUuid: string;
  title: string | null;
  /** Null: the folder of the source. */
  cwd: string | null;
}

/** Making a conversation from a reply of another one. Nothing is started here: the first message does that. */
export class SessionForks {
  constructor(private readonly deps: SessionForksDeps) {}

  create(sourceId: number, request: ForkRequest): Promise<Session> {
    return this.deps.delivery.exclusive(sourceId, async () => {
      const made = this.deps.sessions.findByForkRequest(request.requestId);
      if (made) return this.madeBefore(sourceId, made, request);
      const source = this.requireForkable(sourceId);
      const location = await this.deps.locations.resolve(source.projectId, source.serverName, request.cwd ?? source.cwd);
      assertTrusted(this.deps.sessions, source.projectId, location.server.name, location.root);
      await this.assertFinishedReply(location.server, source, request.entryUuid);
      const place = { threadId: source.taskId, projectId: source.projectId, forStep: false };
      const fork = addToThread(this.deps.threads, place, (threadId) => this.deps.sessions.createFork({
        projectId: source.projectId, taskId: threadId, serverName: location.server.name, cwd: location.cwd,
        harness: source.harness, harnessSessionId: randomUUID(), configDir: source.configDir, model: source.model, effort: source.effort,
        permissionMode: source.permissionMode,
      }, {
        forkedFromSessionId: source.id,
        // `claude` gives a fork what its source has.
        schedulesUnknown: this.deps.runners.schedulesOf(source).schedulesUnknown,
        requestId: request.requestId,
        title: request.title,
        source: {
          harnessSessionId: source.harnessSessionId, configDir: source.configDir, entryUuid: request.entryUuid,
          title: source.title, number: source.number,
        },
      }));
      this.deps.changed(source.id);
      this.deps.changed(fork.id);
      return fork;
    });
  }

  /** What the user is told before forking into another folder. Null: it could not be counted, which stops nothing. */
  async preview(sourceId: number): Promise<{ uncommitted: number | null }> {
    const source = this.require(sourceId);
    try {
      const { server, cwd } = await this.deps.locations.resolve(source.projectId, source.serverName, source.cwd);
      const status = await runGit(this.deps.transportFactory.getTransport(server), cwd, ['status', '--porcelain']);
      if (status.exitCode !== 0) throw new Error(status.stderr || status.stdout);
      return { uncommitted: status.stdout.split('\n').filter((line) => line.trim() !== '').length };
    } catch (err) {
      this.deps.warn(`[sessions] conversation ${sourceId}: its uncommitted changes could not be counted: ${err instanceof Error ? err.message : String(err)}`);
      return { uncommitted: null };
    }
  }

  /** A request sent again gets the conversation it made; one that asks for something else is told which one that is. */
  private async madeBefore(sourceId: number, made: Session, request: ForkRequest): Promise<Session> {
    const fork = made.forkSource!;
    if (made.forkedFromSessionId === sourceId && fork.entryUuid === request.entryUuid && fork.requestedTitle === request.title) {
      const { cwd } = await this.deps.locations.resolve(made.projectId, made.serverName, request.cwd ?? this.require(sourceId).cwd);
      if (cwd === made.cwd) return made;
    }
    throw new SessionError(409, 'id_reused', 'This request ID already made another fork', { sessionId: made.id });
  }

  private require(id: number): Session {
    const session = this.deps.sessions.find(id);
    if (!session) throw new SessionError(404, 'session_not_found', 'No such conversation');
    return session;
  }

  private requireForkable(id: number): Session {
    const session = this.require(id);
    if (session.archivedAt) throw new SessionError(409, 'archived', 'The conversation is archived');
    assertChatHasIt(session);
    assertNoProblem(session);
    conversationHarness(session.harness);
    return session;
  }

  private async assertFinishedReply(server: ServerConfig, source: Session, entryUuid: string): Promise<void> {
    const read = await this.deps.records(server, source, entryUuid);
    if (!read && forkOf(source)) throw new SessionError(409, 'fork_not_started', 'Send a message in this fork before forking it again');
    if (!read || read.at < 0) throw new SessionError(404, 'reply_not_found', 'That reply is not part of the conversation');
    if (read.entries[read.at].turnEnd) return;
    // An agent from before the mark sends it on no reply at all.
    if (server.type === 'agent' && !read.entries.some((entry) => entry.turnEnd)) {
      throw new SessionError(409, 'agent_outdated', `The agent on ${server.name} is too old to fork a conversation: update it`);
    }
    throw new SessionError(409, 'not_a_finished_reply', 'A conversation is forked from a finished reply only');
  }
}
