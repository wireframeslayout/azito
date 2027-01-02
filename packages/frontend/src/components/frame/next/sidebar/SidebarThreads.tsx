import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import ReadScopeGate from '../../../ReadScopeGate';
import ThreadTree from '../../../threads/ThreadTree';
import { Icon } from '../../../ui/Icon';
import { MenuButton } from '../../../ui/MenuButton';
import { useOpenTab } from '../useOpenTab';

/** The threads with their heading, in the sidebar's column. */
export default function SidebarThreads() {
  const { t } = useTranslation('workspace');
  const openTab = useOpenTab();
  const head = useRef<HTMLDivElement>(null);

  return (
    <div className="next-sidebar-threads">
      <div ref={head} className="next-sidebar-heading">
        <h3>{t('frame.next.threads.label')}</h3>
        <MenuButton
          label={t('frame.next.threads.menu')}
          className="icon-btn"
          items={[{ label: t('frame.next.threads.viewArchive'), onClick: () => openTab('thread-archive', {}) }]}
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
