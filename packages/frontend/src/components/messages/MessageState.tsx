import { useTranslation } from 'react-i18next';
import { messageStatus, type MessageState as State } from './panel/pendingContract';
import './MessageState.css';

interface MessageStateProps {
  state: State;
  reason: string | null;
}

/** Where a message got to: a dot whose shape and colour differ by state, the words, and what to do next. */
export default function MessageState({ state, reason }: MessageStateProps) {
  const { t } = useTranslation('messages');
  const { stateKey, reasonKey, nextKey } = messageStatus(state, reason);
  return (
    <span className={`message-state is-${state}`}>
      <span className="message-state-dot" aria-hidden="true" />
      <span className="message-state-words">
        <span>{t(stateKey)}{reasonKey && ` ・ ${t(reasonKey)}`}</span>
        {nextKey && <span className="message-state-next">{t(nextKey)}</span>}
      </span>
    </span>
  );
}
