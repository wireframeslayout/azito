import { useTranslation } from 'react-i18next';
import { useAgentActivity } from '../../../hooks/useAgentActivity';
import { useCrossProjectNavigation } from '../../../hooks/useCrossProjectNavigation';
import { isWorking, needsPerson } from '../../../lib/chatActivity';
import { relativeTime } from '../../../lib/relativeTime';
import { markOf } from '../../chat/SessionMark';
import { ChatTitle } from '../../chat/ChatTitle';
import { familyOrder } from '../../chat/familyOrder';
import type { ChatSession } from '../../chat/sessionTypes';
import { Badge } from '../../ui';
import { Icon } from '../../ui/Icon';
import { BlockedDot, BrailleSpinner, FinishedIndicator } from '../../ui/WindowActivityIndicator';

interface ChatSectionProps {
  chats: ChatSession[];
  activeTabId: string | null;
  onOpened: () => void;
}

/** The project's conversations in the objects list. A row does what a row of the chat list does: it opens the chat. */
export default function ChatSection({ chats, activeTabId, onOpened }: ChatSectionProps) {
  const { t, i18n } = useTranslation('chat');
  const { openChat } = useCrossProjectNavigation();
  const { finishedEntries } = useAgentActivity();

  return (
    <div>
      {familyOrder(chats).map(({ session: chat, under }) => {
        const mark = markOf(chat);
        const from = chat.forkedFrom;
        const where = `${chat.serverName} · ${relativeTime(chat.updatedAt, i18n.language)}`;
        const line = from ? `${t('fork.fromReply', { name: from.title ?? t('untitled', { number: from.number }) })} · ${where}` : where;
        const isActive = activeTabId === `chat:${chat.id}`;
        const unread = finishedEntries.some((e) => e.sessionId === chat.id && e.seenAt == null);
        return (
          <button
            key={chat.id}
            type="button"
            className={`row-hover${isActive ? ' row-selected' : ''}${isWorking(mark) ? ' aw-row-working' : ''}`}
            onClick={() => { openChat(chat.projectId, chat.id, chat.title); onOpened(); }}
            style={{
              display: 'flex', alignItems: 'center', gap: 'var(--space-2)', width: '100%', minHeight: 44,
              padding: 'var(--space-1) var(--space-3)', paddingLeft: under ? 'var(--space-6)' : 'var(--space-3)', border: 'none', borderRadius: 'var(--radius-sm)', textAlign: 'left',
              background: isActive ? 'var(--selected-bg-strong)' : 'transparent', color: 'var(--text)', font: 'inherit',
              fontSize: 'var(--font-md)', cursor: 'pointer',
            }}
          >
            <span style={{ display: 'flex', justifyContent: 'center', width: 20, flexShrink: 0, color: 'var(--text-dim)' }}>
              <Icon name="transcript" size={16} />
            </span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <ChatTitle title={chat.title} number={chat.number} />
              <span title={line} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'var(--font-xs)', color: 'var(--text-dim)' }}>
                {line}
              </span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)', flexShrink: 0, fontSize: 'var(--font-2xs)', color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
              {chat.schedules.length > 0 && <Badge>{t('schedules.badge')}</Badge>}
              {chat.owner === 'cli' && <Badge tone="accent">{t('cli.inUse')}</Badge>}
              {isWorking(mark) && <><BrailleSpinner />{t(`activity.${mark}`)}</>}
              {needsPerson(mark) && <><BlockedDot /><span style={{ color: mark === 'error' ? 'var(--danger)' : 'var(--warning)' }}>{t(`activity.${mark}`)}</span></>}
              {mark === 'idle' && unread && <><FinishedIndicator />{t('workspace:activeWindows.done')}</>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
