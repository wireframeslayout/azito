import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAgentActivity } from '../../../../hooks/useAgentActivity';
import { useChatSessions } from '../../../../hooks/useChatSessions';
import { useThreads } from '../../../../hooks/useThreads';
import ReadScopeGate from '../../../ReadScopeGate';
import { buildThreadTree } from '../../../threads/threadList';
import ThreadMark from '../../../threads/ThreadMark';
import { markSources, waitingInAll } from '../../../threads/threadSignals';
import ThreadTree from '../../../threads/ThreadTree';
import { Icon } from '../../../ui/Icon';
import { MenuButton } from '../../../ui/MenuButton';
import { useOpenTab } from '../useOpenTab';

/** What waits in the threads, automations apart: said on their heading. */
function WaitingInThreads() {
  const { threads } = useThreads();
  const chats = useChatSessions();
  const { entries, finishedEntries } = useAgentActivity();
  const tree = useMemo(() => buildThreadTree(threads, chats).filter((node) => !node.thread.automation), [threads, chats]);
  const sources = useMemo(() => markSources(entries, finishedEntries), [entries, finishedEntries]);
  return <ThreadMark signals={waitingInAll(tree, sources)} />;
}

/** The threads with their heading, in the sidebar's column. */
export default function SidebarThreads() {
  const { t } = useTranslation('workspace');
  const openTab = useOpenTab();
  const head = useRef<HTMLDivElement>(null);

  return (
    <div className="next-sidebar-threads">
      <div ref={head} className="next-sidebar-heading">
        <h3>{t('frame.next.threads.label')}</h3>
        <WaitingInThreads />
        <MenuButton
          label={t('frame.next.threads.menu')}
          className="icon-btn"
          items={[{ label: t('frame.next.threads.viewArchive'), icon: <Icon name="archive" size={14} />, onClick: () => openTab('thread-archive', {}) }]}
        >
          <Icon name="more" size={16} />
        </MenuButton>
      </div>
      <ReadScopeGate compact>
        <ThreadTree fallbackFocus={() => head.current!.querySelector('button')} />
      </ReadScopeGate>
    </div>
  );
}
