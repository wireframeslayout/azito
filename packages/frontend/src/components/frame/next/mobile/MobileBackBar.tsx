import { useTranslation } from 'react-i18next';
import { Icon } from '../../../ui/Icon';
import { MenuButton } from '../../../ui/MenuButton';
import type { RemoveThrough } from '../tabs/tabTypes';
import MobileBackButton from './MobileBackButton';
import { useCloseAfterBack } from './useCloseAfterBack';

interface MobileBackBarProps {
  title: string;
  /** Absent where the tab cannot be closed. */
  onClose?: (through: RemoveThrough) => void;
  /** Where closing leaves one: the list, or one "back" from the tab of this number. */
  leavesTo: 'list' | number;
  /** The tab's second way to close, with what ends what it shows. */
  end?: { label: string; onEnd: () => void };
}

/** In place of the row of tabs on a narrow screen: "back", what is on screen, and the ways to close it. */
export default function MobileBackBar({ title, onClose, leavesTo, end }: MobileBackBarProps) {
  const { t } = useTranslation('workspace');
  const closing = useCloseAfterBack();
  const items = [
    ...(onClose ? [{ label: t('frame.next.tabs.closeTab'), onClick: () => onClose(leavesTo === 'list' ? closing.toList : closing.back(leavesTo)) }] : []),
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
