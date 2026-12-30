import { actionAnswerSchema, actionContentSchema } from '@azito/contract';
import { ActionError, type Action, type ActionAnswer, type ActionContent } from './Action';

// Error messages and details name fields only: what was written stays out of them.

/** Nothing in it can be seen: white space, control and format characters, and the letters drawn as nothing. */
function isBlank(value: string): boolean {
  return value.replace(/[\s\p{Cc}\p{Cf}\u115f\u1160\u3164\uffa0]/gu, '') === '';
}

function invalid(message: string, details?: Record<string, unknown>): ActionError {
  return new ActionError(400, 'invalid_action', message, details);
}

function lacksEvidence(evidence: unknown): boolean {
  if (!Array.isArray(evidence) || evidence.length === 0) return true;
  return evidence.some((item: { text?: unknown } | null) => typeof item?.text === 'string' && isBlank(item.text));
}

function assertOptions({ kind, options, recommended }: ActionContent): void {
  if (kind === 'todo') {
    if (options.length > 0 || recommended !== null) throw invalid('A to-do has no options and no recommendation');
    return;
  }
  if (options.length < 2) throw invalid('A confirmation needs 2 to 6 options');
  if (options.some((option) => isBlank(option.id) || isBlank(option.label))) throw invalid('An option id or label is blank');
  const ids = new Set(options.map((option) => option.id));
  if (ids.size !== options.length) throw invalid('Option ids must differ');
  if (recommended !== null && !ids.has(recommended)) throw invalid('The recommendation is not one of the options');
}

/** The content as it is to be written, or an `ActionError`. */
export function assertContent(content: unknown): ActionContent {
  if (lacksEvidence((content as { evidence?: unknown }).evidence)) {
    throw new ActionError(400, 'evidence_required', 'A quote or a reason is required, and none may be blank: add evidence: [{"type":"reason","text":"..."}] or [{"type":"quote","text":"...","source":"..."}]');
  }
  const parsed = actionContentSchema.safeParse(content);
  if (!parsed.success) {
    throw invalid('The content is not valid', { fields: parsed.error.issues.map((issue) => issue.path.join('.')) });
  }
  if (isBlank(parsed.data.title)) throw invalid('The title is blank');
  if (parsed.data.evidence.some((item) => item.type === 'quote' && isBlank(item.source))) throw invalid('A quote has no source');
  assertOptions(parsed.data);
  return parsed.data;
}

/** Whether the answer fits the kind and the options of the action. */
export function assertAnswerFits(action: Action, answer: ActionAnswer): void {
  const fits = action.kind === 'todo'
    ? answer.action === 'done'
    : answer.action === 'comment' || (answer.action === 'choose' && action.options.some((option) => option.id === answer.optionId));
  if (!fits || !actionAnswerSchema.safeParse(answer).success) throw new ActionError(400, 'invalid_answer', 'The answer does not fit this action');
}
