import type { ReactNode, RefObject, SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
import { pressValue, usePressGuard } from '../../hooks/usePressGuard';
import { useWorkspaceCatalog } from '../../hooks/useWorkspaceCatalog';
import type { ContextMenuItem } from '../ContextMenu';
import MobileBackButton from '../frame/next/mobile/MobileBackButton';
import { Badge } from '../ui';
import ActivityButton from './activity/ActivityButton';
import type { ActivityHost } from './activity/threadActivityContext';
import type { RemoveThrough } from '../frame/next/tabs/tabTypes';
import ThreadMenu, { type ConversationRight } from './ThreadMenu';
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
  menuRef: RefObject<HTMLDivElement | null>;
  conversationItems: ContextMenuItem[] | null;
  /** See `ThreadMenu`. */
  openRight: ConversationRight | null;
  /** "+", where the tabs inside have no row and the conversations none either. */
  plus: ReactNode;
  /** See `ThreadMenu`. */
  closeThrough: (through: RemoveThrough) => void;
}

/** A button of the header may be another one when the click comes: what stands beside it comes and goes. */
function HeaderItem({ name, children }: { name: string; children: ReactNode }) {
  return <span className="thread-header-item" data-press={pressValue('header', name)}>{children}</span>;
}

export default function ThreadHeader({ thread, shown, archive, onChanged, activity, isVisible, menuRef, conversationItems, openRight, plus, closeThrough }: ThreadHeaderProps) {
  const { t } = useTranslation('workspace');
  const narrow = useIsMobile();
  const { allProjects } = useWorkspaceCatalog();
  const project = thread.projectId === null
    ? t('frame.next.threads.crossProject')
    : allProjects.find((p) => p.id === thread.projectId)?.name;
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
      {narrow && <MobileBackButton />}
      <h2 className="thread-title" title={thread.title}>
        {!narrow && <span className="thread-number">#{thread.id}</span>}
        <span className="thread-name">{thread.title}</span>
        {narrow && <span className="thread-sub">{[`#${thread.id}`, project].filter(Boolean).join(' · ')}</span>}
      </h2>
      {thread.archivedAt !== null && <Badge>{t('thread.archived')}</Badge>}
      {plus && <HeaderItem name="add">{plus}</HeaderItem>}
      <HeaderItem name="activity"><ActivityButton key={thread.id} host={activity} isVisible={isVisible} /></HeaderItem>
      <HeaderItem name="menu">
        <div ref={menuRef} className="thread-header-item">
          <ThreadMenu thread={thread} shown={shown} archive={archive} onChanged={onChanged} conversationItems={conversationItems} openRight={openRight} open={activity.open} closeThrough={closeThrough} />
        </div>
      </HeaderItem>
    </header>
  );
}
