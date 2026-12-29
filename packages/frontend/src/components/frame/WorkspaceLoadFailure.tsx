import { useTranslation } from 'react-i18next';
import { Button, EmptyState } from '../ui';

/** In place of the current screen when its file cannot be loaded. The chosen frame is saved, so a reload brings it. */
export default function WorkspaceLoadFailure() {
  const { t } = useTranslation('workspace');
  return (
    <div role="alert">
      <EmptyState
        title={t('frame.loadFailed.title')}
        description={t('frame.loadFailed.description')}
        action={<Button variant="primary" onClick={() => window.location.reload()}>{t('frame.failed.reload')}</Button>}
      />
    </div>
  );
}
