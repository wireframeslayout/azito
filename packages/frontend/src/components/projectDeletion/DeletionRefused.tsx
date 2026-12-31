import type { UnendedConversationView } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { Button, VisibleText } from '../ui';
import './projectDeletion.css';

interface DeletionRefusedProps {
  code: string;
  /** What the hub said, shown when it names no conversation. */
  reason: string;
  conversations: UnendedConversationView[];
  onOpenChat: (conversation: UnendedConversationView) => void;
  /** Offered for a conversation a CLI has in a window. */
  onOpenTerminal: (conversation: UnendedConversationView) => void;
}

/** Why a project was not deleted, with the way to each conversation that holds it. */
export default function DeletionRefused({ code, reason, conversations, onOpenChat, onOpenTerminal }: DeletionRefusedProps) {
  const { t } = useTranslation('projects');
  return (
    <div className="project-deletion">
      <p>{t(code === 'conversations_unreachable' ? 'settings.danger.refused.unreachableIntro' : 'settings.danger.refused.intro')}</p>
      {(code === 'steps_still_running' || code === 'start_not_stopped') && <p><VisibleText text={reason} /></p>}
      <ul>
        {conversations.map((conversation) => (
          <li key={conversation.sessionId}>
            <p>
              <VisibleText text={t(`settings.danger.refused.${conversation.reason}`, {
                number: conversation.number, thread: conversation.threadId, server: conversation.serverName,
                title: conversation.title ?? t('settings.danger.refused.untitled'),
                window: conversation.windowName,
              })} />
            </p>
            {conversation.reason === 'not_stopped' && <p className="project-deletion-detail"><VisibleText text={conversation.detail} /></p>}
            <div className="project-deletion-actions">
              <Button size="sm" onClick={() => onOpenChat(conversation)}>{t('settings.danger.refused.openChat')}</Button>
              {conversation.windowId !== null && (
                <Button size="sm" onClick={() => onOpenTerminal(conversation)}>{t('settings.danger.refused.openTerminal')}</Button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
