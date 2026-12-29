import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../../ConfirmDialog';

interface OpenElsewhereNoticeProps {
  open: boolean;
  onOpenInCurrent: () => void;
  onClose: () => void;
}

export default function OpenElsewhereNotice({ open, onOpenInCurrent, onClose }: OpenElsewhereNoticeProps) {
  const { t } = useTranslation('workspace');
  return (
    <ConfirmDialog
      open={open}
      title={t('frame.openElsewhere.title')}
      message={t('frame.openElsewhere.message')}
      confirmLabel={t('frame.openElsewhere.open')}
      confirmVariant="primary"
      onConfirm={onOpenInCurrent}
      onCancel={onClose}
    />
  );
}
