import { useRef, type CSSProperties, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { useIsReadOnly } from '../../../../hooks/useAuthSelf';
import { useIsMobile } from '../../../../hooks/useIsMobile';
import { usePressedTarget } from '../../../../hooks/usePressedTarget';
import { matchSettingsPath, paths } from '../../../../paths';
import ReadScopeGate from '../../../ReadScopeGate';
import ThreadTree from '../../../threads/ThreadTree';
import { Button } from '../../../ui/Button';
import { Icon } from '../../../ui/Icon';
import { IconButton } from '../../../ui/IconButton';
import { MenuButton } from '../../../ui/MenuButton';
import { useOpenTab } from '../useOpenTab';
import { useReturnToCurrentFrame } from '../../useReturnToCurrentFrame';
import NextActiveWindows from './NextActiveWindows';
import SidebarNav from './SidebarNav';

/** The settings button while the settings are open: inline, over the button's own inline colors. */
const LIT_STYLE: CSSProperties = { color: 'var(--accent)', background: 'var(--selected-bg-strong)' };

export interface NextSidebarProps {
  onSearch: () => void;
  onAddEnvironment: () => void;
  /** Given by the column, which can be folded away. */
  collapse?: { onCollapse: () => void; ref: Ref<HTMLButtonElement> };
  /** Called when something was opened that may not change the location. */
  onOpen?: () => void;
}

/** What the new screen's sidebar holds, in a column or in a sheet. */
export default function NextSidebar({ onSearch, onAddEnvironment, collapse, onOpen }: NextSidebarProps) {
  const { t } = useTranslation('workspace');
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const readOnly = useIsReadOnly();
  const returnToCurrent = useReturnToCurrentFrame();
  const onSettings = matchSettingsPath(pathname) !== null;
  const pressGuard = usePressedTarget();
  const isMobile = useIsMobile();
  const openTab = useOpenTab();
  const threadsHead = useRef<HTMLDivElement>(null);

  return (
    <div className="next-sidebar-body" {...pressGuard}>
      <div className="next-sidebar-top">
        <div className="next-sidebar-brand">
          <h2>azito</h2>
          <p>{t('frame.next.title')}</p>
        </div>
        <IconButton type="button" title={t('frame.next.search')} aria-label={t('frame.next.search')} onClick={onSearch}>
          <Icon name="search" size={16} />
        </IconButton>
        <IconButton
          type="button"
          title={t('frame.next.settings')}
          aria-label={t('frame.next.settings')}
          aria-current={onSettings ? 'page' : undefined}
          // IconButton takes a given class in place of its own, so both are named.
          className={onSettings ? 'icon-btn raised-surface' : 'icon-btn'}
          style={onSettings ? LIT_STYLE : undefined}
          onClick={() => navigate(paths.settings())}
        >
          <Icon name="settings" size={16} />
        </IconButton>
        {collapse && (
          <IconButton ref={collapse.ref} type="button" title={t('frame.next.collapse')} aria-label={t('frame.next.collapse')} onClick={collapse.onCollapse}>
            <Icon name="panel-left-close" size={16} />
          </IconButton>
        )}
      </div>
      <SidebarNav onAddEnvironment={readOnly ? null : onAddEnvironment} onOpen={onOpen} />
      <div className="next-sidebar-threads">
        <div ref={threadsHead} className="next-sidebar-heading">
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
          <ThreadTree onOpen={onOpen} fallbackFocus={() => threadsHead.current!.querySelector('button')} />
        </ReadScopeGate>
      </div>
      <NextActiveWindows onOpen={onOpen} />
      <div className="next-sidebar-foot">
        <Button onClick={returnToCurrent}>
          <Icon name="arrow-left" size={14} />
          {t('frame.next.back')}
        </Button>
      </div>
    </div>
  );
}
