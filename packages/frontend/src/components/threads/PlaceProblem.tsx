import { useTranslation } from 'react-i18next';
import { Button, EmptyState, LoadingState, Notice } from '../ui';
import type { Place, ThreadPlace } from './useThreadPlace';

/**
 * Why nothing of a place can be shown, or null when it can. `needsFolder`: what is shown is of a folder of a server.
 * `onSettings`: where a folder that is missing can be registered.
 */
export function usePlaceProblem(place: Place | undefined, context: ThreadPlace, needsFolder: boolean, onSettings?: () => void) {
  const { t } = useTranslation('workspace');
  const toSettings = onSettings && <Button size="sm" onClick={onSettings}>{t('projectTab.toSettings')}</Button>;
  const retry = <Button size="sm" onClick={context.retry}>{t('threadFiles.retry')}</Button>;
  if (context.project === 'none') return <EmptyState title={t('threadFiles.chooseProject')} />;
  if (context.project === 'loading') return <LoadingState />;
  if (context.project === 'failed') {
    return <Notice tone="danger" role="alert" sub={context.error} action={retry} style={{ margin: 'var(--space-2)' }}>{t('threadFiles.projectFailed')}</Notice>;
  }
  if (context.project === 'missing') return <EmptyState title={t('threadFiles.projectMissing')} />;
  if (!needsFolder) return null;
  if (!context.servers.some((row) => row.workingDirectory)) return <EmptyState title={t('threadFiles.noServer')} action={toSettings} />;
  if (place!.serverName !== undefined && !context.server?.workingDirectory) return <EmptyState title={t('threadFiles.serverMissing', { server: place!.serverName })} action={toSettings} />;
  return null;
}
