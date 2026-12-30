import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../api/contractClient';
import { useSharedState } from '../../../hooks/useSharedState';
import { refusalOf, sessionErrorText } from '../sessionErrors';
import type { RequestAnswer, SessionRequest } from '../sessionTypes';

export type AnswerState =
  | { phase: 'idle' }
  | { phase: 'sending' }
  /** Taken by the hub from this screen. */
  | { phase: 'sent' }
  | { phase: 'failed'; message: string }
  /** Someone else answered first. */
  | { phase: 'elsewhere' };

/** What the views of one request on this screen share is kept under this. */
export const requestKey = (sessionId: number, requestId: number): string => `request:${sessionId}:${requestId}`;

/** Sends the answer to one request. Sending again is safe: only the first answer counts. */
export function useRequestAnswer(sessionId: number, requestId: number, onSettled: () => void) {
  const { t } = useTranslation('chat');
  const [state, setShared] = useSharedState<AnswerState>(`${requestKey(sessionId, requestId)}:answer`, () => ({ phase: 'idle' }));
  const setState = (next: AnswerState) => setShared(() => next);

  const send = async (answer: RequestAnswer) => {
    setState({ phase: 'sending' });
    try {
      const { status, body } = await callApiWithStatus('POST /api/sessions/:id/requests/:requestId/answer', {
        params: { id: String(sessionId), requestId: String(requestId) }, body: answer,
      });
      const refusal = refusalOf(body);
      if (status < 300) setState({ phase: 'sent' });
      else if (refusal?.code === 'already_answered') setState({ phase: 'elsewhere' });
      else setState({ phase: 'failed', message: sessionErrorText(t, refusal ?? { error: `HTTP ${status}` }) });
    } catch (err) {
      setState({ phase: 'failed', message: err instanceof Error ? err.message : String(err) });
    }
    onSettled();
  };

  return { state, send };
}

const EXPIRY_REASONS = new Set(['cancelled', 'claude_exited', 'runner_lost', 'delivery_unknown', 'no_hub', 'not_waiting', 'archived']);

/** The key of the sentence that says where the answer of a request stands, or null while it is for this person to give. */
export function requestStatusKey(request: SessionRequest, state: AnswerState): string | null {
  if (request.state === 'expired') return `request.expired.${request.reason && EXPIRY_REASONS.has(request.reason) ? request.reason : 'other'}`;
  const fromHere = state.phase === 'sending' || state.phase === 'sent';
  if (state.phase === 'elsewhere' || (request.state !== 'open' && !fromHere)) return 'request.elsewhere';
  if (request.state === 'delivered') return 'request.delivered';
  if (state.phase === 'sending') return 'request.sending';
  return state.phase === 'sent' ? 'request.sent' : null;
}
