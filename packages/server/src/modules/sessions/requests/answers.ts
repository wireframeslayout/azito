import { denyResponse } from '../../../shared/sessionRunner/harness/HarnessEvents';
import { SessionError } from '../Session';
import type { Answer, PendingRequest, Question } from './PendingRequest';
import { grantsOf, sessionUpdates } from './permissionGrants';

export interface Reply {
  response: Record<string, unknown>;
  /** Newly allowed for the conversation. */
  grants: string[];
}

const invalid = (why: string): SessionError => new SessionError(400, 'invalid_answer', why);

/** One question's choices and text as the one string claude reads (several are joined by commas). */
function answerText(question: Question, given: { selected: string[]; text?: string }): string {
  const offered = new Set(question.options.map((option) => option.label));
  if (given.selected.some((label) => !offered.has(label))) throw invalid(`Not a choice of "${question.question}"`);
  const chosen = [...new Set(given.selected), ...(given.text?.trim() ? [given.text] : [])];
  if (chosen.length === 0) throw invalid(`"${question.question}" has no answer`);
  if (!question.multiSelect && chosen.length > 1) throw invalid(`"${question.question}" takes one answer`);
  return chosen.join(', ');
}

function questionReply(input: Record<string, unknown>, answers: { selected: string[]; text?: string }[]): Reply {
  const questions = input.questions as Question[];
  if (answers.length !== questions.length) throw invalid(`There are ${questions.length} questions`);
  const byQuestion = Object.fromEntries(questions.map((question, i) => [question.question, answerText(question, answers[i])]));
  return { response: { behavior: 'allow', updatedInput: { ...input, answers: byQuestion } }, grants: [] };
}

function allowReply(request: PendingRequest, input: Record<string, unknown>, scope: 'once' | 'session'): Reply {
  if (scope === 'once') return { response: { behavior: 'allow', updatedInput: input }, grants: [] };
  const updates = sessionUpdates(request.suggestions);
  if (updates.length === 0) throw invalid('This request can only be allowed once');
  return { response: { behavior: 'allow', updatedInput: input, updatedPermissions: updates }, grants: grantsOf(updates) };
}

/** Checks an answer against what was asked and turns it into what claude is told. */
export function replyTo(request: PendingRequest, answer: Answer): Reply {
  if (answer.action === 'deny') {
    const fallback = request.kind === 'question' ? 'The user declined to answer.' : 'The user did not allow this.';
    return { response: denyResponse(answer.message?.trim() || fallback), grants: [] };
  }
  const { input } = request;
  if (input === null) throw invalid('What was asked is not known');
  if (answer.action === 'answer') {
    if (request.kind !== 'question') throw invalid('This is a permission request: allow or deny it');
    return questionReply(input, answer.answers);
  }
  if (request.kind !== 'permission') throw invalid('This is a question: answer or decline it');
  return allowReply(request, input, answer.scope);
}
