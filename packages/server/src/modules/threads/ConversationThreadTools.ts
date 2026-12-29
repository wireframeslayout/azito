// What the agent of a conversation may add to the thread it is in. The thread, the project and the server come from the
// conversation's row, read again at every write, never from an argument.
import { randomUUID } from 'node:crypto';
import { contract } from '@azito/contract';
import type { NewAction, Action } from '../actions/Action';
import type { ActionService } from '../actions/ActionService';
import type { NotificationBus } from '../notifications/NotificationBus';
import type { Session } from '../sessions/Session';
import type { ThreadNoteService } from './notes/ThreadNoteService';
import { ThreadNoteError } from './notes/ThreadNote';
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
  threads: SqliteThreadRepository;
  archive: Pick<ThreadArchiveService, 'underParent'>;
  actions: ActionService;
  references: SqliteThreadReferenceRepository;
  notes: ThreadNoteService;
  notificationBus: NotificationBus;
}

interface Place {
  session: Session;
  threadId: number;
}

export class ConversationThreadTools {
  constructor(private readonly deps: ConversationThreadToolsDeps) {}

  /** A workflow step asks with `step_report`: an answer would otherwise arrive as another message in the middle of it. */
  isOffered(sessionId: number): boolean {
    return this.deps.findSession(sessionId)?.forStep === false;
  }

  act(caller: ConversationCaller, { id, ...input }: ConversationActionInput): { id: string; state: Action['state']; answer: Action['answer']; note?: string } {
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
    return this.write(caller, ({ session, threadId }) => {
      const body = contract['POST /api/threads/:id/references'].body.safeParse(conversationReferenceBody(input, session));
      if (!body.success) throw new ThreadReferenceError('invalid_target', 'The target or the title is not valid');
      const { reference, created, changed } = this.deps.references.add(threadId, body.data, { kind: 'session', sessionId: session.id });
      if (changed) this.deps.notificationBus.emit({ type: 'thread-references:updated', payload: { threadId } });
      return { referenceId: reference.id, created };
    });
  }

  /** Without `body` it only reads. A version that is no longer the current one writes nothing and returns the current note. */
  updateNote(caller: ConversationCaller, { body, baseVersion }: { body?: string; baseVersion?: number }): { version: number; body: string; written?: false; reason?: 'note_changed' } {
    return this.write(caller, ({ session, threadId }) => {
      if (body === undefined) {
        const note = this.deps.notes.find(threadId);
        return { version: note.version, body: note.body };
      }
      if (baseVersion === undefined) {
        throw new ThreadToolError('base_version_required', 'Read the note first (leave out body) and give its version as baseVersion');
      }
      try {
        const note = this.deps.notes.write(threadId, { body, baseVersion }, { kind: 'session', sessionId: session.id });
        return { version: note.version, body: note.body };
      } catch (err) {
        if (!(err instanceof ThreadNoteError) || !err.note) throw err;
        return { written: false, reason: 'note_changed', version: err.note.version, body: err.note.body };
      }
    });
  }

  /** An active subthread of the same title is returned instead, so that a call made again adds no second one. */
  async createSubthread(caller: ConversationCaller, title: string, movedBefore = false): Promise<{ thread: string; created: boolean }> {
    const parentId = this.placeOf(caller).threadId;
    const made = await this.deps.archive.underParent(parentId, () => {
      const { session, threadId } = this.placeOf(caller);
      if (threadId !== parentId) return null;
      const active = this.deps.threads.list({ parentId, archived: false });
      const same = active.find((child) => child.title.trim() === title);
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
