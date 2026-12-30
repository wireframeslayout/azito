import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../../../hooks/useIsMobile';
import ReadScopeGate from '../../../ReadScopeGate';
import ThreadTree, { type ViewedTab } from '../../../threads/ThreadTree';
import { Icon } from '../../../ui/Icon';
import { MenuButton } from '../../../ui/MenuButton';
import { useOpenTab } from '../useOpenTab';

interface SidebarThreadsProps {
  /** Called when something was asked to open. */
  onOpen?: () => void;
  /** Given by a list that covers the tabs. */
  viewedTab?: ViewedTab;
  /** See `ThreadTree`. */
  first?: number;
}

/** The threads with their heading, in the sidebar's column or over a narrow screen. */
export default function SidebarThreads({ onOpen, viewedTab, first }: SidebarThreadsProps) {
  const { t } = useTranslation('workspace');
  const isMobile = useIsMobile();
  const openTab = useOpenTab();
  const head = useRef<HTMLDivElement>(null);

  return (
    <div className="next-sidebar-threads">
      <div ref={head} className="next-sidebar-heading">
        <h3>{t('frame.next.threads.label')}</h3>
        <MenuButton
          label={t('frame.next.threads.menu')}
          className="icon-btn"
          asSheet={isMobile}
          items={[{ label: t('frame.next.threads.viewArchive'), onClick: () => { openTab('thread-archive', {}); onOpen?.(); } }]}
        >
          <Icon name="more" size={16} />
        </MenuButton>
      </div>
      <ReadScopeGate compact>
        <ThreadTree onOpen={onOpen} viewedTab={viewedTab} first={first} fallbackFocus={() => head.current!.querySelector('button')} />
      </ReadScopeGate>
    </div>
  );
}
