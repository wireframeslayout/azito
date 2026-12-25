import { useTranslation } from 'react-i18next';
import { Spinner } from '../../ui';
import { requestStatusKey, type AnswerState } from './useRequestAnswer';
import type { SessionRequest } from '../sessionTypes';

/** Where the answer stands, said aloud when it changes; a failure to send is told with it. */
export default function RequestStatus({ request, state }: { request: SessionRequest; state: AnswerState }) {
  const { t } = useTranslation('chat');
  const key = requestStatusKey(request, state);
  const busy = key === 'request.sending' || key === 'request.sent';
  return (
    <>
      <div role="status" aria-live="polite" className="chat-request-status">
        {busy && <Spinner size={12} color="var(--text-dim)" />}
        {key && t(key)}
      </div>
      {!key && state.phase === 'failed' && <div role="alert" className="chat-request-error">{state.message}</div>}
    </>
  );
}
