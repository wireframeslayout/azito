import type { ReactNode, Ref, RefObject, SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { pressValue, usePressGuard } from '../../hooks/usePressGuard';
import type { ContextMenuItem } from '../ContextMenu';
import { Badge } from '../ui';
import { Icon } from '../ui/Icon';
import ActivityButton from './activity/ActivityButton';
import type { ActivityHost } from './activity/threadActivityContext';
import ThreadMenu from './ThreadMenu';
import type { ThreadDetail } from './threadTypes';
import type { ThreadArchive } from './useThreadArchive';

interface ThreadHeaderProps {
  thread: ThreadDetail;
  shown: number | null;
  archive: ThreadArchive;
  onChanged: () => void;
  activity: ActivityHost;
  /** Whether the thread's tab is seen. */
  isVisible: boolean;
  /** Where the conversation's buttons go on a narrow screen. */
  buttonsRef: Ref<HTMLSpanElement>;
  menuRef: RefObject<HTMLDivElement | null>;
  conversationItems: ContextMenuItem[] | null;
  /** "+", where the tabs inside have no row and the conversations none either. */
  plus: ReactNode;
  /** Opens the list of the screen's tabs, where they have no row; absent where they have one. */
  onOpenTabList?: () => void;
}

/** A button of the header may be another one when the click comes: what stands beside it comes and goes. */
function HeaderItem({ name, children }: { name: string; children: ReactNode }) {
  return <span className="thread-header-item" data-press={pressValue('header', name)}>{children}</span>;
}

export default function ThreadHeader({ thread, shown, archive, onChanged, activity, isVisible, buttonsRef, menuRef, conversationItems, plus, onOpenTabList }: ThreadHeaderProps) {
  const { t } = useTranslation('workspace');
  const guard = usePressGuard(() => {});
  // Events reach a portal's parents too: a dialog or menu opened from the header judges its own presses.
  const own = <E extends SyntheticEvent>(handler: (event: E) => void) => (event: E) => {
    if (event.currentTarget.contains(event.target as Node)) handler(event);
  };
  const { onPointerDownCapture, onPointerCancelCapture, onKeyDownCapture, onClickCapture } = guard.handlers;
  return (
    <header
      className="thread-header"
      onPointerDownCapture={own(onPointerDownCapture)}
      onPointerCancelCapture={onPointerCancelCapture}
      onKeyDownCapture={own(onKeyDownCapture)}
      onClickCapture={own(onClickCapture)}
    >
      <h2 className="thread-title" title={thread.title}>
        <span className="thread-number">#{thread.id}</span>
        <span className="thread-name">{thread.title}</span>
      </h2>
      {thread.archivedAt !== null && <Badge>{t('thread.archived')}</Badge>}
      <span ref={buttonsRef} className="thread-header-item" />
      {plus && <HeaderItem name="add">{plus}</HeaderItem>}
      {onOpenTabList && (
        <HeaderItem name="tabs">
          <button type="button" className="icon-btn toolbar-btn thread-menu" title={t('frame.next.mobile.tabs.open')} aria-label={t('frame.next.mobile.tabs.open')} onClick={onOpenTabList}>
            <Icon name="chevrons-up-down" size={16} />
          </button>
        </HeaderItem>
      )}
      <HeaderItem name="activity"><ActivityButton key={thread.id} host={activity} isVisible={isVisible} /></HeaderItem>
      <HeaderItem name="menu">
        <div ref={menuRef} className="thread-header-item">
          <ThreadMenu thread={thread} shown={shown} archive={archive} onChanged={onChanged} conversationItems={conversationItems} open={activity.open} />
        </div>
      </HeaderItem>
    </header>
  );
}
