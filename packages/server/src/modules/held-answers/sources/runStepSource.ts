import type { z } from 'zod';
import type { runStepAnswerSchema } from '@azito/contract';
import { approval, canRecheck } from '../../workflows/steps/approval';
import { StepRequestOutdatedError } from '../../workflows/steps/errors';
import type { StepRunner } from '../../workflows/steps/StepRunner';
import type { WaitingStep, WaitingSteps } from '../../workflows/steps/waitingSteps';
import { itemNumber, SourceRefusal, type AnswerSource, type SourceItem } from '../AnswerSource';

export type RunStepAnswer = z.infer<typeof runStepAnswerSchema>;

export interface RunStepSourceDeps {
  waiting: WaitingSteps;
  runner: Pick<StepRunner, 'decide' | 'takeAnswer' | 'stop'>;
}

const TITLE_MAX = 100;

const firstLine = (text: string): string => [...text.trim().split(/\r?\n/)[0]].slice(0, TITLE_MAX).join('');

function itemOf(entry: WaitingStep): SourceItem {
  const asked = entry.type === 'question';
  return {
    source: 'run_step',
    itemId: String(entry.rowId),
    threadId: entry.taskId,
    projectId: entry.projectId,
    ...(asked ? { title: firstLine(entry.question!.text) } : { title: entry.label, titleKey: 'step' as const }),
    open: entry.type !== 'closed',
    rev: entry.rev,
    irreversible: false,
    createdAt: entry.createdAt,
    kind: 'confirm',
    openFirst: !asked,
    choices: [],
    commentable: null,
    sessionId: entry.sessionId,
  };
}

const mismatch = (): SourceRefusal => new SourceRefusal('snapshot_mismatch', 'The run cannot be moved on: stop it and start again');

/** The confirmations and questions of the workflow runs. A permission request is its conversation's (`session_request`). */
export function runStepSource({ waiting, runner }: RunStepSourceDeps): AnswerSource<RunStepAnswer> {
  const find = (itemId: string): WaitingStep | null => {
    const id = itemNumber(itemId);
    return id === null ? null : waiting.find(id);
  };
  const require = (itemId: string): WaitingStep => {
    const entry = find(itemId);
    if (!entry) throw new SourceRefusal('not_found', 'No such step');
    return entry;
  };
  /** Why something that was shown is not taken, from how it stands now. */
  const outdated = (itemId: string): SourceRefusal => {
    const { type } = require(itemId);
    if (type === 'closed') return new SourceRefusal('already_answered', 'It does not wait for an answer any more');
    return type === 'held' ? mismatch() : new SourceRefusal('changed', 'It has changed since it was read');
  };
  const refusalOf = (itemId: string, err: unknown): unknown => {
    if (!(err instanceof StepRequestOutdatedError)) return err;
    if (err.code === 'confirm_outdated' || err.code === 'answer_outdated') return outdated(itemId);
    return new SourceRefusal(err.code, err.message);
  };

  return {
    list: () => waiting.list().map(itemOf),
    read: (itemId) => {
      const entry = find(itemId);
      return entry && itemOf(entry);
    },
    detail: async (itemId) => {
      const entry = find(itemId);
      return entry && waiting.detail(entry);
    },
    check: (itemId, answer) => {
      const entry = require(itemId);
      if (entry.type === 'held') throw mismatch();
      if (entry.type === 'closed') throw outdated(itemId);
      if ((answer.action === 'answer') !== (entry.type === 'question')) {
        throw new SourceRefusal('answer_mismatch', 'A question is answered with text, a confirmation is approved or sent back');
      }
      if ((answer.action === 'recheck' || answer.action === 'stop') && !canRecheck(entry.step!, entry.rows)) {
        throw new SourceRefusal('answer_mismatch', 'This confirmation is approved or sent back');
      }
      if (answer.action !== 'approve') return;
      try {
        approval(entry.step!, entry.rows, answer.choice);
      } catch (err) {
        throw refusalOf(itemId, err);
      }
    },
    answer: async (itemId, { rev, answer, answerId }) => {
      const entry = require(itemId);
      try {
        if (answer.action === 'answer') {
          // Not the question that was shown: the one answered last, which the runner takes only as the same answer again.
          const questionId = entry.type === 'question' && entry.rev === rev ? entry.question!.questionId : entry.rows[0].answeredQuestionId;
          if (questionId === null) throw outdated(itemId);
          return await runner.takeAnswer(entry.rowId, { questionId, rev }, answer.text, answerId);
        }
        if (answer.action === 'stop') {
          if (entry.type !== 'confirm' || entry.rev !== rev) throw outdated(itemId);
          await runner.stop({ taskId: entry.taskId, runId: entry.runId });
          return;
        }
        const rowIds = entry.type === 'confirm' ? entry.rows.map((row) => row.id) : [];
        const target = { stepId: entry.stepId, attempt: entry.attempt, rowIds, rev };
        const decision = answer.action === 'approve'
          ? { type: 'approve' as const, choice: answer.choice }
          : answer.action === 'reject'
            ? { type: 'reject' as const, comment: answer.comment }
            : { type: 'recheck' as const };
        await runner.decide({ taskId: entry.taskId, runId: entry.runId }, target, decision, answerId);
      } catch (err) {
        throw refusalOf(itemId, err);
      }
    },
  };
}
