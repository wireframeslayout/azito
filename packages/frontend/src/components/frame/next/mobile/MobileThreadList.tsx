import { useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsReadOnly } from '../../../../hooks/useAuthSelf';
import { usePressedTarget } from '../../../../hooks/usePressedTarget';
import { useToastClearance } from '../../../../hooks/useToastClearance';
import { useOpenGlobalSearch } from '../../../search/GlobalSearch';
import ReadScopeGate from '../../../ReadScopeGate';
import ThreadTree from '../../../threads/ThreadTree';
import { Icon } from '../../../ui/Icon';
import { MenuButton } from '../../../ui/MenuButton';
import NextActiveWindows from '../sidebar/NextActiveWindows';
import { useClosedSections } from '../sidebar/useSidebarLayout';
import { useKeptScroll } from '../sidebar/useKeptScroll';
import { focusWhenUsable } from '../tabs/focusWhenUsable';
import { useOpenTab } from '../useOpenTab';
import type { ActiveTab } from './activeTabStore';

/** The list has the whole screen: many more than the sidebar's column shows at first. */
const FIRST_LISTED = 30;

/** The row pressed leaves with the list: the keyboard goes to what it opened. */
const focusOpened = (): void => focusWhenUsable(() => document.querySelector<HTMLElement>('.next-frame-content .next-tab-panel:not([inert])'));

interface MobileThreadListProps {
  shown: boolean;
  activeTab: ActiveTab | null;
  scrollTop: RefObject<number>;
}

/** The threads over the whole of a narrow screen. Kept while not shown, so that it comes back where it was. */
export default function MobileThreadList({ shown, activeTab, scrollTop }: MobileThreadListProps) {
  const { t } = useTranslation('workspace');
  const pressGuard = usePressedTarget();
  const scroll = useKeptScroll(scrollTop, shown);
  const openSearch = useOpenGlobalSearch();
  const openTab = useOpenTab();
  const readOnly = useIsReadOnly();
  const sections = useClosedSections();
  const search = useRef<HTMLButtonElement>(null);
  const pinned = useRef<HTMLDivElement>(null);
  useToastClearance(pinned, shown);

  return (
    <section
      className={shown ? 'next-mobile-list is-shown' : 'next-mobile-list'}
      aria-label={t('frame.next.mobile.list')}
      inert={!shown}
      {...pressGuard}
    >
      <header className="next-mobile-list-head">
        <h2>{t('frame.next.threads.label')}</h2>
        <button ref={search} type="button" className="icon-btn" aria-label={t('frame.next.search')} title={t('frame.next.search')} onClick={() => openSearch(search.current)}>
          <Icon name="search" size={20} />
        </button>
      </header>
      <div className="next-mobile-list-scroll" {...scroll}>
        <ReadScopeGate compact>
          <ThreadTree
            onOpen={focusOpened}
            viewedTab={activeTab ?? undefined}
            first={FIRST_LISTED}
            fallbackFocus={() => search.current}
            sections={{
              ...sections,
              threadsMenu: (
                <MenuButton
                  label={t('frame.next.threads.menu')}
                  className="icon-btn"
                  asSheet
                  items={[{ label: t('frame.next.threads.viewArchive'), icon: <Icon name="archive" size={14} />, onClick: () => { openTab('thread-archive', {}); focusOpened(); } }]}
                >
                  <Icon name="more" size={16} />
                </MenuButton>
              ),
              onAddAutomation: readOnly ? undefined : () => { openTab('automation', {}); focusOpened(); },
            }}
          />
        </ReadScopeGate>
      </div>
      <div ref={pinned} className="next-mobile-list-pinned">
        <NextActiveWindows pinnedUnderList />
      </div>
    </section>
  );
}
