import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsReadOnly } from '../../hooks/useAuthSelf';
import { useToastClearance } from '../../hooks/useToastClearance';
import { Button } from '../ui';
import { Icon } from '../ui/Icon';

interface ThreadArchivedBarProps {
  onRestore: () => void;
  busy: boolean;
  /** It is the one on screen: the toasts are kept above it. */
  shown: boolean;
}

/** Stands where one writes in an archived thread. */
export default function ThreadArchivedBar({ onRestore, busy, shown }: ThreadArchivedBarProps) {
  const { t } = useTranslation('workspace');
  const readOnly = useIsReadOnly();
  const bar = useRef<HTMLDivElement>(null);
  useToastClearance(bar, shown);
  return (
    <div ref={bar} className="thread-archived-bar" role="note">
      <Icon name="archive" size={16} />
      <span>{t('thread.archivedThread')}</span>
      {!readOnly && <Button size="sm" onClick={onRestore} loading={busy}>{t('thread.restore')}</Button>}
    </div>
  );
}
