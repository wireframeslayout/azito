import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useIsReadOnly } from '../../../../hooks/useAuthSelf';
import { useMobileStatusPortalNode } from '../../../../hooks/useMobileShellPortalNode';
import { useToastClearance } from '../../../../hooks/useToastClearance';
import { useOptionalActionStore } from '../../../actions/useWaitingItems';
import { Icon } from '../../../ui/Icon';
import ActionsCount from '../sidebar/ActionsCount';
import { DESTINATIONS, type Destination } from './destinations';

export const navButtonId = (id: Destination): string => `next-mobile-nav-${id}`;

/** Keeps toasts above the menu, also when it comes back after having given up its place. */
function useToastAbove(bar: React.RefObject<HTMLElement | null>, drawn: boolean): void {
  const [, remeasure] = useState(0);
  useEffect(() => {
    if (!drawn) return;
    const observer = new ResizeObserver(() => remeasure((n) => n + 1));
    observer.observe(bar.current!);
    return () => observer.disconnect();
  }, [bar, drawn]);
  useToastClearance(bar, drawn);
}

interface MobileNavProps {
  current: Destination | null;
  /** Inside a conversation or an item to answer, which have the whole height. */
  hidden: boolean;
  onChoose: (id: Destination) => void;
}

/**
 * The menu at the bottom of a narrow screen, in the slot under the content: the content gets shorter by it. The slot gives
 * up its place to an on-screen keyboard, and the menu gives it up to a terminal's row of keys (mobileFrame.css).
 */
export default function MobileNav({ current, hidden, onChoose }: MobileNavProps) {
  const { t } = useTranslation('workspace');
  const slot = useMobileStatusPortalNode();
  const readOnly = useIsReadOnly();
  const actionStore = useOptionalActionStore();
  const bar = useRef<HTMLElement>(null);
  useToastAbove(bar, slot !== null);
  // A `read` device makes nothing.
  const places = DESTINATIONS.filter((place) => !(readOnly && place.id === 'newThread'));

  return slot && createPortal(
    <nav ref={bar} className="next-mobile-nav" hidden={hidden} aria-label={t('frame.next.mobile.nav.label')}>
      {places.map(({ id, icon, labelKey }) => (
        <button
          key={id}
          id={navButtonId(id)}
          type="button"
          className="next-mobile-nav-item"
          aria-current={current === id ? 'page' : undefined}
          aria-haspopup={id === 'menu' ? 'dialog' : undefined}
          onClick={() => onChoose(id)}
        >
          <span className="next-mobile-nav-icon">
            <Icon name={icon} size={20} />
          </span>
          <span className="next-mobile-nav-label">{t(labelKey)}</span>
          {id === 'actions' && actionStore && !readOnly && <ActionsCount store={actionStore} className="next-mobile-nav-badge next-mobile-nav-count" hidesZero />}
        </button>
      ))}
    </nav>,
    slot,
  );
}
