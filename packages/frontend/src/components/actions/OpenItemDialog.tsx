import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
import { ResponsiveDialog, VisibleText } from '../ui';
import { itemTitle, type WaitingItem } from './actionTypes';

/** All of what a row cuts short. Its detail has no screen yet. */
export default function OpenItemDialog({ item, onClose }: { item: WaitingItem; onClose: () => void }) {
  const { t } = useTranslation('workspace');
  const mobile = useIsMobile();
  return (
    <ResponsiveDialog mobile={mobile} title={t('actions.title')} onClose={onClose} maxWidth={480}>
      <div className="action-dialog">
        <p className="action-dialog-title"><VisibleText text={itemTitle(item)} /></p>
        {item.choices.length > 0 && (
          <ul aria-label={t('actions.choices')}>
            {item.choices.map((choice) => <li key={choice.id}><VisibleText text={choice.label} /></li>)}
          </ul>
        )}
        <p className="action-dialog-note">{t('actions.answerElsewhere')}</p>
      </div>
    </ResponsiveDialog>
  );
}
