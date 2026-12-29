// What the agent of a conversation may add to the thread it is in. The thread, the project and the server come from the
// conversation's row, read again at every write, never from an argument.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { contract } from '@azito/contract';
import type { NewAction, Action } from '../actions/Action';
import type { ActionService } from '../actions/ActionService';
import type { NotificationBus } from '../notifications/NotificationBus';
import type { IServerRepository } from '../servers/Server';
import type { Session } from '../sessions/Session';
import type { ThreadNoteService } from './notes/ThreadNoteService';
import { isPlainLine, isPlainText } from './conversationText';
import { conversationReferenceBody, type ConversationReference } from './references/conversationTarget';
import type { SqliteThreadReferenceRepository } from './references/SqliteThreadReferenceRepository';
import { ThreadReferenceError } from './references/ThreadReference';
import type { SqliteThreadRepository } from './SqliteThreadRepository';
import { ThreadError } from './Thread';
import type { ThreadArchiveService } from './ThreadArchiveService';

export const OPEN_ACTION_LIMIT = 30;
export const SUBTHREAD_LIMIT = 50;

const ANSWER_NOTE = 'The answer arrives as your next message. If there is nothing else you can do, end your reply. '
  + 'Calling again with the same id returns the current state and answer.';

export type ThreadToolErrorCode =
  | 'key_revoked'
  | 'conversation_not_found'
  | 'conversation_archived'
  | 'step_conversation'
  | 'conversation_without_thread'
  | 'server_not_found'
  | 'hidden_characters'
  | 'same_option'
  | 'open_limit'
  | 'base_version_required'
  | 'subthread_limit'
  | 'thread_changed';

export class ThreadToolError extends Error {
  constructor(readonly code: ThreadToolErrorCode, message: string) {
    super(message);
    this.name = 'ThreadToolError';
  }
}

/** The conversation that calls, and whether its key is still good. */
export interface ConversationCaller {
  sessionId: number;
  isCurrent(): boolean;
}

export type ConversationActionInput = Omit<NewAction, 'requestId'> & { id?: string };

export interface ConversationThreadToolsDeps {
  findSession(sessionId: number): Session | null;
  servers: Pick<IServerRepository, 'findByName'>;
  threads: SqliteThreadRepository;
  archive: Pick<ThreadArchiveService, 'underParent'>;
  actions: ActionService;
  references: SqliteThreadReferenceRepository;
  notes: ThreadNoteService;
  notificationBus: NotificationBus;
}

export interface NoteAnswer {
  version: string;
  /** Not there after a write. */
  body?: string;
  written?: false;
  reason?: 'note_changed';
}

interface Place {
  session: Session;
  threadId: number;
}

function assertShown(field: string, text: string, allowed: (text: string) => boolean): void {
  if (!allowed(text)) throw new ThreadToolError('hidden_characters', `${field} has control or text-direction characters that are not allowed`);
}

function assertAction({ title, detail, blocks, options = [], evidence = [] }: Omit<ConversationActionInput, 'id'>): void {
  assertShown('title', title, isPlainLine);
  for (const [field, text] of [['detail', detail], ['blocks', blocks]] as const) {
    if (text) assertShown(field, text, isPlainText);
  }
  for (const option of options) {
    for (const text of [option.id, option.label, option.description ?? '']) assertShown('options', text, isPlainLine);
  }
  if (new Set(options.map((option) => option.label.trim())).size !== options.length) {
    throw new ThreadToolError('same_option', 'Two options read the same');
  }
  for (const item of evidence) {
    assertShown('evidence.text', item.text, isPlainText);
    if (item.type !== 'quote') continue;
    assertShown('evidence.source', item.source, isPlainLine);
    if (item.url) assertShown('evidence.url', item.url, isPlainLine);
  }
}

export class ConversationThreadTools {
  /** Of this process: after a restart a mark given before is answered with `note_changed` and the current one. */
  private readonly markKey = randomBytes(32);

  constructor(private readonly deps: ConversationThreadToolsDeps) {}

  /** A workflow step asks with `step_report`: an answer would otherwise arrive as another message in the middle of it. */
  isOffered(sessionId: number): boolean {
    return this.deps.findSession(sessionId)?.forStep === false;
  }

  act(caller: ConversationCaller, { id, ...input }: ConversationActionInput): { id: string; state: Action['state']; answer: Action['answer']; note?: string } {
    assertAction(input);
    const { action } = this.write(caller, ({ session, threadId }) => this.deps.actions.create(
      threadId,
      { ...input, requestId: id ?? randomUUID() },
      { sessionId: session.id, runId: null },
      () => {
        if (this.deps.actions.countOpenOfSession(session.id) >= OPEN_ACTION_LIMIT) {
          throw new ThreadToolError('open_limit', `This conversation has ${OPEN_ACTION_LIMIT} open confirmations and to-dos: wait for answers`);
        }
      },
    ));
    const { requestId, state, answer } = action;
    return { id: requestId, state, answer, ...(state === 'open' && { note: ANSWER_NOTE }) };
  }

