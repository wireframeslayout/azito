import type { HarnessEvent } from '../../../shared/sessionRunner/harness/HarnessEvents';
import type { HarnessRequests } from '../harness/ConversationHarness';
import { conversationHarness, findConversationHarness } from '../harness/conversationHarnesses';
import { SessionError } from '../Session';
import type { Unreadable } from '../../../shared/readEach';
import type { Answer, OpenRequest, PendingRequest, RequestView } from './PendingRequest';
import { requestRev } from './requestRev';
import type { SqliteRequestRepository } from './SqliteRequestRepository';

const SHOWN = 50;

export interface AskedBy {
  sessionId: number;
  turnId: number | null;
  generation: number;
  runnerInstance: number;
}

export type Asked = Extract<HarnessEvent, { kind: 'request' }>;

/** An answer that was held: its ID, and what was asked as it was read. */
export interface HeldReply {
  answerId: string;
  rev: string;
}

export interface Response {
  requestId: string;
  response: Record<string, unknown>;
}

/** `rules`: null for a harness this version does not have; nothing is offered of its suggestions then. */
function view(request: PendingRequest, rules: HarnessRequests | null): RequestView {
  const { id, turnId, kind, tool, input, state, reason, createdAt, answeredAt, suggestions } = request;
  const allowance = kind === 'permission' && rules ? rules.allowance(suggestions) : null;
  const canAllowForSession = allowance?.canAllow ?? false;
  return { id, turnId, kind, tool, input, state, reason, canAllowForSession, sessionAllowance: allowance?.items ?? null, createdAt, answeredAt };
}

/**
 * The questions and permission requests of the agent. A request is written down when it arrives; an answer is written down
 * before it is sent, taken once, and sent again until the runner says claude has it.
 */
export class SessionRequests {
  constructor(private readonly repo: SqliteRequestRepository, private readonly harnessOf: (sessionId: number) => string) {}

  /** A question or a permission request. One already allowed for the conversation is answered at once. */
  receive(asked: AskedBy, { requestId, requestKind: kind, tool, input, suggestions }: Asked): void {
    const row = this.repo.add({ ...asked, requestId, kind, tool, input, suggestions });
    if (kind === 'permission' && row.state === 'open' && row.input !== null) this.allowIfGranted(row, row.input);
  }

  delivered(sessionId: number, requestId: string): boolean {
    const row = this.repo.byRequestId(sessionId, requestId);
    return row !== null && this.repo.close(row.id, 'delivered', null);
  }

  expire(sessionId: number, requestId: string, reason: string): boolean {
    const row = this.repo.byRequestId(sessionId, requestId);
    return row !== null && this.repo.close(row.id, 'expired', reason);
  }

  /** The process that asked is gone: nothing can be told any more. */
  expireAll(sessionId: number, reason: string): boolean {
    return this.repo.waiting(sessionId).filter((row) => this.repo.close(row.id, 'expired', reason)).length > 0;
  }

  /**
   * The runner is gone. Its ledger says what it did with an answer: one it wrote to claude arrived; one it only began to
   * write may or may not have.
   */
  settle(sessionId: number, phaseOf: (requestId: string) => 'none' | 'accepted' | 'delivered'): boolean {
    let changed = false;
    for (const row of this.repo.waiting(sessionId)) {
      const phase = phaseOf(row.requestId);
      const closed = phase === 'delivered'
        ? this.repo.close(row.id, 'delivered', null)
        : this.repo.close(row.id, 'expired', phase === 'accepted' ? 'delivery_unknown' : 'runner_lost');
      changed = closed || changed;
    }
    return changed;
  }

  /** Writes the user's answer down. The first one wins; later ones are told what became of the request. */
  answer(sessionId: number, id: number, answer: Answer, held: HeldReply | null): void {
    const row = this.requireOpen(sessionId, id);
    if (held && requestRev(row) !== held.rev) throw new SessionError(409, 'changed', 'The request has changed since it was read');
    const { response, grants } = conversationHarness(this.harnessOf(sessionId)).requests.replyTo(row, answer);
    if (!this.repo.answer(id, response, held?.answerId ?? null)) this.assertOpen(this.repo.find(sessionId, id)!);
    if (grants.length > 0) this.repo.grant(sessionId, grants);
  }

