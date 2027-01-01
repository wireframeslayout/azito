import type { UnclosedWindowView, UnendedConversationView } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { Button, VisibleText } from '../ui';
import './projectDeletion.css';

interface DeletionRefusedProps {
  code: string;
  /** What the hub said, shown when it names no conversation. */
  reason: string;
  conversations: UnendedConversationView[];
  /** The windows of stopped starts that did not close. */
  windows: UnclosedWindowView[];
  onOpenWindow: (window: UnclosedWindowView) => void;
  onOpenChat: (conversation: UnendedConversationView) => void;
  /** Offered for a conversation a CLI has in a window. */
  onOpenTerminal: (conversation: UnendedConversationView) => void;
}

/** Why a project was not deleted, with the way to each conversation that holds it. */
export default function DeletionRefused({ code, reason, conversations, windows, onOpenChat, onOpenTerminal, onOpenWindow }: DeletionRefusedProps) {
  const { t } = useTranslation('projects');
  return (
    <div className="project-deletion">
      <p>{t(code === 'conversations_unreachable' ? 'settings.danger.refused.unreachableIntro' : 'settings.danger.refused.intro')}</p>
      {code === 'steps_still_running' && <p><VisibleText text={reason} /></p>}
      <ul>
        {windows.map((window) => (
          <li key={window.threadId}>
            <p><VisibleText text={t('tasks:actions.startNotStopped', { thread: window.threadId, window: window.windowName, server: window.serverName })} /></p>
            {window.windowId !== null && (
              <div className="project-deletion-actions">
                <Button size="sm" onClick={() => onOpenWindow(window)}>{t('settings.danger.refused.openTerminal')}</Button>
              </div>
            )}
          </li>
        ))}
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
