import { readEach, unreadableWarner } from '../../../shared/readEach';
import { AgentUnreachableError } from '../../servers/transport/AgentUnreachableError';
import { RunnerUnreachableError } from '../../sessions/host/RunnerLink';
import type { Answer, OpenRequest, PendingRequest, Question } from '../../sessions/requests/PendingRequest';
import { requestRev } from '../../sessions/requests/requestRev';
import type { SessionRequests } from '../../sessions/requests/SessionRequests';
import { SessionError } from '../../sessions/Session';
import type { SessionService } from '../../sessions/SessionService';
import type { SqliteSessionRepository } from '../../sessions/SqliteSessionRepository';
import { itemNumber, SourceRefusal, type AnswerChoice, type AnswerSource, type SourceItem } from '../AnswerSource';

export interface SessionRequestSourceDeps {
  requests: SessionRequests;
  service: Pick<SessionService, 'answer'>;
  sessions: Pick<SqliteSessionRepository, 'find'>;
  warn: (message: string) => void;
}

/** As many characters (code points) of what a permission request is about as the list is given. */
const SUBJECT_MAX = 160;

const headOf = (text: string): string => {
  const chars = Array.from(text);
  return chars.length > SUBJECT_MAX ? `${chars.slice(0, SUBJECT_MAX).join('')}…` : text;
};

/** A question is told by its first header or text; a permission request by the tool. */
function titleOf({ kind, tool, input }: PendingRequest): string {
  const first = kind === 'question' ? (input?.questions as Question[] | undefined)?.[0] : undefined;
  return first ? first.header || first.question : tool;
}

/** Only one question with one choice to make, and nothing to look at beforehand, can be answered from a list. */
function choicesOf({ kind, input }: PendingRequest): AnswerChoice[] {
  const questions = kind === 'question' ? (input?.questions as Question[] | undefined) : undefined;
  if (questions?.length !== 1) return [];
  const [{ multiSelect, options }] = questions;
  // What claude sent is kept as it came.
  if (!Array.isArray(options) || multiSelect || options.some((option) => option.preview !== undefined)) return [];
  return options.map(({ label }, index) => ({
    id: String(index), label, recommended: false, answer: { action: 'answer', answers: [{ selected: [label] }] },
  }));
}

/** A failure as the refusal it is; anything that is none is thrown on. */
function refusalOf(err: unknown): SourceRefusal {
  if (err instanceof SessionError) {
    const gone = err.code === 'session_not_found' || err.code === 'request_not_found';
    return new SourceRefusal(gone ? 'not_found' : err.code, err.message);
  }
  if (err instanceof AgentUnreachableError || err instanceof RunnerUnreachableError) {
    return new SourceRefusal('unreachable', 'The machine of the conversation cannot be reached');
  }
  throw err;
}

/** The questions and permission requests of headless conversations. */
export function sessionRequestSource({ requests, service, sessions, warn }: SessionRequestSourceDeps): AnswerSource<Answer> {
  const unreadable = unreadableWarner('[waiting-items] session request', warn);
  const find = (itemId: string): PendingRequest | null => {
    const id = itemNumber(itemId);
    return id === null ? null : requests.find(id);
  };
  const require = (itemId: string): PendingRequest => {
    const request = find(itemId);
    if (!request) throw new SourceRefusal('not_found', 'No such request');
    return request;
  };
  const subjectOf = (request: PendingRequest, harness: string): { subject?: string } => {
    const subject = requests.subjectOf(request, harness);
    return subject === null ? {} : { subject: headOf(subject) };
  };
  const itemOf = (request: PendingRequest, { taskId, projectId, harness }: Pick<OpenRequest, 'taskId' | 'projectId' | 'harness'>): SourceItem => ({
    source: 'session_request',
    itemId: String(request.id),
    threadId: taskId,
    projectId,
    title: titleOf(request),
    ...subjectOf(request, harness),
    open: request.state === 'open',
    rev: requestRev(request),
    // The hub cannot tell what a tool will do.
    irreversible: request.kind === 'permission',
    createdAt: request.createdAt,
    kind: 'confirm',
    openFirst: request.kind === 'permission',
    choices: choicesOf(request),
    commentable: null,
    sessionId: request.sessionId,
  });

  return {
    list: () => readEach(requests.openAll(unreadable), (request) => itemOf(request, request), unreadable),
    read: (itemId) => {
      const request = find(itemId);
      // A request goes with its conversation, so the conversation is there.
      return request && itemOf(request, sessions.find(request.sessionId)!);
    },
    detail: async (itemId) => {
      const request = find(itemId);
      if (!request) return null;
      const { id, number, title } = sessions.find(request.sessionId)!;
      return { request: requests.one(request.sessionId, request.id), session: { id, number, title } };
    },
    check: (itemId, answer) => {
      const request = require(itemId);
      try {
        requests.check(request.sessionId, request.id, answer);
      } catch (err) {
        throw refusalOf(err);
      }
    },
    answer: async (itemId, { rev, answer, answerId }) => {
      const request = require(itemId);
      try {
        await service.answer(request.sessionId, request.id, answer, { rev, answerId });
      } catch (err) {
        // Written down before what failed (sending it on to claude): it is in.
        if (requests.holds(request.sessionId, request.id, answerId)) return;
        throw refusalOf(err);
      }
    },
  };
}
