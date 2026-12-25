import { randomUUID } from 'crypto';
import type { ResourceUnavailable } from '../servers/resources/ResourceGuard';
import { launchSignature } from './claudeArgs';
import { SessionError, type Effort, type PermissionMode, type Session, type SessionTurn } from './Session';
import type { SessionDelivery } from './SessionDelivery';
import type { SessionRunners } from './SessionRunners';
import type { IRunnerHost } from './host/IRunnerHost';
import type { SessionSettings, SqliteSessionRepository } from './SqliteSessionRepository';
import { hashBody, type SqliteTurnRepository } from './SqliteTurnRepository';
import type { StartLocationPolicy } from './StartLocationPolicy';

const TURNS_SHOWN = 100;

export type SessionActivity = 'idle' | 'running' | 'needs_resolution';

export interface SessionView extends Session {
  activity: SessionActivity;
}

export interface CreateSessionInput {
  projectId: number;
  serverName: string;
  cwd: string | null;
  taskId: number | null;
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
}

export interface SendResult {
  turn: SessionTurn;
  /** True when this ID had been accepted before: nothing was sent again. */
  duplicate: boolean;
  resourceCheckSkipped: ResourceUnavailable | null;
}

export interface SessionServiceDeps {
  sessions: SqliteSessionRepository;
  turns: SqliteTurnRepository;
  runners: SessionRunners;
  delivery: SessionDelivery;
  host: IRunnerHost;
  locations: StartLocationPolicy;
  /** The harness's configuration folder on the hub's machine; null: its default. */
  configDir: string | null;
  taskBelongsTo(taskId: number, projectId: number): boolean;
  changed(sessionId: number): void;
}

const continuation = (text: string): string => (
  'The work on my previous message was cut off. Check the conversation and the working tree for what was already done, '
  + `do not repeat it, and carry on. My previous message was:\n\n${text}`
);

export class SessionService {
  constructor(private readonly deps: SessionServiceDeps) {}

  list(filter: { projectId?: number; archived: boolean }): SessionView[] {
    return this.deps.sessions.list(filter).map((session) => this.view(session));
  }

  detail(id: number): { session: SessionView; turns: SessionTurn[] } {
    const session = this.require(id);
    return { session: this.view(session), turns: this.deps.turns.recent(id, TURNS_SHOWN) };
  }

  async create(input: CreateSessionInput): Promise<SessionView> {
    const location = await this.deps.locations.resolve(input.projectId, input.serverName, input.cwd);
    if (input.taskId !== null && !this.deps.taskBelongsTo(input.taskId, input.projectId)) {
      throw new SessionError(400, 'task_of_another_project', 'The task does not belong to this project');
    }
    this.assertTrusted(input.projectId, location.server.name, location.root);
    const session = this.deps.sessions.create({
      ...input,
      serverName: location.server.name,
      cwd: location.cwd,
      harnessSessionId: randomUUID(),
      configDir: this.deps.configDir,
    });
    this.deps.changed(session.id);
    return this.view(session);
  }

  /** The user's answer to "do you trust this folder?". `path` is the folder that was shown. */
  async trust(projectId: number, serverName: string, path: string): Promise<void> {
    const location = await this.deps.locations.resolve(projectId, serverName, null);
    if (location.root !== path) {
      throw new SessionError(409, 'folder_moved', 'The project folder is not the one that was shown', { path: location.root });
    }
    this.deps.sessions.trust(projectId, location.server.name, location.root);
  }

