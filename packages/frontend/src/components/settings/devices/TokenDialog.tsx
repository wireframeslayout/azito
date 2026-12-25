import { useTranslation } from 'react-i18next';
import Modal from '../../Modal';
import { Button, CopyableCommand, Notice } from '../../ui';

/** A re-issued token, shown this once. */
export default function TokenDialog({ name, token, onClose }: { name: string; token: string; onClose: () => void }) {
  const { t } = useTranslation(['settings', 'common']);
  return (
    <Modal title={t('devices.newTokenTitle', { name })} open onClose={onClose} hideCancel maxWidth={480}
      actions={<Button variant="primary" onClick={onClose}>{t('common:actions.close')}</Button>}>
      <Notice tone="warning" style={{ marginBottom: 'var(--space-3)' }}>{t('devices.newTokenOnce')}</Notice>
      <CopyableCommand command={token} />
    </Modal>
  );
}
