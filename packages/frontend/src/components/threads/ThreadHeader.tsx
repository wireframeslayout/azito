import { useTranslation } from 'react-i18next';
import { Badge } from '../ui';
import ActivityButton from './activity/ActivityButton';
import type { ActivityHost } from './activity/threadActivityContext';
import ThreadMenu from './ThreadMenu';
import type { ThreadDetail } from './threadTypes';
import type { ThreadArchive } from './useThreadArchive';

interface ThreadHeaderProps {
  thread: ThreadDetail;
  shown: number | null;
  archive: ThreadArchive;
  onChanged: () => void;
  activity: ActivityHost;
  /** Whether the thread's tab is seen. */
  isVisible: boolean;
}

export default function ThreadHeader({ thread, shown, archive, onChanged, activity, isVisible }: ThreadHeaderProps) {
  const { t } = useTranslation('workspace');
  return (
    <header className="thread-header">
      <h2 className="thread-title" title={thread.title}>
        <span className="thread-number">#{thread.id}</span>
        <span className="thread-name">{thread.title}</span>
      </h2>
      {thread.archivedAt !== null && <Badge>{t('thread.archived')}</Badge>}
      <ActivityButton key={thread.id} host={activity} isVisible={isVisible} />
      <ThreadMenu thread={thread} shown={shown} archive={archive} onChanged={onChanged} open={activity.open} />
    </header>
  );
}
