import { useTranslation } from 'react-i18next';
import { formatSizeCompact } from '../../../utils/formatSize';
import { ToolbarButton } from '../../ui';
import { FailedUploadCard, RunningUploadCard } from '../../upload/UploadStatusCard';
import type { FileUploadFailure, UploadReason } from './uploadItems';
import type { FileUploadBatch } from './useFileUpload';

interface FileUploadStatusProps {
  batch: FileUploadBatch | null;
  failures: FileUploadFailure[];
  onCancel: () => void;
  onRetry: (failures: FileUploadFailure[]) => void;
  onDismiss: () => void;
}

/** The upload below the tree: how far it is, and afterwards what was not sent and why. */
export function FileUploadStatus({ batch, failures, onCancel, onRetry, onDismiss }: FileUploadStatusProps) {
  const { t, i18n } = useTranslation('files');
  const reasonText = ({ code, message, limit }: UploadReason): string => {
    if (limit !== undefined) return t('upload.reasons.tooLargeLimit', { limit: formatSizeCompact(limit) });
    const key = `upload.reasons.${code}`;
    return code && i18n.exists(`files:${key}`) ? t(key) : message ?? t('upload.reasons.failed');
  };
  const retryable = failures.filter((failure) => failure.item.type !== 'error');
  return <>
    {batch && <RunningUploadCard
      label={t('upload.sendingTo', { name: batch.folderName })}
      count={`${batch.completed} / ${batch.total}`}
      completed={batch.completed}
      total={batch.total}
      progressLabel={t('upload.progress')}
      cancel={<ToolbarButton icon="close" label={t('upload.cancel')} onClick={onCancel} />}
    />}
    {failures.length > 0 && <FailedUploadCard
      title={t('upload.failures', { count: failures.length })}
      dismissLabel={t('upload.dismiss')}
      onDismiss={onDismiss}
      isSending={batch !== null}
      rows={failures.map((failure) => ({
        name: failure.item.path,
        reason: reasonText(failure.reason),
        retryLabel: t('upload.retryOne', { name: failure.item.path }),
        onRetry: failure.item.type !== 'error' ? () => onRetry([failure]) : undefined,
      }))}
      retryAll={retryable.length > 1 ? { label: t('upload.retryAll'), onRetry: () => onRetry(retryable) } : undefined}
    />}
  </>;
}