  addReference(caller: ConversationCaller, input: ConversationReference): { referenceId: number; created: boolean } {
    if (input.title !== undefined) assertShown('title', input.title, isPlainLine);
    return this.write(caller, ({ session, threadId }) => {
      const server = this.deps.servers.findByName(session.serverName);
      if (!server) throw new ThreadToolError('server_not_found', 'The server of this conversation is gone');
      // No recorded OS is a Unix agent's (`ServerConfig.hostProfile`).
      const platform = server.hostProfile?.platform ?? 'linux';
      const body = contract['POST /api/threads/:id/references'].body.safeParse(conversationReferenceBody(input, { projectId: session.projectId, serverName: session.serverName, platform }));
      if (!body.success) throw new ThreadReferenceError('invalid_target', 'The target or the title is not valid');
      const { reference, created, changed } = this.deps.references.add(threadId, body.data, { kind: 'session', sessionId: session.id });
      if (changed) this.deps.notificationBus.emit({ type: 'thread-references:updated', payload: { threadId } });
      return { referenceId: reference.id, created };
    });
  }

  /**
   * Without `body` it only reads. `version` is a mark of this thread's note as it is now, and nothing else: a write with
   * the mark of another thread or of an earlier note writes nothing and returns the current note.
   */
  updateNote(caller: ConversationCaller, { body, baseVersion }: { body?: string; baseVersion?: string }): NoteAnswer {
    return this.write(caller, ({ session, threadId }) => {
      const current = this.deps.notes.find(threadId);
      const mark = this.markOf(threadId, current);
      if (body === undefined) return { version: mark, body: current.body };
      if (baseVersion === undefined) {
        throw new ThreadToolError('base_version_required', 'Read the note first (leave out body) and give its version as baseVersion');
      }
      if (baseVersion !== mark) return { written: false, reason: 'note_changed', version: mark, body: current.body };
      const note = this.deps.notes.write(threadId, { body, baseVersion: current.version }, { kind: 'session', sessionId: session.id });
      return { version: this.markOf(threadId, note) };
    });
  }

  /** An active subthread of the same title and project is returned instead, so that a call made again adds no second one. */
  async createSubthread(caller: ConversationCaller, title: string, movedBefore = false): Promise<{ thread: string; created: boolean }> {
    assertShown('title', title, isPlainLine);
    const parentId = this.placeOf(caller).threadId;
    const made = await this.deps.archive.underParent(parentId, () => {
      const { session, threadId } = this.placeOf(caller);
      if (threadId !== parentId) return null;
      const active = this.deps.threads.list({ parentId, archived: false });
      const same = active.find((child) => child.projectId === session.projectId && child.title.trim() === title);
      if (same) return { id: same.id, created: false };
      if (active.length >= SUBTHREAD_LIMIT) {
        throw new ThreadToolError('subthread_limit', `This thread has ${SUBTHREAD_LIMIT} subthreads that are not archived`);
      }
      return { id: this.deps.threads.create({ title, projectId: session.projectId, parentId }).id, created: true };
    });
    if (!made) {
      if (movedBefore) throw new ThreadToolError('thread_changed', 'This conversation moved to another thread: call again');
      return this.createSubthread(caller, title, true);
    }
    if (made.created) {
      for (const threadId of [parentId, made.id]) this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId } });
    }
    return { thread: `#${made.id}`, created: made.created };
  }

  private markOf(threadId: number, { version, body }: { version: number; body: string }): string {
    return createHmac('sha256', this.markKey).update(JSON.stringify([threadId, version, body])).digest('hex').slice(0, 32);
  }

  /** The checks and the write in one transaction, with no `await` between them. */
  private write<T>(caller: ConversationCaller, work: (place: Place) => T): T {
    return this.deps.threads.transaction(() => work(this.placeOf(caller)));
  }

  private placeOf({ sessionId, isCurrent }: ConversationCaller): Place {
    if (!isCurrent()) throw new ThreadToolError('key_revoked', 'The key of this conversation is no longer good');
    const session = this.deps.findSession(sessionId);
    if (!session) throw new ThreadToolError('conversation_not_found', 'This conversation is gone');
    if (session.archivedAt !== null) throw new ThreadToolError('conversation_archived', 'This conversation is archived');
    if (session.forStep) throw new ThreadToolError('step_conversation', 'A workflow step asks with step_report');
    if (session.taskId === null) throw new ThreadToolError('conversation_without_thread', 'This conversation is in no thread');
    const thread = this.deps.threads.find(session.taskId);
    if (!thread) throw new ThreadError('thread_not_found', 'The thread of this conversation does not exist');
    if (thread.archivedAt !== null) throw new ThreadError('thread_archived', 'The thread of this conversation is archived');
    return { session, threadId: thread.id };
  }
}
