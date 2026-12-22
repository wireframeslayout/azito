import { useTranslation } from 'react-i18next';
import { formatSizeCompact } from '../../../utils/formatSize';
import { ToolbarButton } from '../../ui';
import { FailedUploadCard, RunningUploadCard } from '../../upload/UploadStatusCard';
import { isSameScope, type FileUploadFailure, type UploadOrigin, type UploadReason, type UploadScope } from './uploadItems';
import type { FileUploadBatch } from './FileUploadProvider';

interface FileUploadStatusProps {
  /** The tree this is shown under. */
  viewing: UploadScope;
  batch: FileUploadBatch | null;
  failures: FileUploadFailure[];
  onCancel: () => void;
  onRetry: (failures: FileUploadFailure[]) => void;
  onDismiss: () => void;
}

/** The upload below the tree: how far it is, and afterwards what was not sent and why. */
export function FileUploadStatus({ viewing, batch, failures, onCancel, onRetry, onDismiss }: FileUploadStatusProps) {
  const { t, i18n } = useTranslation('files');
  /** Said only when it goes (or went) somewhere other than the tree on screen. */
  const elsewhere = (origin: UploadOrigin): string | null => (isSameScope(origin, viewing) ? null : `${origin.serverName} · ${origin.destination}`);
  const reasonText = ({ code, message, limit }: UploadReason): string => {
    if (limit !== undefined) return t('upload.reasons.tooLargeLimit', { limit: formatSizeCompact(limit) });
    const key = `upload.reasons.${code}`;
    const own = code && i18n.exists(`files:${key}`) ? t(key) : message ?? t('upload.reasons.failed');
    // Where the copies are is only in the hub's words.
    return code === 'restore_failed' && message ? `${own} ${message}` : own;
  };
  const retryable = failures.filter((failure) => failure.item.type !== 'error');
  return <>
    {batch && <RunningUploadCard
      label={batch.total === null ? t('upload.checking') : t('upload.sendingTo', { name: batch.origin.pathApi.basename(batch.origin.destination) })}
      count={batch.total === null ? undefined : `${batch.completed} / ${batch.total}`}
      completed={batch.completed}
      total={batch.total || 1}
      progressLabel={t('upload.progress')}
      detail={elsewhere(batch.origin)}
      cancel={<ToolbarButton icon="close" label={t('upload.cancel')} onClick={onCancel} />}
    />}
    {failures.length > 0 && <FailedUploadCard
      title={t('upload.failures', { count: failures.length })}
      dismissLabel={t('upload.dismiss')}
      onDismiss={onDismiss}
      isSending={batch !== null}
      rows={failures.map((failure) => {
        const location = elsewhere(failure.origin);
        return {
          name: failure.item.path,
          reason: location ? `${location} — ${reasonText(failure.reason)}` : reasonText(failure.reason),
          retryLabel: t('upload.retryOne', { name: failure.item.path }),
          onRetry: failure.item.type !== 'error' ? () => onRetry([failure]) : undefined,
        };
      })}
      retryAll={retryable.length > 1 ? { label: t('upload.retryAll'), onRetry: () => onRetry(retryable) } : undefined}
    />}
  </>;
}
