import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useIsReadOnly } from '../../../../hooks/useAuthSelf';
import { usePressedTarget } from '../../../../hooks/usePressedTarget';
import { getHealthLevel, useServerResourcesContext } from '../../../../hooks/useServerResources';
import { paths } from '../../../../paths';
import { useOpenGlobalSearch } from '../../../search/GlobalSearch';
import { ResourceDropdownContent } from '../../../statusbar/ResourceDropdown';
import { BottomSheet } from '../../../ui/BottomSheet';
import { Button } from '../../../ui/Button';
import { Icon, type IconName } from '../../../ui/Icon';
import { UsageBody, useUsage } from '../../../UsageDropdown';
import { useReturnToCurrentFrame } from '../../useReturnToCurrentFrame';
import NextActiveWindows from '../sidebar/NextActiveWindows';
import SidebarNav from '../sidebar/SidebarNav';
import { SIDEBAR_ITEMS } from '../sidebar/sidebarItems';
import { useOpenTab } from '../useOpenTab';

const ENVIRONMENTS = SIDEBAR_ITEMS.filter((item) => 'action' in item && item.action === 'addEnvironment');

function MenuRow({ icon, label, expanded, onClick }: { icon: IconName; label: string; expanded?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="next-sidebar-link row-hover" aria-expanded={expanded} onClick={onClick}>
      <Icon name={icon} size={16} />
      <span>{label}</span>
      {expanded !== undefined && (
        <span className="next-mobile-menu-chevron"><Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} /></span>
      )}
    </button>
  );
}

/** A row that unfolds in place: a sheet over the sheet would be one more thing for "back" to close. */
function Unfolding({ icon, label, children }: { icon: IconName; label: string; children: () => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <MenuRow icon={icon} label={label} expanded={open} onClick={() => setOpen(!open)} />
      {open && <div className="next-mobile-menu-unfolded">{children()}</div>}
    </>
  );
}

function Usage() {
  const usage = useUsage(true);
  return <UsageBody {...usage} />;
}

function ServerHealth() {
  const servers = useServerResourcesContext();
  return servers.map((server) => (
    <ResourceDropdownContent
      key={server.serverName}
      serverName={server.serverName}
      health={getHealthLevel(server.measurement)}
      unavailable={server.unavailable}
    />
  ));
}

interface MobileMenuSheetProps {
  open: boolean;
  onClose: () => void;
  /** Closes the sheet, then opens: the sheet is not left behind in the history. */
  onCloseThen: (action: () => void) => void;
  onAddEnvironment: () => void;
}

/** What the sidebar holds besides the threads, for a narrow screen. */
export default function MobileMenuSheet({ open, onClose, onCloseThen, onAddEnvironment }: MobileMenuSheetProps) {
  const { t } = useTranslation(['workspace', 'common']);
  const navigate = useNavigate();
  const openSearch = useOpenGlobalSearch();
  const openTab = useOpenTab();
  const returnToCurrent = useReturnToCurrentFrame();
  const readOnly = useIsReadOnly();
  const pressGuard = usePressedTarget();

  return (
    <BottomSheet open={open} onClose={onClose} label={t('frame.next.mobile.nav.menu')} holdsHeightWhilePressed>
      <div className="next-mobile-menu" data-mobile-layer {...pressGuard}>
        <div className="next-mobile-menu-rows">
          <MenuRow icon="search" label={t('frame.next.search')} onClick={() => onCloseThen(() => openSearch())} />
        </div>
        <SidebarNav items={ENVIRONMENTS} through={onCloseThen} onAddEnvironment={readOnly ? null : onAddEnvironment} />
        <div className="next-mobile-menu-rows">
          <MenuRow icon="settings" label={t('frame.next.settings')} onClick={() => onCloseThen(() => navigate(paths.settings()))} />
          <MenuRow icon="archive" label={t('frame.next.threads.viewArchive')} onClick={() => onCloseThen(() => openTab('thread-archive', {}))} />
        </div>
        <NextActiveWindows through={onCloseThen} />
        <div className="next-mobile-menu-rows">
          <Unfolding icon="chip" label={t('frame.next.mobile.usage')}>{() => <Usage />}</Unfolding>
          <Unfolding icon="servers" label={t('workspace:mobile.serverHealth')}>{() => <ServerHealth />}</Unfolding>
        </div>
        <div className="next-sidebar-foot">
          <Button onClick={() => onCloseThen(returnToCurrent)}>
            <Icon name="arrow-left" size={14} />
            {t('frame.next.back')}
          </Button>
        </div>
      </div>
    </BottomSheet>
  );
}