  /** Accepts a message once per ID: written down, then sent. */
  send(sessionId: number, message: { id: string; text: string }): Promise<SendResult> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      const session = this.requireOpen(sessionId);
      const known = this.duplicateOf(sessionId, message);
      if (known) return { turn: known, duplicate: true, resourceCheckSkipped: null };
      if (this.deps.turns.unresolved(sessionId)) {
        throw new SessionError(409, 'needs_resolution', 'A message was cut off: choose whether to continue it first');
      }
      const skipped = await this.assertSendable(session);
      this.record(session, message.id, message.text);
      await this.deps.delivery.deliver(session, message.id);
      return { turn: this.deps.turns.turnOfCommand(message.id)!, duplicate: false, resourceCheckSkipped: skipped };
    });
  }

  /** Stops what the agent is doing now; the conversation and its process stay. */
  interrupt(sessionId: number): Promise<{ interrupted: boolean }> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      const session = this.requireOpen(sessionId);
      if (this.deps.turns.unfinished(sessionId).length === 0) return { interrupted: false };
      const runner = await this.deps.runners.attach(session);
      if (!runner) throw new SessionError(409, 'runner_unreachable', 'The process of this conversation does not answer');
      const id = randomUUID();
      this.deps.turns.record({ id, sessionId, generation: session.generation, kind: 'interrupt', body: null });
      this.deps.turns.markSent(id);
      const receipt = await runner.link.command({ id, kind: 'interrupt' });
      this.deps.turns.markReceived(id);
      return { interrupted: receipt.outcome === 'delivered' };
    });
  }

  /** Settings take effect at the next start of `claude`: an idle one is ended now, a working one before the next message. */
  update(sessionId: number, change: Partial<SessionSettings>): Promise<SessionView> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      const session = this.requireOpen(sessionId);
      const settings: SessionSettings = {
        title: change.title === undefined ? session.title : change.title,
        model: change.model === undefined ? session.model : change.model,
        effort: change.effort === undefined ? session.effort : change.effort,
        permissionMode: change.permissionMode ?? session.permissionMode,
      };
      this.deps.sessions.update(sessionId, settings);
      const updated = this.require(sessionId);
      const runner = this.deps.runners.get(sessionId);
      const stale = runner !== null && runner.launchSignature !== launchSignature(updated);
      if (stale && this.deps.turns.unfinished(sessionId).length === 0) await this.deps.runners.retire(sessionId);
      this.deps.changed(sessionId);
      return this.view(updated);
    });
  }

  archive(sessionId: number): Promise<void> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      const session = this.requireOpen(sessionId);
      if (this.deps.turns.unfinished(sessionId).length > 0) throw new SessionError(409, 'busy', 'Stop the conversation before archiving it');
      await this.deps.runners.attach(session);
      await this.deps.runners.retire(sessionId);
      this.deps.host.remove(sessionId);
      this.deps.sessions.archive(sessionId);
      this.deps.changed(sessionId);
    });
  }

  /** The user's choice for a broken turn: go on with it (a new message that says so), or leave it. */
  resolve(sessionId: number, turnId: number, choice: { action: 'continue'; id: string } | { action: 'end' }): Promise<{ turn: SessionTurn | null }> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      const session = this.requireOpen(sessionId);
      const turn = this.deps.turns.turn(sessionId, turnId);
      if (!turn) throw new SessionError(404, 'turn_not_found', 'No such turn');
      if (turn.state !== 'broken' || turn.resolution !== null) throw new SessionError(409, 'not_broken', 'There is nothing to decide about this turn');
      if (choice.action === 'end') {
        this.deps.turns.resolve(turnId, 'ended');
        this.deps.changed(sessionId);
        return { turn: null };
      }
      const text = this.deps.turns.command(turn.commandId)!.body!;
      if (this.deps.turns.command(choice.id)) throw new SessionError(409, 'id_reused', 'This message ID was used before');
      await this.assertSendable(session);
      this.deps.turns.transaction(() => {
        this.deps.turns.resolve(turnId, 'continued');
        this.record(session, choice.id, continuation(text));
      });
      await this.deps.delivery.deliver(session, choice.id);
      return { turn: this.deps.turns.turnOfCommand(choice.id) };
    });
  }

  private record(session: Session, id: string, text: string): void {
    this.deps.turns.record({ id, sessionId: session.id, generation: session.generation, kind: 'user', body: text });
    this.deps.sessions.touch(session.id);
    this.deps.changed(session.id);
  }

  private duplicateOf(sessionId: number, message: { id: string; text: string }): SessionTurn | null {
    const command = this.deps.turns.command(message.id);
    if (!command) return null;
    if (command.sessionId !== sessionId || command.bodyHash !== hashBody(message.text)) {
      throw new SessionError(409, 'id_reused', 'This message ID was used for another message');
    }
    return this.deps.turns.turnOfCommand(message.id);
  }

  /** Refuses before anything is written down, so that the sender still has the message. */
  private async assertSendable(session: Session): Promise<ResourceUnavailable | null> {
    const runner = await this.deps.runners.attach(session);
    if (runner && runner.launchSignature === launchSignature(session)) return null;
    if (runner && this.deps.turns.unfinished(session.id).length > 0) {
      throw new SessionError(409, 'settings_pending', 'The settings changed: send after the agent has finished');
    }
    if (runner) await this.deps.runners.retire(session.id);
    return (await this.deps.runners.assertMayStart(session)).skipped;
  }

  private assertTrusted(projectId: number, serverName: string, root: string): void {
    if (this.deps.sessions.isTrusted(projectId, serverName, root)) return;
    throw new SessionError(409, 'trust_required', 'The project folder has not been trusted yet', { path: root });
  }

  private require(id: number): Session {
    const session = this.deps.sessions.find(id);
    if (!session) throw new SessionError(404, 'session_not_found', 'No such conversation');
    return session;
  }

  private requireOpen(id: number): Session {
    const session = this.require(id);
    if (session.archivedAt) throw new SessionError(409, 'archived', 'The conversation is archived');
    return session;
  }

  private view(session: Session): SessionView {
    const activity: SessionActivity = this.deps.turns.unresolved(session.id) ? 'needs_resolution'
      : this.deps.turns.unfinished(session.id).length > 0 ? 'running' : 'idle';
    return { ...session, activity };
  }
}
