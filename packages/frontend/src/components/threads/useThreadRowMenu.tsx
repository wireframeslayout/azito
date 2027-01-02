import { useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
import { longPressStyle, useLongPress } from '../../hooks/useLongPress';
import ContextMenu, { type ContextMenuItem } from '../ContextMenu';
import { ActionSheet } from '../ui/ActionSheet';
import { Icon } from '../ui/Icon';
import ThreadFailureNotice from './ThreadFailureNotice';
import { useThreadActions, type ThreadActionTarget } from './useThreadActions';
import { useThreadArchive } from './useThreadArchive';

/** The row a menu was opened from, as it was then. */
export interface RowTarget {
  key: string;
  kind: 'thread' | 'chat';
  threadId: number;
  sessionId?: number;
  title: string;
  batch: ThreadActionTarget['batch'];
}

interface Menu {
  target: RowTarget;
  x: number;
  y: number;
  open: boolean;
}

interface RowMenuOptions {
  onOpen: (target: RowTarget) => void;
  onChanged: () => void;
  /** Archiving was chosen for the row: it is about to leave the list. */
  onArchive: (target: RowTarget) => void;
}

/** The menu of the thread list's rows. What it opens and what it reports outlives the row it was opened from. */
export function useThreadRowMenu({ onOpen, onChanged, onArchive }: RowMenuOptions) {
  const { t } = useTranslation('workspace');
  const isMobile = useIsMobile();
  const archive = useThreadArchive(onChanged);
  const { itemsFor, dialog } = useThreadActions({ archive, onChanged });
  const longPress = useLongPress();
  const [menu, setMenu] = useState<Menu | null>(null);

  const openAt = (target: RowTarget, x: number, y: number) => setMenu({ target, x, y, open: true });
  /** Under the element: for the keyboard and the "⋯". */
  const openUnder = (target: RowTarget, element: HTMLElement) => {
    const { left, bottom } = element.getBoundingClientRect();
    openAt(target, left, bottom);
  };
  const close = () => setMenu((now) => now && { ...now, open: false });

  const items = (target: RowTarget): ContextMenuItem[] => {
    const open = { label: t('thread.open'), icon: <Icon name="external-link" size={14} />, onClick: () => onOpen(target) };
    if (target.kind === 'chat') return [open];
    const { rename, copyLink, archiving } = itemsFor({ id: target.threadId, title: target.title, archivedAt: null, batch: target.batch });
    return [
      open,
      ...(rename ? [rename] : []),
      copyLink,
      ...(archiving ? [{ ...archiving, onClick: () => { onArchive(target); archiving.onClick(); } }] : []),
    ];
  };

  /** What a row takes to open its menu by the pointer and the finger. */
  const rowProps = (target: RowTarget) => ({
    ...longPress((x, y) => openAt(target, x, y)),
    style: longPressStyle,
    onContextMenu: (event: MouseEvent) => {
      // A long press that was already taken as one.
      if (event.defaultPrevented) return;
      event.preventDefault();
      openAt(target, event.clientX, event.clientY);
    },
  });

  let drawn: ReactNode = null;
  if (menu && isMobile) {
    drawn = <ActionSheet open={menu.open} onClose={close} title={menu.target.title || `#${menu.target.threadId}`} items={items(menu.target)} />;
  } else if (menu?.open) {
    drawn = createPortal(
      <ContextMenu
        menu={{ x: menu.x, y: menu.y, label: t('thread.menu'), items: items(menu.target) }}
        onClose={close}
      />,
      document.body,
    );
  }

  return {
    isOpen: menu?.open === true,
    rowProps,
    openUnder,
    notice: <ThreadFailureNotice archive={archive} parent={null} />,
    overlays: <>{drawn}{dialog}</>,
  };
}
