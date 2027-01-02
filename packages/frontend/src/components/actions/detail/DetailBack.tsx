import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../../hooks/useIsMobile';
import MobileBackButton from '../../frame/next/mobile/MobileBackButton';
import { useOpenThread } from '../../frame/next/useOpenThread';
import { Button } from '../../ui';

interface DetailBackProps {
  onBack: () => void;
  /** The thread the item is of; absent where there is none to open. */
  thread?: { id: number; title: string };
}

/**
 * From the detail that covers its list. On a phone, a row of its own that stays at the top while the detail scrolls: "‹",
 * and the way to the item's thread. In a narrow pane of a wide screen, the way back named, where the heading starts.
 */
export default function DetailBack({ onBack, thread }: DetailBackProps) {
  const { t } = useTranslation('workspace');
  const narrow = useIsMobile();
  const openThread = useOpenThread();
  if (!narrow) return <div className="action-detail-head"><Button size="sm" variant="ghost" onClick={onBack}>← {t('actions.detail.back')}</Button></div>;
  return (
    <div className="action-detail-up raised-surface">
      <MobileBackButton onBack={onBack} />
      {thread && (
        <Button size="sm" variant="ghost" onClick={() => openThread({ threadId: thread.id, title: thread.title })}>
          {t('actions.detail.openThread')}
        </Button>
      )}
    </div>
  );
}
