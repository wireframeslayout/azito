import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { Button, ResponsiveDialog } from '../../ui';
import { invertDiff } from './diffModel';
import { WikiDiff } from './WikiDiff';
import type { DiffLine } from './wikiTypes';

interface RevertDialogProps {
  /** The page as last seen against the page now. */
  changes: DiffLine[];
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** Shows what going back does before it does it: lines that leave, and lines that come back. */
export function RevertDialog({ changes, busy, onConfirm, onClose }: RevertDialogProps) {
  const { t } = useTranslation(['wiki', 'common']);
  const mobile = useIsMobile();
  const back = invertDiff(changes);
  const count = (type: DiffLine['type']): number => back.filter((line) => line.type === type).length;
  return (
    <ResponsiveDialog mobile={mobile} title={t('revert.title')} onClose={onClose} maxWidth={640}>
      <div className="wiki-stack">
        <p className="wiki-dim">{t('revert.summary', { removed: count('remove'), restored: count('add') })}</p>
        <WikiDiff lines={back} label={t('revert.title')} />
        <div className="wiki-row wiki-end">
          <Button size="sm" onClick={onClose}>{t('common:actions.cancel')}</Button>
          <Button size="sm" variant="danger" loading={busy} onClick={onConfirm}>{t('revert.confirm')}</Button>
        </div>
      </div>
    </ResponsiveDialog>
  );
}
