import { useTranslation } from 'react-i18next';
import { Spinner } from '../ui/Spinner';
import { anyAttachment, mediaBlockOf, splitMessage } from '../../lib/messageAttachments';
import MediaBlocks from './MediaBlocks';
import { BlockList } from './styles/BlockList';

/** A message shown before the record has it: the same bubble a recorded user message is drawn in. */
export interface ProvisionalMessage {
  key: string;
  text: string;
  /** Accepted a while ago and still not in the record: no sending mark (a conversation that never logs it). */
  quiet?: boolean;
  /** A terminal echo can be matched to the transcript by its stable attachment IDs. */
  terminalEcho?: boolean;
}

export default function SendingBubble({ message }: { message: ProvisionalMessage }) {
  const { t } = useTranslation('transcript');
  const { quiet = false, terminalEcho = false } = message;
  const { text, attachments } = splitMessage(message.text, anyAttachment);
  const blocks = attachments.map(mediaBlockOf);
  const imageKeys = blocks.filter((block) => block.mediaType.startsWith('image/') && block.state !== 'unsupported')
    .map((_, index) => `${message.key}:${index}`);
  return (
    <div className="thread-group is-user">
      <span className="sr-only">{t('speaker.you')}</span>
      <div className="thread-segment">
        {text !== '' && (
          <div className="thread-bubble">
            <BlockList blocks={[{ kind: 'text', text }]} markdownText={false} thinkingSeconds={null} references />
          </div>
        )}
        {attachments.length > 0 && <MediaBlocks blocks={blocks} imageKeys={imageKeys} role={terminalEcho ? 'pending' : 'other'} />}
        {!quiet && (
          <div className="thread-meta thread-sending-status" role="status">
            <Spinner size={12} />
            <span>{t('conversation.sending')}</span>
          </div>
        )}
      </div>
    </div>
  );
}
