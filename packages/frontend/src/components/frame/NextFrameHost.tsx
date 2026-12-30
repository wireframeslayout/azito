import { Suspense, lazy, useEffect, useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState, LoadingState } from '../ui';
import { useWorkspaceTargets } from '../../hooks/useWorkspaceTargets';
import { FrameErrorBoundary } from './FrameErrorBoundary';
import OpenElsewhereNotice from './next/OpenElsewhereNotice';
import { useReturnToCurrentFrame } from './useReturnToCurrentFrame';

const NextFrame = lazy(() => import('./next/NextFrame'));

function NextFrameFailure({ onShown }: { onShown: (shown: boolean) => void }) {
  const { t } = useTranslation('workspace');
  const returnToCurrent = useReturnToCurrentFrame();
  useEffect(() => {
    onShown(true);
    return () => onShown(false);
  }, [onShown]);
  return (
    <div role="alert">
      <EmptyState
        title={t('frame.failed.title')}
        description={t('frame.failed.description')}
        action={(
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 'var(--space-2)' }}>
            <Button variant="primary" onClick={returnToCurrent}>{t('frame.next.back')}</Button>
            <Button onClick={() => window.location.reload()}>{t('frame.failed.reload')}</Button>
          </div>
        )}
      />
    </div>
  );
}

/** What has to happen even when the new screen's own file cannot be loaded or drawn. */
export default function NextFrameHost() {
  const { setActiveTabId } = useWorkspaceTargets();
  const [failed, setFailed] = useState(false);

  // The current screen leaves its tab behind: it would count as watched, and its completion would not be announced.
  // Before the new screen's own effects (it may be drawn in the same pass), which name the tab it has selected.
  useLayoutEffect(() => { setActiveTabId(null); }, [setActiveTabId]);

  return (
    <>
      <FrameErrorBoundary fallback={<NextFrameFailure onShown={setFailed} />}>
        <Suspense fallback={<LoadingState />}>
          <NextFrame />
        </Suspense>
      </FrameErrorBoundary>
      <OpenElsewhereNotice newScreenFailed={failed} />
    </>
  );
}
