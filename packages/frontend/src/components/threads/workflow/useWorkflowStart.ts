import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowRunPreview, WorkflowRunStart } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import { useToast } from '../../../hooks/useToast';
import { randomUuid } from '../../../lib/uuid';
import { loadNewRequest, saveNewRequest } from '../../chat/newRequest';
import { refusalOf, type SessionRefusal } from '../../chat/sessionErrors';
import { loadDraft, saveDraft } from '../../transcript/transcriptDrafts';
import { saveBatchDraft } from './batchStart/batchDraft';
import { EMPTY_SELECTION } from './batchStart/batchModel';
import { problemText } from './problemText';
import { workflowDraftKey } from './workflowKey';

/** After this a start without an answer is taken to be lost; it can be sent again under the same ID. */
export const START_TIMEOUT_MS = 60_000;

export type StartBody = Omit<WorkflowRunStart, 'requestId'>;

/** A start that was sent and is not known to have been answered, kept in the browser. */
export interface PendingStart {
  body: StartBody;
  /** When it was last sent, which also tells one send of it from another; 0 once no answer is waited for. */
  sentAt: number;
  requestId: string;
}

export type StartOutcome =
  | { kind: 'started'; runId: number }
  | { kind: 'changed'; preview: WorkflowRunPreview }
  | { kind: 'refused'; refusal: SessionRefusal }
  | { kind: 'unanswered' };

/** What became of giving up on a start without an answer. `unknown`: the hub did not say, and it is still pending. */
export type AbandonOutcome = { kind: 'started'; runId: number } | { kind: 'abandoned' } | { kind: 'unknown'; reason: string };

/** The threads a start is being sent for. Kept outside React: the dialog may be closed before the answer comes. */
const sending = new Set<number>();
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());
/** Also told of what another tab of the browser sends or settles. */
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
};

function readPending(key: string): PendingStart | null {
  const kept = loadNewRequest(key);
  if (!kept) return null;
  return { ...(JSON.parse(kept.target) as Pick<PendingStart, 'body' | 'sentAt'>), requestId: kept.id };
}

function keepPending(key: string, { body, sentAt, requestId }: PendingStart): void {
  saveNewRequest(key, { target: JSON.stringify({ body, sentAt }), id: requestId });
}

/** Whether this or another tab of the browser is still waiting for the answer. */
const isAwaited = (pending: PendingStart | null): boolean => pending !== null && Date.now() - pending.sentAt < START_TIMEOUT_MS;

/** Null when `work` has not been answered in time; what it was doing is not called off. */
async function withinTimeout<T>(work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), START_TIMEOUT_MS); });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function post(threadId: number, body: WorkflowRunStart): Promise<StartOutcome> {
  try {
    const answer = await callApiWithStatus('POST /api/threads/:id/workflow-runs', { params: { id: String(threadId) }, body });
    // A gateway's answer does not say what the hub did.
    if (answer.status === 502 || answer.status === 504) return { kind: 'unanswered' };
    if (answer.status === 201) return { kind: 'started', runId: (answer.body as { run: { id: number } }).run.id };
    const { preview } = answer.body as { preview?: WorkflowRunPreview };
    if (preview) return { kind: 'changed', preview };
    return { kind: 'refused', refusal: refusalOf(answer.body) ?? { error: `HTTP ${answer.status}` } };
  } catch {
    return { kind: 'unanswered' };
  }
}

export interface WorkflowStart {
  /** An answer is being waited for, here or in another tab. */
  sending: boolean;
  pending: PendingStart | null;
  /** `onLate`: the answer that came after it had been given up waiting for. */
  send: (body: StartBody, onLate: (outcome: StartOutcome) => void) => Promise<StartOutcome>;
  /** Sends the pending start again, as it was. */
  resend: (onLate: (outcome: StartOutcome) => void) => Promise<StartOutcome>;
  /** Withdraws the pending start at the hub, which says whether it had made a run. */
  abandon: () => Promise<AbandonOutcome>;
}

