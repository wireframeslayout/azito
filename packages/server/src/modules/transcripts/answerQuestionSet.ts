import type { FastifyReply } from 'fastify';
import { asPaneHandle } from '@azito/shared';
import type { AnswerQuestionDeps } from './answerQuestion';
import { pendingQuestionView } from './pendingQuestionView';
import type { SequenceResult } from './answerSequence';

export interface AnswerSetRequest {
  windowId: number;
  paneId: string;
  /** The question's ID: which questions `answers` is for. */
  toolUseId: string;
  /** Option numbers from 1, per question. */
  answers: number[][];
}

/**
 * The chat's answer to all of a panel's questions (window-signal's `answer_set`): the question is taken, then `runAnswerSequence` presses the keys, each
 * on a screen checked just before. Anything short of the submitting key gives the question back: 503 `question_screen_unreadable` when no key was pressed,
 * 409 `question_answer_incomplete` when some were (sending again starts over from the first question), with what the screen shows now.
 */
export async function answerQuestionSet(reply: FastifyReply, deps: AnswerQuestionDeps, request: AnswerSetRequest): Promise<FastifyReply | { ok: true }> {
  const { interactionMonitor, windowInputService } = deps;
  const { windowId, paneId, toolUseId, answers } = request;
  const paneIndex = await windowInputService.resolvePaneIndex(windowId, paneId);
  if (paneIndex === 'window_not_found') return reply.status(404).send({ error: 'Window not found' });
  if (paneIndex === 'pane_not_found') return reply.status(404).send({ error: 'Pane not found' });

  const snapshot = interactionMonitor.getPendingSnapshot(windowId);
  // Taken before the first key: nothing else answers this question while its keys are pressed.
  const ticket = snapshot?.content && interactionMonitor.claimPendingAnswer(windowId, { toolUseId, paneIndex, answers }, snapshot.generation);
  if (!snapshot?.content || !ticket) return reply.status(409).send({ error: 'question_not_current' });

  let result: SequenceResult | 'window_not_found';
  try {
    result = await windowInputService.sendAnswerSequence(windowId, asPaneHandle(paneId), snapshot.content, answers);
  } catch (err) {
    ticket.restore();
    throw err;
  }
  if (result !== 'window_not_found' && result.kind === 'sent') return { ok: true };
  ticket.restore();
  if (result === 'window_not_found') return reply.status(404).send({ error: 'Window not found' });

  const probe = await windowInputService.probeQuestionScreen(windowId, paneIndex);
  if (probe !== 'window_not_found') interactionMonitor.applyScreenProbe(windowId, snapshot.generation, probe);
  const current = interactionMonitor.getPendingSnapshot(windowId);
  if (!current) return reply.status(409).send({ error: 'question_screen_gone' });
  const pendingQuestion = pendingQuestionView(current);
  return reply.status(result.hasPressed ? 409 : 503).send({
    error: result.hasPressed ? 'question_answer_incomplete' : 'question_screen_unreadable', ...(pendingQuestion && { pendingQuestion }),
  });
}
