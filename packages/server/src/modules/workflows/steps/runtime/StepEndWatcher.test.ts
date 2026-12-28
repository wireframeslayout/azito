import { describe, expect, it, vi } from 'vitest';
import type { StepEnd } from '../StepRuntime';
import type { StepReport } from './decideStepEnd';
import type { StepConversations, StepTurn } from './StepConversations';
import { StepEndWatcher } from './StepEndWatcher';
import type { StepSender } from './StepSender';
import type { SqliteStepSessionRepository, StepSessionRow } from './SqliteStepSessionRepository';

const look: StepTurn = {
  number: 1, turn: { state: 'completed', reason: null }, working: false, background: true, scheduled: false,
  lastResult: { end: 'completed', reason: null, reply: '' }, requestId: null,
};

/** The end a watcher tells of a report made while background work, which cannot be stopped, still runs. */
async function endOf(report: StepReport): Promise<StepEnd> {
  const row: StepSessionRow = {
    id: 1, run: { taskId: 1, runId: 1 }, state: 'running', reason: null, sessionId: 1, commandId: 'c', turnState: 'completed',
    reportCode: 'k', report, reportTurn: 'c', askedAgain: false,
  };
  const told = vi.fn(async (_rowId: number, _end: StepEnd) => undefined);
  const watcher = new StepEndWatcher({
    conversations: {
      look: () => look,
      stop: async () => { throw new Error('runner_still_running'); },
      onChanged: () => () => {},
    } as unknown as StepConversations,
    rows: { get: () => row } as unknown as SqliteStepSessionRepository,
    sender: {} as StepSender,
    steps: { onEnd: told, withdrawQuestion: async () => undefined },
    quietMs: 10, scheduleMs: 1000, warn: () => {},
  });
  watcher.watch(1, 1);
  await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
  watcher.close();
  return told.mock.calls[0][1];
}

describe('StepEndWatcher', () => {
  it('does not go on as done, or wait for an answer, while something it could not stop may be at work', async () => {
    const report: StepReport = { outcome: 'done', summary: 's', reason: null, question: null, questionId: 'q' };
    expect(await endOf(report)).toEqual({ outcome: 'error', reason: 'leftovers_not_stopped: runner_still_running; done' });
    expect(await endOf({ ...report, outcome: 'failed', reason: 'broke' }))
      .toEqual({ outcome: 'error', reason: 'leftovers_not_stopped: runner_still_running; failed: broke' });
    expect(await endOf({ ...report, outcome: 'question', question: 'Which?' }))
      .toEqual({ outcome: 'error', reason: 'leftovers_not_stopped: runner_still_running; question' });
  });
});
