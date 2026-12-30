import type { ReactNode, RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, FormSelect, MenuButton } from '../ui';
import { Icon } from '../ui/Icon';
import type { ContextMenuItem } from '../ContextMenu';
import { WindowIdChip } from '../ui/WindowIdChip';
import type { ChatCapabilities } from '../transcript/chatCapabilities';
import type { SessionDetail } from './sessionTypes';
import { ChatTitle } from './ChatTitle';

interface SessionHeaderProps {
  detail: SessionDetail;
  /** The conversation whose text is shown: the current one, or an earlier one (`/clear` starts a new one). */
  shown: string;
  onShow: (harnessSessionId: string) => void;
  onSettings: () => void;
  onArchive: () => void;
  /** Absent where the conversation cannot be opened there (already there, archived, stopped). */
  onOpenCli?: () => void;
  capabilities: ChatCapabilities;
  /** The button of the conversation's subagents. */
  subagents: ReactNode;
  /** The count of the conversation's messages, and the menu's item that turns them on and off. */
  messagesButton: ReactNode;
  messagingItem: ContextMenuItem | null;
  menuRef: RefObject<HTMLDivElement | null>;
  /** Set under a thread's heading: this one ranks below it and does not repeat its name. */
  threadTitle?: string;
}

export default function SessionHeader({ detail, shown, onShow, onSettings, onArchive, onOpenCli, capabilities, subagents, messagesButton, messagingItem, menuRef, threadTitle }: SessionHeaderProps) {
  const { t } = useTranslation('chat');
  const { session, conversations } = detail;
  const Heading = threadTitle === undefined ? 'h2' : 'h3';
  return (
    <header className="chat-header">
      <Heading className="chat-title" data-chat-focus-fallback tabIndex={-1}>
        {session.title === threadTitle
          ? <WindowIdChip id={session.number} title={t('numberLabel')} />
          : <ChatTitle title={session.title} number={session.number} />}
      </Heading>
      {conversations.length > 0 && (
        <FormSelect className="chat-conversations" aria-label={t('conversations.label')} value={shown} onChange={(e) => onShow(e.target.value)}>
          <option value={session.harnessSessionId}>{t('conversations.current')}</option>
          {conversations.map((conversation, index) => (
            <option key={conversation.harnessSessionId} value={conversation.harnessSessionId}>{t('conversations.earlier', { number: index + 1 })}</option>
          ))}
        </FormSelect>
      )}
      {subagents}
      {messagesButton}
      {!session.archivedAt && (
        <>
          {capabilities.handoff === 'to_cli' && onOpenCli && <Button size="sm" onClick={onOpenCli}>{t('cli.open')}</Button>}
          <div ref={menuRef} style={{ display: 'contents' }}>
            <MenuButton
              label={t('menu')}
              className="icon-btn toolbar-btn"
              items={[
                { label: t('settings'), onClick: onSettings },
                ...(messagingItem ? [messagingItem] : []),
                { label: t(threadTitle === undefined ? 'archive' : 'archiveThisConversation'), onClick: onArchive, disabled: session.activity !== 'idle' || capabilities.handoff === 'to_chat' },
              ]}
            >
              <Icon name="more" size={16} />
            </MenuButton>
          </div>
        </>
      )}
    </header>
  );
}