  /** Whether the answer could be given now. Writes nothing. */
  check(sessionId: number, id: number, answer: Answer): void {
    conversationHarness(this.harnessOf(sessionId)).requests.replyTo(this.requireOpen(sessionId, id), answer);
  }

  /** Whether the request was answered with the held answer of this ID. */
  holds(sessionId: number, id: number, answerId: string): boolean {
    return this.repo.answeredWith(id, sessionId, answerId);
  }

  /** What a permission request is about, told beside the tool's name; null for a question, or when nothing says it. */
  subjectOf({ kind, input }: PendingRequest, harness: string): string | null {
    return kind === 'permission' && input ? findConversationHarness(harness)?.requests.subjectOf(input) ?? null : null;
  }

  find(id: number): PendingRequest | null {
    return this.repo.findById(id);
  }

  /** What waits for the user in any conversation, oldest first. */
  openAll(unreadable: Unreadable): OpenRequest[] {
    return this.repo.openAll(unreadable);
  }

  /** The answers claude does not have yet. */
  unsent(sessionId: number): Response[] {
    return this.repo.waiting(sessionId).flatMap((row) => (row.response ? [{ requestId: row.requestId, response: row.response }] : []));
  }

  /** The requests that just started waiting for the user. */
  takeUnannounced(sessionId: number): RequestView[] {
    const rules = this.rulesShownFor(sessionId);
    return this.repo.takeUnannounced(sessionId).map((row) => view(row, rules));
  }

  isWaitingForUser(sessionId: number): boolean {
    return this.repo.waiting(sessionId).some((row) => row.state === 'open');
  }

  waitingForUserOf(sessionIds: number[]): Set<number> { return this.repo.waitingForUserOf(sessionIds); }

  /** Waiting for the user, or for an answer to reach claude. */
  hasWaiting(sessionId: number): boolean {
    return this.repo.waiting(sessionId).length > 0;
  }

  one(sessionId: number, id: number): RequestView {
    return view(this.repo.find(sessionId, id)!, this.rulesShownFor(sessionId));
  }

  list(sessionId: number): RequestView[] {
    const rules = this.rulesShownFor(sessionId);
    return this.repo.list(sessionId, SHOWN).map((row) => view(row, rules));
  }

  /** An answer with rules for the conversation is about to be given to that start of the runner. */
  told(sessionId: number, launch: string): void {
    this.repo.told(sessionId, launch);
  }

  /** A `claude` told a rule before a `/clear` still allows by it: it has to be started again. */
  holdsEarlierRules(sessionId: number, launch: string): boolean {
    return this.repo.holdsEarlierRules(sessionId, launch);
  }

  forgetLaunches(sessionId: number): void {
    this.repo.forgetLaunches(sessionId);
  }

  private requireOpen(sessionId: number, id: number): PendingRequest {
    const row = this.repo.find(sessionId, id);
    if (!row) throw new SessionError(404, 'request_not_found', 'No such request');
    this.assertOpen(row);
    return row;
  }

  private assertOpen(row: PendingRequest): void {
    if (row.state === 'open') return;
    if (row.state === 'expired') throw new SessionError(409, 'request_expired', 'This request has expired', { reason: row.reason });
    throw new SessionError(409, 'already_answered', 'This request has already been answered');
  }

  private allowIfGranted(row: PendingRequest, input: Record<string, unknown>): void {
    const rules = conversationHarness(this.harnessOf(row.sessionId)).requests;
    const response = rules.allowedBefore(row, input, this.repo.grants(row.sessionId));
    if (response) this.repo.answer(row.id, response, null);
  }

  private rulesShownFor(sessionId: number): HarnessRequests | null {
    return findConversationHarness(this.harnessOf(sessionId))?.requests ?? null;
  }
}
