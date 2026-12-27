import { useTranslation } from 'react-i18next';
import { Spinner } from '../ui/Spinner';
import { BlockList } from './styles/BlockList';

export type ProvisionalState = 'queued' | 'sending' | 'sent' | 'unknown';

/** A message shown before the record has it: the same bubble a recorded user message is drawn in. */
export interface ProvisionalMessage {
  key: string;
  text: string;
  state: ProvisionalState;
  /** Accepted a while ago and still not in the record: no sending mark (a conversation that never logs it). */
  quiet?: boolean;
  /** Unknown outcome: take the text back into the input (never sent again by itself). */
  onRestore?: () => void;
  /** Unknown outcome: drop the bubble. */
  onDiscard?: () => void;
}

export default function SendingBubble({ message }: { message: ProvisionalMessage }) {
  const { t } = useTranslation('transcript');
  const { text, state, quiet = false } = message;
  const showWaiting = !quiet && state === 'queued';
  const showSending = !quiet && (state === 'sending' || state === 'sent');
  return (
    <div className="thread-group is-user">
      <span className="sr-only">{t('speaker.you')}</span>
      <div className="thread-segment">
        <div className="thread-bubble">
          <BlockList blocks={[{ kind: 'text', text }]} markdownText={false} thinkingSeconds={null} />
        </div>
        {showWaiting && (
          <div className="thread-meta thread-sending-status" role="status">
            <Spinner size={12} />
            <span>{t('conversation.queued')}</span>
          </div>
        )}
        {showSending && (
          <div className="thread-meta thread-sending-status" role="status">
            <Spinner size={12} />
            <span>{t('conversation.sending')}</span>
          </div>
        )}
        {state === 'unknown' && (
          <div className="thread-meta thread-unknown-status" role="alert">
            <span>{t('conversation.sendUnknown')}</span>
            {(message.onRestore || message.onDiscard) && (
              <div className="thread-unknown-actions">
                {message.onRestore && (
                  <button type="button" className="thread-unknown-action" onClick={message.onRestore}>
                    {t('conversation.sendUnknownRestore')}
                  </button>
                )}
                {message.onDiscard && (
                  <button type="button" className="thread-unknown-action" onClick={message.onDiscard}>
                    {t('conversation.sendUnknownDiscard')}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
