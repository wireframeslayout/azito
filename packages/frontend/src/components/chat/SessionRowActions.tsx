import type { ReactNode, RefObject } from 'react';
import { formatWindowId } from '@azito/shared';
import { useTranslation } from 'react-i18next';
import { pressValue, type PressGuard } from '../../hooks/usePressGuard';
import type { ContextMenuItem } from '../ContextMenu';
import { Button, MenuButton } from '../ui';
import { Icon } from '../ui/Icon';
import SessionMark, { markOf } from './SessionMark';
import type { ChatSession } from './sessionTypes';

interface SessionRowActionsProps {
  session: ChatSession;
  press: PressGuard['handlers'];
  showsState?: boolean;
  /** Set while an earlier record is read and nothing else says so: its name, and the way back. */
  earlier: { label: string; onLeave: () => void } | null;
  subagents: ReactNode;
  messagesButton: ReactNode;
  onOpenCli?: () => void;
  /** Null where the conversation's rows are in another menu; the buttons above are then all there is. */
  menu: { items: ContextMenuItem[]; ref: RefObject<HTMLDivElement | null> } | null;
}

/** What a conversation has at the end of a row of tabs. Each button says whose it is, and is taken only as what was pressed. */
export default function SessionRowActions({ session, press, showsState, earlier, subagents, messagesButton, onOpenCli, menu }: SessionRowActionsProps) {
  const { t } = useTranslation('chat');
  const name = session.title === null ? t('untitled', { number: session.number }) : `${session.title} ${formatWindowId(session.number)}`;
  const mark = markOf(session);
  const item = (kind: string, node: ReactNode) => node && (
    <span className="thread-slot-item" data-press={pressValue(kind, String(session.id))}>{node}</span>
  );
  return (
    <div className="thread-slot" role="group" aria-label={name} {...press}>
      {showsState && mark !== 'idle' && (
        <span className="chat-header-state" title={t(`activity.${mark}`)}>
          <SessionMark session={session} />
          <span className="sr-only">{t(`activity.${mark}`)}</span>
        </span>
      )}
      {item('current', earlier && (
        <Button size="sm" variant="ghost" title={t('conversations.goToCurrent')} aria-label={`${earlier.label}: ${t('conversations.goToCurrent')}`} onClick={earlier.onLeave}>
          <Icon name="arrow-left" size={14} /> {earlier.label}
        </Button>
      ))}
      {item('subagents', subagents)}
      {item('messages', messagesButton)}
      {item('cli', onOpenCli && <Button size="sm" aria-label={`${t('cli.open')}: ${name}`} onClick={onOpenCli}>{t('cli.open')}</Button>)}
      {item('menu', menu && (
        <div ref={menu.ref} style={{ display: 'contents' }}>
          <MenuButton label={`${t('menu')}: ${name}`} className="icon-btn toolbar-btn" items={menu.items}>
            <Icon name="more" size={16} />
          </MenuButton>
        </div>
      ))}
    </div>
  );
}
