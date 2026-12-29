import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Button } from '../../ui';
import { Icon } from '../../ui/Icon';
import { BlockList } from '../../transcript/styles/BlockList';
import type { TranscriptEntry } from '../../transcript/transcriptTypes';
import { MessageState } from '../MessageState';
import '../messages.css';

const FOLD_AT = 800;

/** A received message's body: a long one is cut until it is asked for. */
function FoldedBody({ blocks }: { blocks: TranscriptEntry['blocks'] }) {
  const { t } = useTranslation('transcript');
  const [shown, setShown] = useState(false);
  const long = blocks.some((block) => block.kind === 'text' && block.text.length > FOLD_AT);
  const cut = long && !shown
    ? blocks.map((block) => (block.kind === 'text' ? { ...block, text: `${block.text.slice(0, FOLD_AT)}…` } : block))
    : blocks;
  return (
    <>
      <BlockList blocks={cut} markdownText thinkingSeconds={null} />
      {long && (
        <Button type="button" variant="ghost" size="sm" className="message-row-more" aria-expanded={shown} onClick={() => setShown((value) => !value)}>
          {t(shown ? 'conversation.messageShowLess' : 'conversation.messageShowMore')}
        </Button>
      )}
    </>
  );
}

/** A message between conversations, in the log: a received one open, a sent one folded with what became of it. */
export function MessageRow({ entry }: { entry: TranscriptEntry & Required<Pick<TranscriptEntry, 'conversationMessage'>> }) {
  const { t } = useTranslation('transcript');
  const message = entry.conversationMessage;
  return (
    <details className="tool-run inserted-row message-row" open={message.direction === 'in'}>
      <summary>
        <Icon name="transcript" size={16} />
        <span className="message-row-title" title={message.peerName}>
          <Trans
            t={t}
            i18nKey={message.direction === 'in' ? 'conversation.messageFrom' : 'conversation.messageSentTo'}
            components={{ peer: <span className="message-row-name">{message.peerName}</span> }}
          />
        </span>
        {message.direction === 'out' && <MessageState state={message.state} reason={message.reason} />}
        <span className="tool-run-chevron"><Icon name="chevron-right" size={16} /></span>
      </summary>
      <div className="inserted-row-body">
        {message.direction === 'out' ? <BlockList blocks={entry.blocks} markdownText thinkingSeconds={null} />
          : message.load === 'loaded' ? <FoldedBody blocks={entry.blocks} />
            : <span role="status">{t(message.load === 'loading' ? 'conversation.messageLoading' : 'conversation.messageFailed')}</span>}
      </div>
    </details>
  );
}
