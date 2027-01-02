import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../../hooks/useIsMobile';
import MobileBackButton from '../../frame/next/mobile/MobileBackButton';
import { Button } from '../../ui';

/** From the detail that covers its list: "‹" on a phone, and the way named in a narrow pane of a wide screen. */
export default function DetailBack({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation('workspace');
  const narrow = useIsMobile();
  if (narrow) return <MobileBackButton onBack={onBack} />;
  return <Button size="sm" variant="ghost" onClick={onBack}>← {t('actions.detail.back')}</Button>;
}
