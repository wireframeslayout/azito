// Trying an automation once: what would run is read, and exactly that is started.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AutomationFireView, AutomationTrialPreview } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import { randomUuid } from '../../../lib/uuid';
import { withRequestTimeout } from '../../../lib/requestTimeout';
import { refusalOf, type SessionRefusal } from '../../chat/sessionErrors';

/** At most one is said; with none it is the fixed request of the automation. */
export type TrialSubject = { issue: number } | { rerunOf: number } | Record<string, never>;

export interface TrialRefusal extends SessionRefusal {
  /** The fire of the issue that has not ended. */
  fire?: AutomationFireView;
}

export type TrialPreviewState =
  | { kind: 'idle' }
  | { kind: 'reading' }
  | { kind: 'failed'; refusal: TrialRefusal }
  | { kind: 'read'; view: AutomationTrialPreview };

export type TrialSending =
  | { kind: 'ready' }
  | { kind: 'sending' }
  /** No answer: it may have started. Sending again with the same ID starts nothing twice. */
  | { kind: 'unanswered' }
  | { kind: 'refused'; refusal: TrialRefusal }
  | { kind: 'started'; fire: AutomationFireView };

const refusalWithFire = (body: unknown, status: number): TrialRefusal => ({
  ...(refusalOf(body) ?? { error: `HTTP ${status}` }),
  fire: (body as { fire?: AutomationFireView }).fire,
});

export function useTrial(automationId: number, initial: TrialSubject | null) {
  const [subject, setSubject] = useState(initial);
  const [preview, setPreview] = useState<TrialPreviewState>(initial ? { kind: 'reading' } : { kind: 'idle' });
  const [sending, setSending] = useState<TrialSending>({ kind: 'ready' });
  /** What was shown when the hub said it is not that any more, until the person has seen what is there now. */
  const [outdated, setOutdated] = useState<AutomationTrialPreview | null>(null);
  const latest = useRef(0);
  const inFlight = useRef(false);
  const ids = useRef(new Map<string, string>());

  const read = useCallback((next: TrialSubject) => {
    const mine = ++latest.current;
    const say = (state: TrialPreviewState) => { if (mine === latest.current) setPreview(state); };
    setSubject(next);
    setSending({ kind: 'ready' });
    setOutdated(null);
    setPreview({ kind: 'reading' });
    callApiWithStatus('POST /api/automations/:id/trial/preview', { params: { id: String(automationId) }, body: next }).then(
      (answer) => say(answer.status === 200
        ? { kind: 'read', view: answer.body as AutomationTrialPreview }
        : { kind: 'failed', refusal: refusalWithFire(answer.body, answer.status) }),
      (err: unknown) => say({ kind: 'failed', refusal: { error: err instanceof Error ? err.message : String(err) } }),
    );
  }, [automationId]);

  useEffect(() => {
    if (initial) read(initial);
    return () => { latest.current += 1; };
    // What is tried first is said once, as the dialog opens.
  }, [read]);

  const start = async () => {
    if (inFlight.current || !subject || preview.kind !== 'read' || !preview.view.fingerprint) return;
    const { fingerprint } = preview.view;
    const requestId = ids.current.get(fingerprint) ?? randomUuid();
    ids.current.set(fingerprint, requestId);
    inFlight.current = true;
    setSending({ kind: 'sending' });
    try {
      const answer = await withRequestTimeout((signal) => callApiWithStatus('POST /api/automations/:id/trial', {
        params: { id: String(automationId) }, body: { ...subject, fingerprint, requestId },
      }, { signal }));
      if (answer.status === 201) {
        setSending({ kind: 'started', fire: (answer.body as { fire: AutomationFireView }).fire });
      } else if (answer.status >= 500) {
        setSending({ kind: 'unanswered' });
      } else {
        const refusal = refusalWithFire(answer.body, answer.status);
        const now = (answer.body as { preview?: AutomationTrialPreview }).preview;
        if (now) {
          setOutdated(preview.view);
          setPreview({ kind: 'read', view: now });
          setSending({ kind: 'ready' });
        } else {
          setSending({ kind: 'refused', refusal });
        }
      }
    } catch {
      setSending({ kind: 'unanswered' });
    } finally {
      inFlight.current = false;
    }
  };

  return { subject, preview, sending, outdated, seen: () => setOutdated(null), read, start };
}
