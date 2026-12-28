import { useTranslation } from 'react-i18next';
import { messageStatusText, type DeliveryState } from './inline/pendingContract';
import './messages.css';

/**
 * What became of a message: a dot and a word, and why it has not arrived with what to do about it. Two pieces of the
 * wrapping row it is put in; the second takes a line of its own.
 */
export function MessageState({ state, reason }: { state: DeliveryState; reason: string | null }) {
  const { i18n } = useTranslation();
  const words = messageStatusText(state, reason, i18n.language);
  return (
    <>
      <span className={`message-state is-${state}`} aria-live="polite">
        <span className="message-state-dot" aria-hidden="true" />
        {words.state}
      </span>
      {words.reason && (
        <span className="message-state-detail">
          <span>{words.reason}</span>
          {words.next && <span>{words.next}</span>}
        </span>
      )}
    </>
  );
}
