import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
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

export type StartOutcome =
  | { kind: 'started'; runId: number }
  | { kind: 'changed'; preview: WorkflowRunPreview }
  | { kind: 'refused'; refusal: SessionRefusal }
  | { kind: 'unanswered' };

/** The threads a start is being sent for. Kept outside React: the dialog may be closed before the answer comes. */
const sending = new Set<number>();
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

async function post(threadId: number, body: WorkflowRunStart): Promise<StartOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), START_TIMEOUT_MS); });
  try {
    const answer = await Promise.race([callApiWithStatus('POST /api/threads/:id/workflow-runs', { params: { id: String(threadId) }, body }), late]);
    // A gateway's answer does not say what the hub did.
    if (!answer || answer.status === 502 || answer.status === 504) return { kind: 'unanswered' };
    if (answer.status === 201) return { kind: 'started', runId: (answer.body as { run: { id: number } }).run.id };
    const { preview } = answer.body as { preview?: WorkflowRunPreview };
    if (preview) return { kind: 'changed', preview };
    return { kind: 'refused', refusal: refusalOf(answer.body) ?? { error: `HTTP ${answer.status}` } };
  } catch {
    return { kind: 'unanswered' };
  } finally {
    clearTimeout(timer);
  }
}

export interface WorkflowStart {
  sending: boolean;
  /** A start that was sent and has had no answer. */
  unanswered: boolean;
  send: (body: StartBody) => Promise<StartOutcome>;
  /** Sends the unanswered start again, as it was, whatever is chosen now. */
  resend: () => Promise<StartOutcome>;
  forget: () => void;
}

export function useWorkflowStart(threadId: number): WorkflowStart {
  const { t } = useTranslation('workspace');
  const { showToast } = useToast();
  const key = workflowDraftKey(threadId);
  const busy = useSyncExternalStore(subscribe, () => sending.has(threadId));
  const [, setForgotten] = useState(0);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);

  const run = async (body: StartBody, requestId: string): Promise<StartOutcome> => {
    saveNewRequest(key, { target: JSON.stringify(body), id: requestId });
    sending.add(threadId);
    tell();
    const outcome = await post(threadId, { ...body, requestId });
    sending.delete(threadId);
    if (outcome.kind !== 'unanswered' && loadNewRequest(key)?.id === requestId) saveNewRequest(key, null);
    tell();
    if (outcome.kind === 'started') {
      // Only what was sent is cleared: what has been written since stays.
      if (loadDraft(key).trim() === body.request) saveDraft(key, '');
      showToast(t('workflow.start.started'));
    } else if (!shown.current) {
      const reason = outcome.kind === 'changed' ? t('workflow.start.changed')
        : outcome.kind === 'unanswered' ? t('workflow.start.unanswered')
          : problemText(t, outcome.refusal.code) ?? outcome.refusal.error;
      showToast(t('workflow.start.notStarted', { reason }), { error: true });
    }
    return outcome;
  };

  const saved = busy ? null : loadNewRequest(key);

  return {
    sending: busy,
    unanswered: saved !== null,
    send: (body) => {
      const kept = loadNewRequest(key);
      return run(body, kept?.target === JSON.stringify(body) ? kept.id : randomUuid());
    },
    resend: () => {
      const kept = loadNewRequest(key)!;
      return run(JSON.parse(kept.target) as StartBody, kept.id);
    },
    forget: () => {
      saveNewRequest(key, null);
      setForgotten((count) => count + 1);
    },
  };
}
