import { useTranslation } from 'react-i18next';
import { messageStatus, type MessageState as DeliveryState } from './messageStatus';
import './messages.css';

/**
 * What became of a message: a dot and a word, and why it has not arrived with what to do about it. Two pieces of the
 * wrapping row it is put in; the second takes a line of its own.
 */
export function MessageState({ state, reason }: { state: DeliveryState; reason: string | null }) {
  const { t } = useTranslation('messages');
  const { stateKey, reasonKey, nextKey } = messageStatus(state, reason);
  return (
    <>
      <span className={`message-state is-${state}`} aria-live="polite">
        <span className="message-state-dot" aria-hidden="true" />
        {t(stateKey)}
      </span>
      {reasonKey && (
        <span className="message-state-detail">
          <span>{t(reasonKey)}</span>
          {nextKey && <span>{t(nextKey)}</span>}
        </span>
      )}
    </>
  );
}
