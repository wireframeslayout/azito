import { useTranslation } from 'react-i18next';
import { useAgentActivity } from '../../../hooks/useAgentActivity';
import { useChatSessions } from '../../../hooks/useChatSessions';
import { useWorkspaceTargets } from '../../../hooks/useWorkspaceTargets';
import { useOpenThread } from '../../frame/next/useOpenThread';
import { VisibleText } from '../../ui';
import { Icon } from '../../ui/Icon';
import { ListRow } from '../../ui/ListRow';
import WindowActivityIndicator, { BlockedDot } from '../../ui/WindowActivityIndicator';
import { markSources } from '../threadSignals';
import ActivitySection from './ActivitySection';
import { runningItems, type RunningItem } from './runningItems';
import type { ActivityHost } from './threadActivityContext';

const ICONS = { conversation: 'transcript', subthread: 'fork', run: 'play' } as const;

interface SectionProps {
  host: ActivityHost;
  onOpened: () => void;
}

export default function RunningSection({ host, onOpened }: SectionProps) {
  const { t } = useTranslation(['workspace', 'chat']);
  const chats = useChatSessions();
  const { entries, finishedEntries } = useAgentActivity();
  const openThread = useOpenThread();
  const { onOpenTask } = useWorkspaceTargets();
  const { data, error, refresh } = host.detail;
  const items = data ? runningItems(data, chats, markSources(entries, finishedEntries)) : [];

  const nameOf = ({ kind, title, number, id }: RunningItem): string => {
    if (kind === 'run') return t('threadActivity.currentRun');
    return title || (kind === 'conversation' ? t('chat:untitled', { number }) : `#${id}`);
  };
  const openerOf = (item: RunningItem): (() => void) | undefined => {
    const projectId = data?.projectId;
    const open = item.kind === 'conversation' ? () => host.selectConversation(item.id)
      : item.kind === 'subthread' ? () => openThread({ threadId: item.id, title: item.title })
        : onOpenTask && typeof projectId === 'number' ? () => onOpenTask(host.threadId, projectId) : null;
    return open ? () => { onOpened(); open(); } : undefined;
  };

  return (
    <ActivitySection
      name="running"
      threadId={host.threadId}
      title={t('threadActivity.section.running')}
      count={data ? items.length : null}
      loading={!data}
      error={error?.error ?? null}
      onRetry={refresh}
      emptyText={data && items.length === 0 ? t('threadActivity.none') : null}
    >
      <ul className="activity-list">
        {items.map((item) => (
          <ListRow
            key={`${item.kind}:${item.id}`}
            size="sm"
            iconTone="plain"
            className={item.state === 'working' ? 'aw-row-working' : undefined}
            icon={<Icon name={ICONS[item.kind]} size={14} />}
            title={<span title={nameOf(item)}><VisibleText text={nameOf(item)} oneLine /></span>}
            chips={item.state === 'working'
              ? <><WindowActivityIndicator status="working" /><span className="sr-only">{t('threadActivity.working')}</span></>
              : <span className="activity-waiting"><BlockedDot />{t('threadActivity.waiting')}</span>}
            onClick={openerOf(item)}
          />
        ))}
      </ul>
    </ActivitySection>
  );
}
