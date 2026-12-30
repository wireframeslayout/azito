import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useAgentActivity } from '../../../../hooks/useAgentActivity';
import { useIsReadOnly } from '../../../../hooks/useAuthSelf';
import { useChatSessions } from '../../../../hooks/useChatSessions';
import { useMobileStatusPortalNode } from '../../../../hooks/useMobileShellPortalNode';
import { useThreads } from '../../../../hooks/useThreads';
import { useToastClearance } from '../../../../hooks/useToastClearance';
import { useOptionalActionStore } from '../../../actions/useWaitingItems';
import { buildThreadTree } from '../../../threads/threadList';
import ThreadMark from '../../../threads/ThreadMark';
import { markSources, waitingInAll } from '../../../threads/threadSignals';
import { Icon } from '../../../ui/Icon';
import ActionsCount from '../sidebar/ActionsCount';
import { DESTINATIONS, type Destination } from './destinations';

export const navButtonId = (id: Destination): string => `next-mobile-nav-${id}`;

/** The replies and questions of all the threads. */
function ThreadsMark() {
  const { threads } = useThreads();
  const chats = useChatSessions();
  const { entries, finishedEntries } = useAgentActivity();
  const tree = useMemo(() => buildThreadTree(threads, chats), [threads, chats]);
  const sources = useMemo(() => markSources(entries, finishedEntries), [entries, finishedEntries]);
  return <ThreadMark signals={waitingInAll(tree, sources)} />;
}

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

/**
 * The menu at the bottom of a narrow screen, in the slot under the content: the content gets shorter by it. The slot gives
 * up its place to an on-screen keyboard, and the menu gives it up to a terminal's row of keys (mobileFrame.css).
 */
export default function MobileNav({ current, onChoose }: { current: Destination | null; onChoose: (id: Destination) => void }) {
  const { t } = useTranslation('workspace');
  const slot = useMobileStatusPortalNode();
  const readOnly = useIsReadOnly();
  const actionStore = useOptionalActionStore();
  const bar = useRef<HTMLElement>(null);
  useToastAbove(bar, slot !== null);
  // A `read` device makes nothing.
  const places = DESTINATIONS.filter((place) => !(readOnly && place.id === 'newThread'));

  return slot && createPortal(
    <nav ref={bar} className="next-mobile-nav" aria-label={t('frame.next.mobile.nav.label')}>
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
          {id === 'threads' && <span className="next-mobile-nav-badge"><ThreadsMark /></span>}
          {id === 'actions' && actionStore && !readOnly && <ActionsCount store={actionStore} className="next-mobile-nav-badge next-mobile-nav-count" hidesZero />}
        </button>
      ))}
    </nav>,
    slot,
  );
}
