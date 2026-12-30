import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { usePressedTarget } from '../../../../hooks/usePressedTarget';
import SidebarThreads from '../sidebar/SidebarThreads';
import { useKeptScroll } from '../sidebar/useKeptScroll';
import { focusWhenUsable } from '../tabs/focusWhenUsable';
import type { ActiveTab } from './activeTabStore';
import { navButtonId } from './MobileNav';

/** The list has the whole screen: many more than the sidebar's column shows at first. */
const FIRST_LISTED = 30;

interface MobileThreadListProps {
  shown: boolean;
  activeTab: ActiveTab | null;
  scrollTop: RefObject<number>;
}

/** The threads over the whole of a narrow screen. Kept while not shown, so that it comes back where it was. */
export default function MobileThreadList({ shown, activeTab, scrollTop }: MobileThreadListProps) {
  const { t } = useTranslation('workspace');
  const pressGuard = usePressedTarget();
  const scroll = useKeptScroll<HTMLElement>(scrollTop);

  return (
    <section
      className={shown ? 'next-mobile-list is-shown' : 'next-mobile-list'}
      aria-label={t('frame.next.mobile.list')}
      inert={!shown}
      {...pressGuard}
      {...scroll}
    >
      {/* The row pressed leaves with the list: the keyboard goes to the menu's button for it. */}
      <SidebarThreads first={FIRST_LISTED} viewedTab={activeTab ?? undefined} onOpen={() => focusWhenUsable(() => document.getElementById(navButtonId('threads')))} />
    </section>
  );
}
