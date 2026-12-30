import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { actionWithdrawReasonSchema } from '@azito/contract';
import type { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { ThreadError } from '../threads/Thread';
import type { Unreadable } from '../../shared/readEach';
import {
  ActionError, type Action, type ActionAnswer, type ActionContent, type ActionEdit, type ActionOrigin, type NewAction, type OpenAction, type UndeliveredAnswer,
} from './Action';
import { assertAnswerFits, assertContent } from './actionRules';
import type { SqliteActionRepository } from './SqliteActionRepository';

function contentOf({ kind, title, detail, options, recommended, evidence, irreversible, blocks }: Action): ActionContent {
  return { kind, title, detail, options, recommended, evidence, irreversible, blocks };
}

function assertOpen(action: Action): void {
  if (action.state !== 'open') {
    throw new ActionError(409, 'action_not_open', `Action ${action.id} is not open`, { state: action.state });
  }
}

function changedSince(action: Action): ActionError {
  return new ActionError(409, 'action_changed', `Action ${action.id} has changed since it was read`, { action });
}

/** A turn's reason may quote what a program said: only its leading word is kept. */
export function reasonWord(reason: string): string {
  const word = reason.split(':')[0]!;
  return /^[a-z_]+$/.test(word) ? word : 'failed';
}

/** The one way to write actions: every content is checked here, whoever calls. */
export class ActionService {
  constructor(
    private readonly actions: SqliteActionRepository,
    private readonly threads: SqliteThreadRepository,
    /** Called once after an action was made, edited or changed state. */
    private readonly changed: (action: Action) => void,
  ) {}

  /**
   * `created: false`: the `requestId` had already made this action, which is returned as it is now. A conversation is
   * given only its own. `beforeInsert` is called in the transaction of a new one, which it refuses by throwing.
   */
  create(threadId: number, input: NewAction, origin: ActionOrigin, beforeInsert?: () => void): { action: Action; created: boolean } {
    if (!z.uuid().safeParse(input.requestId).success) throw new ActionError(400, 'invalid_action', 'The requestId is not a UUID');
    const requestId = input.requestId.toLowerCase();
    const result = this.actions.transaction(() => {
      const existing = this.actions.findByRequestId(requestId);
      if (existing) {
        if (existing.threadId !== threadId) {
          throw new ActionError(409, 'id_reused', 'This requestId was used in another thread');
        }
        if (origin.sessionId !== null && existing.sessionId !== origin.sessionId) {
          throw new ActionError(409, 'id_reused', 'This requestId is already used');
        }
        return { action: existing, created: false };
      }
      this.assertThreadActive(threadId);
      const { requestId: _requestId, detail = '', options = [], recommended = null, blocks = null, ...required } = input;
      const content = assertContent({ ...required, detail, options, recommended, blocks });
      beforeInsert?.();
      return { action: this.require(this.actions.insert(threadId, requestId, content, origin)), created: true };
    });
    if (result.created) this.changed(result.action);
    return result;
  }

  /** Changes the fields sent. The same content as before writes nothing and keeps `rev`. */
  edit(id: number, { rev, ...fields }: ActionEdit): Action {
    const current = this.require(id);
    assertOpen(current);
    if (current.rev !== rev) throw changedSince(current);
    const content = assertContent({ ...contentOf(current), ...fields, kind: current.kind });
    // As they are kept: a field that is there without a value is no change.
    if (isDeepStrictEqual(JSON.parse(JSON.stringify(content)), contentOf(current))) return current;
    this.actions.edit(id, rev, content);
    return this.announce(id);
  }

  withdraw(id: number, reason: string): Action {
    assertOpen(this.require(id));
    if (!actionWithdrawReasonSchema.safeParse(reason).success) {
      throw new ActionError(400, 'invalid_action', 'A reason of up to 500 characters is required');
    }
    this.actions.withdraw(id, reason);
    return this.announce(id);
  }

  /** Open actions with their projects, oldest first, without those of archived threads. */
  openItems(unreadable: Unreadable): OpenAction[] {
    return this.actions.openItemsWithProject(unreadable);
  }

  list({ threadId, state }: { threadId?: number; state: 'open' | 'closed' }): Action[] {
    return state === 'open' ? this.actions.openItems(threadId) : this.actions.closedItems(threadId);
  }

  find(id: number): Action | null {
    return this.actions.find(id);
  }

  /** `find` for a caller that needs it to be there. */
  require(id: number): Action {
    const action = this.actions.find(id);
    if (!action) throw new ActionError(404, 'action_not_found', `Action ${id} does not exist`);
    return action;
  }

  countOpenOfSession(sessionId: number): number {
    return this.actions.countOpenOfSession(sessionId);
  }

  undelivered(unreadable: Unreadable): UndeliveredAnswer[] {
    return this.actions.undelivered(unreadable);
  }

  answerCommandOf(id: number): string | null {
    return this.actions.answerCommandOf(id);
  }

  /** Called inside the conversation's transaction: nothing is told of it, the message's own outcome is. */
  answerContinued(from: string, to: string): void {
    this.actions.answerContinued(from, to);
  }

  /** Brings the reasons of handed-over answers in line with what became of their messages since. */
  followMessages(): void {
    for (const answer of this.actions.followed()) {
      // Cut off before its turn began: the conversation has not worked on it.
      const cutOff = answer.turnState === 'broken' && answer.turnStartedAt === null;
      if (cutOff) {
        if (answer.deliveredAt !== null && answer.deliveryReason === null && this.actions.markCutOff(answer.id, reasonWord(answer.turnReason!))) this.announce(answer.id);
      } else if (answer.continued && answer.deliveryReason !== null && answer.commandState === 'received') {
        if (this.actions.markArrived(answer.id)) this.announce(answer.id);
      }
    }
  }

  markDelivered(id: number): void {
    if (this.actions.markDelivered(id)) this.announce(id);
  }

  markUndeliverable(id: number, reason: string): void {
    if (this.actions.markUndeliverable(id, reason)) this.announce(id);
  }

  setDeliveryReason(id: number, reason: string): void {
    if (this.actions.setDeliveryReason(id, reason)) this.announce(id);
  }

  /** Only looks at the kind and the options; writes nothing. */
  checkAnswer(action: Action, answer: ActionAnswer): void {
    assertAnswerFits(action, answer);
  }

  /** Takes one answer. The same `answerId` again returns the action without writing. */
  answer(id: number, input: { rev: number; answer: ActionAnswer; answerId: string }): Action {
    const before = this.actions.find(id);
    if (before?.state === 'open' && before.rev === input.rev) this.checkAnswer(before, input.answer);
    if (this.actions.answer(id, input.rev, input.answer, input.answerId)) return this.announce(id);
    const now = this.require(id);
    if (this.actions.answerIdOf(id) === input.answerId) return now;
    assertOpen(now);
    throw changedSince(now);
  }

  private announce(id: number): Action {
    const action = this.require(id);
    this.changed(action);
    return action;
  }

  private assertThreadActive(threadId: number): void {
    const thread = this.threads.find(threadId);
    if (!thread) throw new ThreadError('thread_not_found', `Thread ${threadId} does not exist`);
    if (thread.archivedAt !== null) {
      throw new ThreadError('thread_archived', `Thread ${threadId} is archived; restore the thread first`);
    }
  }
}
