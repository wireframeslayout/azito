import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { useCrossProjectNavigation } from '../../../hooks/useCrossProjectNavigation';
import { hubTime } from '../../../lib/hubTime';
import { formatDateTime } from '../../storage/entryText';
import { Button, VisibleText } from '../../ui';
import DetailBack from './DetailBack';
import { itemTitle, type WaitingItem } from '../actionTypes';
import type { ConversationRef } from './useConversationRef';

interface DetailHeaderProps {
  item: WaitingItem;
  headingRef: Ref<HTMLHeadingElement>;
  /** The conversation that asked, as `useConversationRef` reads it. */
  conversation: ConversationRef | 'failed' | null;
  /** Set where the detail covers the list. */
  onBack?: () => void;
}

export default function DetailHeader({ item, headingRef, conversation, onBack }: DetailHeaderProps) {
  const { t, i18n } = useTranslation('workspace');
  const { openChat } = useCrossProjectNavigation();
  const thread = item.thread && [item.thread.parent?.title, item.thread.title].filter(Boolean).join(' › ');
  return (
    <>
      {onBack && <DetailBack onBack={onBack} thread={item.thread ?? undefined} />}
      <header className="action-detail-head">
        {thread && <p className="action-meta-line"><VisibleText text={thread} oneLine /></p>}
        <h3 ref={headingRef} tabIndex={-1}><VisibleText text={itemTitle(item)} oneLine /></h3>
        <p className="action-meta-line">
          {conversation === 'failed' && <span>{t('actions.detail.conversationUnread')}</span>}
          {conversation !== null && conversation !== 'failed' && (
            <Button size="sm" variant="ghost" aria-label={t('actions.detail.openConversation', { number: conversation.number })}
              onClick={() => openChat(conversation.projectId, conversation.id, conversation.title)}
            >
              W-{conversation.number}
            </Button>
          )}
          <time dateTime={hubTime(item.createdAt)}>{t('actions.detail.askedAt', { at: formatDateTime(hubTime(item.createdAt), i18n.language) })}</time>
        </p>
      </header>
    </>
  );
}
