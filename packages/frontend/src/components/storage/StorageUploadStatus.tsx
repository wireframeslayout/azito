import { useTranslation } from 'react-i18next';
import { Button } from '../ui';
import { FailedUploadCard, RunningUploadCard } from '../upload/UploadStatusCard';
import type { UploadFailure, UploadPreview, UploadProgress } from './useStorageUpload';

interface StorageUploadStatusProps {
  progress: UploadProgress | null;
  previews: UploadPreview[];
  failures: UploadFailure[];
  /** Stops after the file being sent. */
  onCancel: () => void;
  onRetry: (failures: UploadFailure[]) => void;
  onDismissFailures: () => void;
}

/** An upload while it runs, and afterwards what it could not send. */
export function StorageUploadStatus({ progress, previews, failures, onCancel, onRetry, onDismissFailures }: StorageUploadStatusProps) {
  const { t } = useTranslation('storage');
  // The folder only matters once the list holds failures of uploads to different ones.
  const isMixed = new Set(failures.map((failure) => failure.destination)).size > 1;
  const retryable = failures.filter((failure) => failure.item.type !== 'error');
  return <>
    {progress && <RunningUploadCard
      showIcon
      label={t('list.uploadProgress', { completed: progress.completed, total: progress.total })}
      completed={progress.completed}
      total={progress.total}
      progressLabel={t('toolbar.upload')}
      detail={progress.current}
      previews={previews}
      cancel={<Button size="sm" variant="ghost" type="button" disabled={progress.isCancelled} onClick={onCancel}>{t(progress.isCancelled ? 'list.cancelling' : 'list.cancelUpload')}</Button>}
    />}
    {failures.length > 0 && <FailedUploadCard
      title={t('list.uploadFailures', { count: failures.length })}
      dismissLabel={t('list.dismissFailures')}
      onDismiss={onDismissFailures}
      isSending={progress !== null}
      rows={failures.map((failure) => ({
        name: `${isMixed ? `/${failure.destination}` : ''}${failure.item.path}`,
        reason: failure.error,
        retryLabel: t('list.retryOne', { name: failure.item.path }),
        onRetry: failure.item.type !== 'error' ? () => onRetry([failure]) : undefined,
      }))}
      retryAll={retryable.length > 1 ? { label: t('list.retryAll'), onRetry: () => onRetry(retryable) } : undefined}
    />}
  </>;
}
