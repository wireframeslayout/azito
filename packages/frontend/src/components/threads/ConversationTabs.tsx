import type { KeyboardEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatSessions } from '../../hooks/useChatSessions';
import { longPressStyle, useLongPress } from '../../hooks/useLongPress';
import { useTabStripScrolling } from '../../hooks/useTabStripScrolling';
import { ChatTitle } from '../chat/ChatTitle';
import SessionMark, { markOf } from '../chat/SessionMark';
import ContextMenu, { useContextMenu } from '../ContextMenu';
import type { ChatSession } from '../chat/sessionTypes';
import { MenuButton } from '../ui';
import { Icon } from '../ui/Icon';
import { conversationPanelId, conversationTabId } from './domIds';
import type { ThreadConversation } from './threadTypes';

interface ConversationTabsProps {
  conversations: readonly ThreadConversation[];
  selected: number | null | undefined;
  onSelect: (sessionId: number) => void;
  idPrefix: string;
  /** At the end of the row. */
  trailing?: ReactNode;
  /** A narrow screen leaves the row out: it says nothing that the rest of the screen does not. */
  hiddenWhenNarrow?: boolean;
  /** A conversation put beside the row, in a tab of its own: in the menu of its tab. */
  openRight: { open: (sessionId: number) => void; isPossible: () => boolean };
}

function ConversationTab({ conversation, session, selected, tabStop, idPrefix, onSelect, onKeyDown, onMenu }: {
  conversation: ThreadConversation;
  /** As the list of open conversations has it; an archived one is not there. */
  session: ChatSession | undefined;
  selected: boolean;
  tabStop: boolean;
  idPrefix: string;
  onSelect: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onMenu: (x: number, y: number) => void;
}) {
  const { t } = useTranslation('workspace');
  const longPress = useLongPress();
  const marked = session ?? { activity: conversation.activity, lastTurn: null, problem: null };
  const mark = markOf(marked);
  const states = [
    mark === 'idle' ? null : t(`chat:activity.${mark}`),
    conversation.archivedAt === null ? null : t('thread.archived'),
  ].filter((state) => state !== null);
  return (
    <button
      type="button"
      role="tab"
      id={conversationTabId(idPrefix, conversation.id)}
      className={selected ? 'thread-conversation underline-tab is-active' : 'thread-conversation underline-tab'}
      data-tab-id={conversation.id}
      aria-selected={selected}
      aria-controls={selected ? conversationPanelId(idPrefix, conversation.id) : undefined}
      tabIndex={tabStop ? 0 : -1}
      title={[conversation.title ?? t('chat:untitled', { number: conversation.number }), ...states].join(' · ')}
      onClick={onSelect}
      style={longPressStyle}
      {...longPress(onMenu)}
      onContextMenu={(event) => { event.preventDefault(); onMenu(event.clientX, event.clientY); }}
      onKeyDown={(event) => {
        if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) {
          onKeyDown(event);
          return;
        }
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        onMenu(rect.left, rect.bottom);
      }}
    >
      <SessionMark session={marked as ChatSession} />
      <span className="thread-conversation-name"><ChatTitle title={conversation.title} number={conversation.number} /></span>
      {states.length > 0 && <span className="sr-only">{states.join(' · ')}</span>}
    </button>
  );
}

/** The row of a thread's conversations: arrows move between them, Enter opens one. The archived ones are in the menu at its end. */
export default function ConversationTabs({ conversations, selected, onSelect, idPrefix, trailing, hiddenWhenNarrow = false, openRight }: ConversationTabsProps) {
  const { t } = useTranslation('workspace');
  const chats = useChatSessions();
  const { attachRef, elRef } = useTabStripScrolling(selected == null ? null : String(selected));
  const { menu, showAt, hide } = useContextMenu();
  const openMenu = (sessionId: number, x: number, y: number) => {
    const possible = openRight.isPossible();
    showAt(x, y, [{
      label: t('thread.openRight'),
      disabled: !possible,
      title: possible ? undefined : t('frame.next.tabs.noRoom'),
      onClick: () => openRight.open(sessionId),
    }]);
  };
  // The selected one stays in the row when it is archived, so that the row says what is below it.
  const row = conversations.filter((c) => c.archivedAt === null || c.id === selected);
  const archived = conversations.filter((c) => c.archivedAt !== null);
  const tabStop = row.some((c) => c.id === selected) ? selected : row[0]?.id;

  const onKeyDown = (event: KeyboardEvent, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const to = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: row.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    elRef.current?.querySelector<HTMLElement>(`[data-tab-id="${row[(to + row.length) % row.length].id}"]`)?.focus();
  };

  return (
    <div className={hiddenWhenNarrow ? 'thread-conversations is-hidden-when-narrow' : 'thread-conversations'}>
      {/* A thread with no conversation has a row for what is at its end alone: an empty list of tabs is none. */}
      <div
        className="thread-conversation-row"
        role={conversations.length > 0 ? 'tablist' : undefined}
        aria-label={conversations.length > 0 ? t('thread.conversations') : undefined}
        ref={attachRef}
      >
        {row.map((conversation, index) => (
          <ConversationTab
            key={conversation.id}
            conversation={conversation}
            session={chats.find((c) => c.id === conversation.id)}
            selected={conversation.id === selected}
            tabStop={conversation.id === tabStop}
            idPrefix={idPrefix}
            onSelect={() => onSelect(conversation.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
            onMenu={(x, y) => openMenu(conversation.id, x, y)}
          />
        ))}
      </div>
      {archived.length > 0 && (
        <MenuButton
          label={t('thread.archivedConversations')}
          className="icon-btn toolbar-btn thread-menu"
          items={archived.map((c) => ({
            label: c.title === null ? t('chat:untitled', { number: c.number }) : `${c.title} W-${c.number}`,
            selected: c.id === selected,
            onClick: () => onSelect(c.id),
          }))}
        >
          <Icon name="archive" size={16} />
        </MenuButton>
      )}
      {trailing}
      {menu && <ContextMenu menu={menu} onClose={hide} />}
    </div>
  );
}