export function useWorkflowStart(threadId: number): WorkflowStart {
  const { t } = useTranslation('workspace');
  const { showToast } = useToast();
  const key = workflowDraftKey(threadId);
  const busy = useSyncExternalStore(subscribe, () => sending.has(threadId) || isAwaited(readPending(key)));
  const kept = useSyncExternalStore(subscribe, () => JSON.stringify(readPending(key)));
  const pending = JSON.parse(kept) as PendingStart | null;
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);
  const sentAt = pending?.sentAt;
  const requestId = pending?.requestId;
  // Said to be without an answer once the wait is over, also when no tab is left that would say so. Written down, not
  // only worked out from the clock: a clock that was set back would have it wait for as long as it went back.
  useEffect(() => {
    if (!sentAt) return;
    const left = Math.min(sentAt + START_TIMEOUT_MS - Date.now(), START_TIMEOUT_MS);
    const timer = setTimeout(() => {
      const now = readPending(key);
      if (now && now.requestId === requestId && now.sentAt === sentAt) keepPending(key, { ...now, sentAt: 0 });
      tell();
    }, Math.max(left, 0));
    return () => clearTimeout(timer);
  }, [key, requestId, sentAt]);

  const clearSentDraft = (body: StartBody) => {
    // Only what was sent is cleared: what has been written since stays.
    if (loadDraft(key).trim() === body.request) saveDraft(key, '');
    // The form of a start without an answer cannot be changed, so what is kept is what was sent. Here, and not in the
    // screen: it may have been closed, or the run found by withdrawing.
    if (body.items) saveBatchDraft(threadId, EMPTY_SELECTION);
  };

  /** What follows from an answer, or from none. */
  const settle = (sent: PendingStart, outcome: StartOutcome): StartOutcome => {
    const now = readPending(key);
    // Not what a later send of the same start has written: its own answer is on the way.
    if (now?.requestId === sent.requestId && (now.sentAt === sent.sentAt || now.sentAt === 0)) {
      if (outcome.kind === 'unanswered') keepPending(key, { ...sent, sentAt: 0 });
      else saveNewRequest(key, null);
    }
    tell();
    if (outcome.kind === 'started') {
      clearSentDraft(sent.body);
      showToast(t('workflow.start.started'));
    } else if (!shown.current) {
      const reason = outcome.kind === 'changed' ? t('workflow.start.changed')
        : outcome.kind === 'unanswered' ? t('workflow.start.unanswered')
          : problemText(t, outcome.refusal.code) ?? outcome.refusal.error;
      showToast(t('workflow.start.notStarted', { reason }), { error: true });
    }
    return outcome;
  };

  const deliver = async (given: Omit<PendingStart, 'sentAt'>, onLate: (outcome: StartOutcome) => void): Promise<StartOutcome> => {
    const sent = { ...given, sentAt: Date.now() };
    sending.add(threadId);
    keepPending(key, sent);
    tell();
    const request = post(threadId, { ...sent.body, requestId: sent.requestId });
    const answered = await withinTimeout(request);
    sending.delete(threadId);
    if (answered) return settle(sent, answered);
    void request.then((late) => {
      // Only while nobody waits for this start: not once it was answered, withdrawn or sent again.
      const now = readPending(key);
      if (late.kind !== 'unanswered' && now?.requestId === sent.requestId && now.sentAt === 0) onLate(settle(sent, late));
    });
    return settle(sent, { kind: 'unanswered' });
  };

  return {
    sending: busy,
    pending,
    send: (body, onLate) => deliver({ body, requestId: randomUuid() }, onLate),
    resend: (onLate) => deliver(readPending(key)!, onLate),
    abandon: async () => {
      const given = readPending(key)!;
      let runId: number | null;
      try {
        const answer = await withinTimeout(callApiWithStatus('POST /api/threads/:id/workflow-runs/withdraw',
          { params: { id: String(threadId) }, body: { requestId: given.requestId } }));
        if (answer?.status !== 200) {
          return { kind: 'unknown', reason: answer ? refusalOf(answer.body)?.error ?? `HTTP ${answer.status}` : t('workflow.start.noAnswer') };
        }
        runId = (answer.body as { run: { id: number } | null }).run?.id ?? null;
      } catch (err) {
        return { kind: 'unknown', reason: messageOf(err) };
      }
      if (loadNewRequest(key)?.id === given.requestId) saveNewRequest(key, null);
      tell();
      if (runId === null) return { kind: 'abandoned' };
      clearSentDraft(given.body);
      return { kind: 'started', runId };
    },
  };
}
