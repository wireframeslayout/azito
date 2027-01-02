import { useTranslation } from 'react-i18next';
import { Icon } from '../../../ui/Icon';
import { useMobileLayers } from './useMobileLayers';
import './mobileBack.css';

/** "Back" at the top left of a narrow screen: the same step as the browser's. */
interface MobileBackButtonProps {
  /** Given where "back" stays on the screen (an item over its list). */
  onBack?: () => void;
}

export default function MobileBackButton({ onBack }: MobileBackButtonProps) {
  const { t } = useTranslation('workspace');
  const { back } = useMobileLayers();
  const label = t('frame.next.mobile.back');
  return (
    <button type="button" className="icon-btn mobile-back" aria-label={label} title={label} data-mobile-back onClick={onBack ?? back}>
      <Icon name="chevron-left" size={20} />
    </button>
  );
}
