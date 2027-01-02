import { useEffect, type MutableRefObject } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { paths } from '../../../../paths';
import { useOpenActions } from '../useOpenActions';
import { useOpenNewThread } from '../useOpenNewThread';
import { useActiveTab } from './activeTabStore';
import { useOptionalActionStore } from '../../../actions/useWaitingItems';
import { currentDestination, hidesBottomMenu, type Destination } from './destinations';
import MobileMenuSheet from './MobileMenuSheet';
import MobileNav from './MobileNav';
import MobileThreadList from './MobileThreadList';
import { MENU_SHEET } from './mobileLayers';
import { useListUnderneath, useUnpromptedList } from './useLayerHistory';
import { useFocusWhenListed } from './useFocusWhenListed';
import { useMobileLayers } from './useMobileLayers';
import './mobileFrame.css';

interface MobileFrameProps {
  onAddEnvironment: () => void;
  /** Kept true while the menu is open, also over the moment a widened screen takes it away. */
  menuOpenRef: MutableRefObject<boolean>;
  listScrollTop: MutableRefObject<number>;
}

/** The narrow screen's frame: the menu at the bottom, the list of threads and the sheet of all else. */
export default function MobileFrame({ onAddEnvironment, menuOpenRef, listScrollTop }: MobileFrameProps) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const layers = useMobileLayers();
  const activeTab = useActiveTab();
  const openActions = useOpenActions();
  const actionStore = useOptionalActionStore();
  const openNewThread = useOpenNewThread();
  useUnpromptedList(activeTab?.tabCount ?? null);
  useListUnderneath(activeTab?.tabCount ?? null);
  useFocusWhenListed(activeTab?.tabCount ?? null, layers.list);

  const menuOpen = layers.sheet === MENU_SHEET;
  useEffect(() => { menuOpenRef.current = menuOpen; }, [menuOpen, menuOpenRef]);

  const choose: Record<Destination, () => void> = {
    threads: layers.showList,
    // Pressed again on the screen it names, with an item over its list: back to the list. The list is asked, and not the
    // history, which is told of the item only a moment after it is drawn.
    actions: () => {
      if (currentDestination(layers, pathname, activeTab?.kind ?? null) === 'actions' && actionStore?.closeCover()) return;
      openActions({});
    },
    newThread: () => openNewThread({}),
    projects: () => navigate(paths.projects()),
    menu: () => layers.openSheet(MENU_SHEET),
  };

  return (
    <>
      <MobileThreadList shown={layers.list} activeTab={activeTab} scrollTop={listScrollTop} />
      <MobileMenuSheet open={menuOpen} onClose={layers.closeSheet} onCloseThen={layers.closeSheetThen} onAddEnvironment={onAddEnvironment} />
      <MobileNav
        current={currentDestination(layers, pathname, activeTab?.kind ?? null)}
        hidden={hidesBottomMenu(layers, pathname, activeTab?.kind ?? null)}
        onChoose={(id) => choose[id]()} />
    </>
  );
}
