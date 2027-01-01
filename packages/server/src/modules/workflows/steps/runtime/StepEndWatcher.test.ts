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
async function endOf(
  report: StepReport,
  stop: () => Promise<void> = async () => { throw new Error('runner_still_running'); },
  seen: StepTurn = look,
): Promise<StepEnd> {
  const row: StepSessionRow = {
    id: 1, run: { taskId: 1, runId: 1 }, stepId: 'a', state: 'running', reason: null, sessionId: 1, commandId: 'c', turnState: 'completed',
    reportCode: 'k', report, reportTurn: 'c', toldQuestionId: null, askedAgain: false, commandText: null, deliveringAnswer: null, lastTurnKind: null,
  };
  const told = vi.fn(async (_rowId: number, _end: StepEnd) => undefined);
  const watcher = new StepEndWatcher({
    conversations: {
      look: () => seen,
      stop,
      onChanged: () => () => {},
    } as unknown as StepConversations,
    rows: { get: () => row, setToldQuestion: () => {} } as unknown as SqliteStepSessionRepository,
    sender: {} as StepSender,
    steps: { onEnd: told, withdrawQuestion: async () => undefined },
    quietMs: 10, scheduleMs: 1000, stopMs: 200, warn: () => {},
  });
  watcher.watch(1, 1);
  await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
  watcher.close();
  return told.mock.calls[0][1];
}

describe('StepEndWatcher', () => {
  it('does not go on as done, or wait for an answer, while something it could not stop may be at work', async () => {
    const report: StepReport = { outcome: 'done', summary: 's', reason: null, choice: null, question: null, questionId: 'q' };
    expect(await endOf(report)).toEqual({ outcome: 'error', reason: 'leftovers_not_stopped: runner_still_running; done' });
    expect(await endOf({ ...report, outcome: 'failed', reason: 'broke' }))
      .toEqual({ outcome: 'error', reason: 'leftovers_not_stopped: runner_still_running; failed: broke', byAgent: true });
    expect(await endOf({ ...report, outcome: 'question', question: 'Which?' }))
      .toEqual({ outcome: 'error', reason: 'leftovers_not_stopped: runner_still_running; question' });
  });

  it('gives up on a stop that does not come back, and asks none of a row that never had background work', async () => {
    const report: StepReport = { outcome: 'done', summary: 's', reason: null, choice: null, question: null, questionId: 'q' };
    expect(await endOf(report, () => new Promise<void>(() => {})))
      .toEqual({ outcome: 'error', reason: 'leftovers_not_stopped: stop_timeout: the conversation did not stop in time; done' });
    const stop = vi.fn(async () => undefined);
    expect(await endOf(report, stop, { ...look, background: false })).toMatchObject({ outcome: 'done' });
    expect(stop).not.toHaveBeenCalled();
  });

  it('stops only the message that asked again, for a row called off while it was sent', async () => {
    const row: StepSessionRow = {
      id: 1, run: { taskId: 1, runId: 1 }, stepId: 'a', state: 'running', reason: null, sessionId: 1, commandId: 'c', turnState: 'completed',
      reportCode: 'k', report: null, reportTurn: null, toldQuestionId: null, askedAgain: false, commandText: null,
      deliveringAnswer: null, lastTurnKind: 'step',
    };
    const stop = vi.fn(async () => undefined);
    const stopMessage = vi.fn(async (_sessionId: number, _commandId: string) => undefined);
    let sent: string | null = null;
    const watcher = new StepEndWatcher({
      conversations: {
        look: () => ({ ...look, background: false }),
        stop,
        stopMessage,
        onChanged: () => () => {},
      } as unknown as StepConversations,
      rows: {
        get: () => row, nextCommand: () => true,
      } as unknown as SqliteStepSessionRepository,
      sender: {
        // The row is called off while its message is on the way.
        send: async ({ commandId }: { commandId: string }) => {
          watcher.forget(1);
          sent = commandId;
        },
      } as unknown as StepSender,
      steps: { onEnd: async () => undefined, withdrawQuestion: async () => undefined },
      quietMs: 10, scheduleMs: 1000, stopMs: 200, warn: () => {},
    });
    watcher.watch(1, 1);
    await vi.waitFor(() => expect(sent).not.toBeNull());
    await new Promise((resolve) => setImmediate(resolve));
    expect(stopMessage.mock.calls).toEqual([[1, sent]]);
    expect(stop).not.toHaveBeenCalled();
    watcher.close();
  });
});
