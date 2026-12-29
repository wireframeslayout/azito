import { Suspense, lazy } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useMobileShellPortalNode } from '../../hooks/useMobileShellPortalNode';
import { Button } from '../ui/Button';
import { FrameErrorBoundary } from './FrameErrorBoundary';
import { useReturnToCurrentFrame } from './useReturnToCurrentFrame';

const NextSidebarRoot = lazy(() => import('./next/sidebar/NextSidebarRoot'));

/** Only the way back: a column in the sidebar's place, or a thin row on a narrow screen. Styled here: its own file is gone. */
function NextSidebarFailure() {
  const { t } = useTranslation('workspace');
  const returnToCurrent = useReturnToCurrentFrame();
  const isMobile = useIsMobile();
  const slot = useMobileShellPortalNode();
  const content = (
    <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', flexShrink: 0, padding: 'var(--space-2)', background: 'var(--bg-card)' }}>
      <Button onClick={returnToCurrent}>{t('frame.next.back')}</Button>
    </div>
  );
  if (!isMobile) return content;
  return slot && createPortal(content, slot);
}

/** The new screen's sidebar, loaded and failing on its own, apart from the content. */
export default function NextSidebarHost() {
  return (
    <FrameErrorBoundary fallback={<NextSidebarFailure />}>
      <Suspense fallback={null}>
        <NextSidebarRoot />
      </Suspense>
    </FrameErrorBoundary>
  );
}
