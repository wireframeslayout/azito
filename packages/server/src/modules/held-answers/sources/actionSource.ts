import { readEach, unreadableWarner } from '../../../shared/readEach';
import { ActionError, type Action, type ActionAnswer } from '../../actions/Action';
import type { ActionService } from '../../actions/ActionService';
import type { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { itemNumber, SourceRefusal, type AnswerChoice, type AnswerSource, type SourceItem } from '../AnswerSource';

export interface ActionSourceDeps {
  actions: Pick<ActionService, 'openItems' | 'find' | 'checkAnswer' | 'answer'>;
  threads: Pick<SqliteThreadRepository, 'find'>;
  warn: (message: string) => void;
}

const CODES: Record<string, string> = { action_changed: 'changed', action_not_found: 'not_found' };

/** An action that is not open was either withdrawn or answered first. */
function codeOf({ code, details }: ActionError): string {
  if (code === 'action_not_open') return details.state === 'withdrawn' ? 'withdrawn' : 'already_answered';
  return CODES[code] ?? code;
}

function refusalOf(err: unknown): SourceRefusal {
  if (!(err instanceof ActionError)) throw err;
  return new SourceRefusal(codeOf(err), err.message);
}

/** A to-do is only ever done; a confirmation offers its options, the recommended one first. */
function choicesOf({ kind, options, recommended }: Action): AnswerChoice[] {
  if (kind === 'todo') return [{ id: 'done', label: '済み', labelKey: 'done', recommended: false, answer: { action: 'done' } }];
  return [...options]
    .sort((a, b) => Number(b.id === recommended) - Number(a.id === recommended))
    .map(({ id, label }) => ({ id, label, recommended: id === recommended, answer: { action: 'choose', optionId: id } }));
}

/** The ledger of confirmations and to-dos. */
export function actionSource({ actions, threads, warn }: ActionSourceDeps): AnswerSource<ActionAnswer> {
  const unreadable = unreadableWarner('[waiting-items] action', warn);
  const find = (itemId: string): Action | null => {
    const id = itemNumber(itemId);
    return id === null ? null : actions.find(id);
  };
  const require = (itemId: string): Action => {
    const action = find(itemId);
    if (!action) throw new SourceRefusal('not_found', 'No such action');
    return action;
  };
  const itemOf = (action: Action, projectId: number | null): SourceItem => ({
    source: 'action',
    itemId: String(action.id),
    threadId: action.threadId,
    projectId,
    title: action.title,
    open: action.state === 'open',
    rev: String(action.rev),
    irreversible: action.irreversible,
    createdAt: action.createdAt,
    kind: action.kind,
    openFirst: action.irreversible,
    choices: choicesOf(action),
    commentable: action.kind === 'todo' ? 'with_choice' : 'alone',
    sessionId: action.sessionId,
  });

  return {
    list: () => readEach(actions.openItems(unreadable), (action) => itemOf(action, action.projectId), unreadable),
    read: (itemId) => {
      const action = find(itemId);
      // An action goes with its thread, so the thread is there.
      return action && itemOf(action, threads.find(action.threadId)!.projectId);
    },
    detail: async (itemId) => find(itemId),
    check: (itemId, answer) => {
      const action = require(itemId);
      try {
        actions.checkAnswer(action, answer);
      } catch (err) {
        throw refusalOf(err);
      }
    },
    answer: async (itemId, { rev, answer, answerId }) => {
      const { id } = require(itemId);
      const give = () => actions.answer(id, { rev: Number(rev), answer, answerId });
      try {
        give();
      } catch {
        // What failed may have come after the write (telling of it): the same ID again succeeds when it is in.
        try {
          give();
        } catch (err) {
          throw refusalOf(err);
        }
      }
    },
  };
}
