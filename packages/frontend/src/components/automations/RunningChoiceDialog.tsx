import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { Button } from '../ui';

interface RunningChoiceDialogProps {
  /** `disable`: it is off already, and closing keeps the runs going. `delete`: closing deletes nothing. */
  purpose: 'disable' | 'delete';
  count: number;
  onKeep: () => void;
  onStop: () => void;
  onCancel: () => void;
}

/** What becomes of the runs at work. */
export default function RunningChoiceDialog({ purpose, count, onKeep, onStop, onCancel }: RunningChoiceDialogProps) {
  const { t } = useTranslation('automations');
  return (
    <Modal
      title={t('running.title', { count })}
      open
      onClose={onCancel}
      maxWidth={440}
      hideCancel={purpose === 'disable'}
      actions={(
        <>
          <Button variant="danger" onClick={onStop}>{t(purpose === 'delete' ? 'running.stopAndDelete' : 'running.stop')}</Button>
          <Button variant="primary" autoFocus onClick={onKeep}>{t(purpose === 'delete' ? 'running.keepAndDelete' : 'running.keep')}</Button>
        </>
      )}
    >
      <p className="automation-meta">{t(purpose === 'delete' ? 'running.deleteMessage' : 'running.disableMessage')}</p>
    </Modal>
  );
}
