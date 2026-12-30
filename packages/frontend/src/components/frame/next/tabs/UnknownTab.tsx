import { useTranslation } from 'react-i18next';
import { Button, EmptyState } from '../../../ui';

/** A tab that cannot be shown: what happened, and the way to close it where it can be closed. */
export default function UnknownTab({ message, detail, onClose }: { message: string; detail?: string; onClose?: () => void }) {
  const { t } = useTranslation('workspace');
  return <EmptyState title={message} description={detail} action={onClose && <Button onClick={onClose}>{t('frame.next.tabs.closeTab')}</Button>} />;
}
