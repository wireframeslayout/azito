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
import { useSteadyRows } from './steadyRows';
import { openFrom } from './openFrom';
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
  const { shown } = useSteadyRows(data ? runningItems(data, chats, markSources(entries, finishedEntries)) : null);
  const items = shown ?? [];

  const nameOf = ({ kind, title, number, id }: RunningItem): string => {
    if (kind === 'run') return t('threadActivity.currentRun');
    return title || (kind === 'conversation' ? t('chat:untitled', { number }) : `#${id}`);
  };
  const openerOf = (item: RunningItem): (() => void) | undefined => {
    const projectId = data?.projectId;
    if (item.kind === 'conversation') {
      const panelId = host.panelId('conversations', { threadId: host.threadId });
      return () => openFrom(onOpened, () => host.selectConversation(item.id), panelId);
    }
    if (item.kind === 'subthread') return () => openFrom(onOpened, () => openThread({ threadId: item.id, title: item.title, focus: true }));
    if (data?.run?.engine === 'steps') {
      const run = { threadId: host.threadId, runId: item.id };
      return () => openFrom(onOpened, () => host.open('workflow', run), host.panelId('workflow', run));
    }
    // It opens in the current screen, which takes the focus by itself.
    return onOpenTask && typeof projectId === 'number' ? () => openFrom(onOpened, () => onOpenTask(host.threadId, projectId)) : undefined;
  };

  return (
    <ActivitySection
      name="running"
      title={t('threadActivity.section.running')}
      count={shown ? items.length : null}
      loading={!data}
      error={error?.error ?? null}
      onRetry={refresh}
      emptyText={shown && items.length === 0 ? t('threadActivity.none') : null}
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
