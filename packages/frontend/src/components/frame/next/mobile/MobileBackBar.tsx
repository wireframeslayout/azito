import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { historyIndex } from '../history/historyIndex';
import { markerOf } from './BackCloses';
import { Icon } from '../../../ui/Icon';
import { MenuButton } from '../../../ui/MenuButton';
import MobileBackButton from './MobileBackButton';
import { useMobileLayers } from './useMobileLayers';

/** Once the history has moved, and what follows from that has been drawn. */
const afterPop = (action: () => void): void => window.addEventListener('popstate', () => setTimeout(action), { once: true });

interface MobileBackBarProps {
  title: string;
  /** Absent where the tab cannot be closed. */
  onClose?: () => void;
  /** The tab's second way to close, with what ends what it shows. */
  end?: { label: string; onEnd: () => void };
}

/** In place of the row of tabs on a narrow screen: "back", what is on screen, and the ways to close it. */
export default function MobileBackBar({ title, onClose, end }: MobileBackBarProps) {
  const { t } = useTranslation('workspace');
  const { back } = useMobileLayers();
  const latestLeave = useRef<(close: () => void) => void>(undefined!);
  // Closed only once "back" has left it: closed first, its neighbour in a row nobody sees would come up. A tab with an
  // edit asks before it goes, and stays where it is when told to.
  const leaveAndClose = (close: () => void) => {
    // With nothing behind, "back" is the list, which is gone to without a step in the history.
    if (historyIndex() === 0) close();
    else afterPop(close);
    back();
  };
  latestLeave.current = leaveAndClose;
  // The sheet of the menu has an entry of its own, which is left first: "back" from it would close the sheet alone.
  const closeAfterBack = (close: () => void) => {
    if (markerOf((window.history.state as { usr?: unknown } | null)?.usr) === null) leaveAndClose(close);
    else afterPop(() => latestLeave.current(close));
  };
  const items = [
    ...(onClose ? [{ label: t('frame.next.tabs.closeTab'), onClick: () => closeAfterBack(onClose) }] : []),
    ...(end ? [{ label: end.label, danger: true, onClick: end.onEnd }] : []),
  ];
  return (
    <div className="mobile-back-bar">
      <MobileBackButton />
      <span className="mobile-back-title">{title}</span>
      {items.length > 0 && (
        <MenuButton label={t('frame.next.mobile.backBar.menu')} className="icon-btn mobile-back-more" asSheet items={items}>
          <Icon name="more" size={16} />
        </MenuButton>
      )}
    </div>
  );
}
