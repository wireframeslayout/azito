import { useTranslation } from 'react-i18next';
import { Button, EmptyState } from '../../../ui';

/** A tab that cannot be shown: what happened, and the way to close it. */
export default function UnknownTab({ message, onClose }: { message: string; onClose: () => void }) {
  const { t } = useTranslation('workspace');
  return <EmptyState title={message} action={<Button onClick={onClose}>{t('frame.next.tabs.closeTab')}</Button>} />;
}
