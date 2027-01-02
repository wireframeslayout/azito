import { useCallback, useContext, useLayoutEffect, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { formatWindowId } from '@azito/shared';
import { useTranslation } from 'react-i18next';
import { Button, FormSelect, MenuButton } from '../ui';
import { Icon, type IconName } from '../ui/Icon';
import type { ContextMenuItem } from '../ContextMenu';
import { WindowIdChip } from '../ui/WindowIdChip';
import type { ChatCapabilities } from '../transcript/chatCapabilities';
import type { HeadingPanel } from '../transcript/headingPanel';
import type { SessionDetail } from './sessionTypes';
import { ThreadHeaderSlotContext, useHeaderMenuItems } from '../threads/threadHeaderSlot';
import { ChatTitle } from './ChatTitle';
import SessionMark, { markOf } from './SessionMark';
import SessionRowActions from './SessionRowActions';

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
  /** The conversation's subagents. */
  subagents: HeadingPanel | null;
  /** The count of the conversation's messages, and the menu's item that turns them on and off. */
  messages: HeadingPanel | null;
  messagingItem: ContextMenuItem | null;
  menuRef: RefObject<HTMLDivElement | null>;
  /** Set under a thread's heading: this one ranks below it and does not repeat its name. */
  threadTitle?: string;
  /** No tab shows how the conversation stands: what is here does. */
  showsState?: boolean;
}

export default function SessionHeader({ detail, shown, onShow, onSettings, onArchive, onOpenCli, capabilities, subagents, messages, messagingItem, menuRef, threadTitle, showsState }: SessionHeaderProps) {
  const { t } = useTranslation('chat');
  const { session, conversations } = detail;
  const slot = useContext(ThreadHeaderSlotContext);
  const Heading = threadTitle === undefined ? 'h2' : 'h3';
  const openCli = !session.archivedAt && capabilities.handoff === 'to_cli' ? onOpenCli : undefined;
  const earlier = [
    { id: session.harnessSessionId, label: t('conversations.current') },
    ...conversations.map((conversation, index) => ({ id: conversation.harnessSessionId, label: t('conversations.earlier', { number: index + 1 }) })),
  ];
  // The current screen has this heading too, and its menu stays as it was.
  const picture = (name: IconName) => (threadTitle === undefined ? undefined : <Icon name={name} size={14} />);
  const mark = markOf(session);
  const actions: ContextMenuItem[] = session.archivedAt ? [] : [
    { label: t('settings'), icon: picture('settings'), onClick: onSettings },
    ...(messagingItem ? [messagingItem] : []),
    { label: t(threadTitle === undefined ? 'archive' : 'archiveThisConversation'), icon: picture('archive'), onClick: onArchive, disabled: session.activity !== 'idle' || capabilities.handoff === 'to_chat' },
  ];
  const intoThreadMenu = !!slot && slot.setMenuItems !== null;
  // With little room at the end of a row, what has a button of its own there is a row of the conversation's menu.
  const tight = !!slot && !intoThreadMenu && slot.compact;
  const cliInMenu = intoThreadMenu || tight;
  const heldRows: ContextMenuItem[] = tight
    ? [subagents, messages].flatMap((panel) => (panel?.row ? [{ label: panel.row.label, onClick: panel.row.open }] : []))
    : [];
  const rowMenu: ContextMenuItem[] = [
    // The heading that shows it has no row here.
    { label: t('conversationNumber', { number: formatWindowId(session.number) }), disabled: true, onClick: () => {} },
    ...(conversations.length > 0 ? earlier.map(({ id, label }) => ({ label, selected: id === shown, onClick: () => onShow(id) })) : []),
    ...heldRows,
    ...(openCli && cliInMenu ? [{ label: t('cli.open'), icon: picture('terminal'), onClick: openCli }] : []),
    ...actions,
  ];
  useHeaderMenuItems(slot, rowMenu);
  const inThreadMenu = intoThreadMenu && slot.active;
  useLayoutEffect(() => {
    if (inThreadMenu) menuRef.current = slot!.menu.current;
  });
  // The band that says the current conversation waits has the way back of its own.
  const banded = session.activity === 'waiting' && capabilities.handoff !== 'to_chat';
  const read = earlier.findIndex(({ id }) => id === shown);
  const focusHome = useCallback(() => menuRef.current?.querySelector('button') ?? null, [menuRef]);
  const backToCurrent = read > 0 && !banded ? {
    label: earlier[read].label,
    onLeave: () => {
      onShow(session.harnessSessionId);
      // The button goes with the earlier record.
      focusHome()?.focus();
    },
  } : null;
  const title = (
    <Heading className={slot ? 'chat-title sr-only' : 'chat-title'} data-chat-focus-fallback tabIndex={-1}>
      {session.title === threadTitle
        ? <WindowIdChip id={session.number} title={t('numberLabel')} />
        : <ChatTitle title={session.title} number={session.number} />}
    </Heading>
  );

  if (slot) {
    return (
      <>
        {title}
        {slot.active && slot.buttons && createPortal(
          <SessionRowActions
            session={session}
            press={slot.press}
            showsState={showsState && !intoThreadMenu}
            earlier={tight ? null : backToCurrent}
            panels={[subagents, messages]}
            tight={tight}
            onOpenCli={cliInMenu ? undefined : openCli}
            home={focusHome}
            menu={intoThreadMenu ? null : { items: rowMenu, ref: menuRef }}
          />,
          slot.buttons,
        )}
        {/* No room beside the tabs: it says so over the record instead. */}
        {tight && backToCurrent && (
          <div className="thread-earlier">
            <span>{backToCurrent.label}</span>
            <Button size="sm" onClick={backToCurrent.onLeave}>{t('conversations.goToCurrent')}</Button>
          </div>
        )}
      </>
    );
  }
  return (
    <header className="chat-header">
      {showsState && mark !== 'idle' && (
        <span className="chat-header-state" title={t(`activity.${mark}`)}>
          <SessionMark session={session} />
          <span className="sr-only">{t(`activity.${mark}`)}</span>
        </span>
      )}
      {title}
      {conversations.length > 0 && (
        <FormSelect className="chat-conversations" aria-label={t('conversations.label')} value={shown} onChange={(e) => onShow(e.target.value)}>
          {earlier.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </FormSelect>
      )}
      {subagents?.render()}
      {messages?.render()}
      {openCli && <Button size="sm" onClick={openCli}>{t('cli.open')}</Button>}
      {!session.archivedAt && (
        <div ref={menuRef} style={{ display: 'contents' }}>
          <MenuButton label={t('menu')} className="icon-btn toolbar-btn" items={actions}>
            <Icon name="more" size={16} />
          </MenuButton>
        </div>
      )}
    </header>
  );
}
