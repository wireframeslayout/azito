import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../api/contractClient';
import { useConfirm } from '../../../hooks/useConfirm';
import { useToast } from '../../../hooks/useToast';
import { refusalOf } from '../../chat/sessionErrors';
import { problemText } from './problemText';

/** The hub answers once the conversations have stopped, which may take about a minute. */
const STOP_TIMEOUT_MS = 90_000;

/** The runs a stop is being waited for. Kept outside React: it goes on when the screen is left. */
const stopping = new Map<number, number>();
const listeners = new Set<() => void>();
const count = (runId: number, by: number) => {
  stopping.set(runId, (stopping.get(runId) ?? 0) + by);
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export interface StopRun {
  /** A stop of this screen is waited for. */
  waiting: boolean;
  /** Why the last one was not done. */
  failure: string | null;
  /**
   * `underway`: a stop is already waited for, and this one waits for the same without asking again. `subthreads`: how many
   * sub-threads of a batch are at work, which the stop takes with it.
   */
  stop: (underway: boolean, subthreads: number) => Promise<void>;
}

export function useStopRun(threadId: number, runId: number, onAnswer: () => void): StopRun {
  const { t } = useTranslation('workspace');
  const confirm = useConfirm();
  const { showToast } = useToast();
  const waiting = useSyncExternalStore(subscribe, () => (stopping.get(runId) ?? 0) > 0);
  const [failure, setFailure] = useState<string | null>(null);

  const send = async (): Promise<string | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), STOP_TIMEOUT_MS); });
    try {
      const request = callApiWithStatus('POST /api/threads/:id/workflow-runs/:runId/stop', { params: { id: String(threadId), runId: String(runId) } });
      const answer = await Promise.race([request, late]);
      if (!answer) return t('workflow.run.stopUnanswered');
      if (answer.status === 200) return null;
      const refusal = refusalOf(answer.body) ?? { error: `HTTP ${answer.status}` };
      const worded = problemText(t, refusal.code);
      if (worded === null) return refusal.error;
      const conversations = refusal.error.match(/W-\d+/g);
      return conversations ? `${worded} (${conversations.join(', ')})` : worded;
    } catch {
      return t('workflow.run.stopUnanswered');
    } finally {
      clearTimeout(timer);
    }
  };

  const stop = async (underway: boolean, subthreads: number) => {
    if (!underway) {
      const message = subthreads > 0 ? t('workflow.batch.stopMessage', { count: subthreads }) : t('workflow.run.stopMessage');
      const ok = await confirm({ title: t('workflow.run.stopTitle'), message, confirmLabel: t('workflow.run.stop'), danger: true });
      if (!ok) return;
    }
    setFailure(null);
    count(runId, 1);
    const failed = await send();
    count(runId, -1);
    setFailure(failed);
    if (failed === null) showToast(t('workflow.run.stopped'));
    else showToast(t('workflow.run.stopFailed', { reason: failed }), { error: true });
    onAnswer();
  };

  return { waiting, failure, stop };
}
