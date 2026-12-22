import type { KeyboardEventHandler, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState, LoadingState } from '../ui';
import { ViewerBar, type ViewerBarProps } from './ViewerBar';

/** The bar plus the area under it, on the shared background. */
export function ViewerFrame({ children, onKeyDown, ...bar }: ViewerBarProps & { children: ReactNode; onKeyDown?: KeyboardEventHandler<HTMLElement> }) {
  return <section className="viewer" onKeyDown={onKeyDown}><ViewerBar {...bar} /><div className="viewer-body">{children}</div></section>;
}

export function ViewerLoading() {
  const { t } = useTranslation('files');
  return <div role="status"><LoadingState message={t('preview.loading')} /></div>;
}

/** A file that cannot be shown: why, and the way out (download it). */
export function ViewerUnavailable({ title, description, onDownload }: { title: string; description?: string; onDownload?: () => void }) {
  const { t } = useTranslation('files');
  return <div role="alert"><EmptyState title={title} description={description} action={onDownload && <Button onClick={onDownload}>{t('explorer.download')}</Button>} /></div>;
}
