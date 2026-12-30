import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowRunPreview, WorkflowRunStart } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import { useToast } from '../../../hooks/useToast';
import { randomUuid } from '../../../lib/uuid';
import { loadNewRequest, saveNewRequest } from '../../chat/newRequest';
import { refusalOf, type SessionRefusal } from '../../chat/sessionErrors';
import { loadDraft, saveDraft } from '../../transcript/transcriptDrafts';
import { problemText } from './problemText';
import { workflowDraftKey } from './workflowKey';

/** After this a start without an answer is taken to be lost; it can be sent again under the same ID. */
export const START_TIMEOUT_MS = 60_000;

export type StartBody = Omit<WorkflowRunStart, 'requestId'>;

/** A start that was sent and is not known to have been answered, kept in the browser. */
export interface PendingStart {
  body: StartBody;
  /** The newest workflow run of the thread before it was sent; 0 for none. */
  after: number;
  requestId: string;
}

export type StartOutcome =
  | { kind: 'started'; runId: number }
  | { kind: 'changed'; preview: WorkflowRunPreview }
  | { kind: 'refused'; refusal: SessionRefusal }
  | { kind: 'unanswered' };

/** What became of giving up on a start without an answer. `unknown`: the runs could not be read, and it is still pending. */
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
  return { ...(JSON.parse(kept.target) as Pick<PendingStart, 'body' | 'after'>), requestId: kept.id };
}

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

async function newestRun(threadId: number): Promise<number> {
  const answer = await withinTimeout(callApiWithStatus('GET /api/tasks/:id/runs', { params: { id: String(threadId) } }));
  if (answer?.status !== 200) throw new Error(answer ? `HTTP ${answer.status}` : 'no answer');
  return Math.max(0, ...(answer.body as Array<{ id: number; engine: string }>).filter((run) => run.engine === 'steps').map((run) => run.id));
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function post(threadId: number, body: WorkflowRunStart): Promise<StartOutcome> {
  try {
    const answer = await withinTimeout(callApiWithStatus('POST /api/threads/:id/workflow-runs', { params: { id: String(threadId) }, body }));
    // A gateway's answer does not say what the hub did.
    if (!answer || answer.status === 502 || answer.status === 504) return { kind: 'unanswered' };
    if (answer.status === 201) return { kind: 'started', runId: (answer.body as { run: { id: number } }).run.id };
    const { preview } = answer.body as { preview?: WorkflowRunPreview };
    if (preview) return { kind: 'changed', preview };
    return { kind: 'refused', refusal: refusalOf(answer.body) ?? { error: `HTTP ${answer.status}` } };
  } catch {
    return { kind: 'unanswered' };
  }
}

export interface WorkflowStart {
  sending: boolean;
  pending: PendingStart | null;
  send: (body: StartBody) => Promise<StartOutcome>;
  /** Sends the pending start again, as it was. */
  resend: () => Promise<StartOutcome>;
  abandon: () => Promise<AbandonOutcome>;
}

export function useWorkflowStart(threadId: number): WorkflowStart {
  const { t } = useTranslation('workspace');
  const { showToast } = useToast();
  const key = workflowDraftKey(threadId);
  const busy = useSyncExternalStore(subscribe, () => sending.has(threadId));
  const kept = useSyncExternalStore(subscribe, () => JSON.stringify(readPending(key)));
  const pending = JSON.parse(kept) as PendingStart | null;
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);

  const notStarted = (reason: string) => {
    if (!shown.current) showToast(t('workflow.start.notStarted', { reason }), { error: true });
  };

  const sendingThis = async <T,>(work: () => Promise<T>): Promise<T> => {
    sending.add(threadId);
    tell();
    try {
      return await work();
    } finally {
      sending.delete(threadId);
      tell();
    }
  };

  const deliver = async ({ body, after, requestId }: PendingStart): Promise<StartOutcome> => {
    saveNewRequest(key, { target: JSON.stringify({ body, after }), id: requestId });
    tell();
    const outcome = await post(threadId, { ...body, requestId });
    if (outcome.kind !== 'unanswered' && loadNewRequest(key)?.id === requestId) saveNewRequest(key, null);
    if (outcome.kind === 'started') {
      // Only what was sent is cleared: what has been written since stays.
      if (loadDraft(key).trim() === body.request) saveDraft(key, '');
      showToast(t('workflow.start.started'));
    } else {
      notStarted(outcome.kind === 'changed' ? t('workflow.start.changed')
        : outcome.kind === 'unanswered' ? t('workflow.start.unanswered')
          : problemText(t, outcome.refusal.code) ?? outcome.refusal.error);
    }
    return outcome;
  };

  return {
    sending: busy,
    pending,
    send: (body) => sendingThis(async () => {
      let after: number;
      try {
        after = await newestRun(threadId);
      } catch (err) {
        // Nothing has been sent.
        notStarted(messageOf(err));
        return { kind: 'refused', refusal: { error: messageOf(err) } };
      }
      return deliver({ body, after, requestId: randomUuid() });
    }),
    resend: () => sendingThis(() => deliver(readPending(key)!)),
    abandon: async () => {
      let newest: number;
      try {
        newest = await newestRun(threadId);
      } catch (err) {
        return { kind: 'unknown', reason: messageOf(err) };
      }
      const given = readPending(key);
      saveNewRequest(key, null);
      tell();
      if (given && newest > given.after) {
        if (loadDraft(key).trim() === given.body.request) saveDraft(key, '');
        return { kind: 'started', runId: newest };
      }
      return { kind: 'abandoned' };
    },
  };
}
