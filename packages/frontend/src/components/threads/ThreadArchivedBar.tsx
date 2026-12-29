import { useTranslation } from 'react-i18next';
import { useIsReadOnly } from '../../hooks/useAuthSelf';
import { Button } from '../ui';
import { Icon } from '../ui/Icon';

interface ThreadArchivedBarProps {
  onRestore: () => void;
  busy: boolean;
}

/** Stands where one writes in an archived thread. */
export default function ThreadArchivedBar({ onRestore, busy }: ThreadArchivedBarProps) {
  const { t } = useTranslation('workspace');
  const readOnly = useIsReadOnly();
  return (
    <div className="thread-archived-bar" role="note">
      <Icon name="archive" size={16} />
      <span>{t('thread.archivedThread')}</span>
      {!readOnly && <Button size="sm" onClick={onRestore} loading={busy}>{t('thread.restore')}</Button>}
    </div>
  );
}
