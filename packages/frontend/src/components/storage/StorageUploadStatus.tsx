import { useTranslation } from 'react-i18next';
import { Button, ToolbarButton } from '../ui';
import { Icon } from '../ui/Icon';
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
  return <>
    {progress && <RunningUpload progress={progress} previews={previews} onCancel={onCancel} />}
    {failures.length > 0 && <FailedUpload failures={failures} isSending={progress !== null} onRetry={onRetry} onDismiss={onDismissFailures} />}
  </>;
}

function RunningUpload({ progress, previews, onCancel }: { progress: UploadProgress; previews: UploadPreview[]; onCancel: () => void }) {
  const { t } = useTranslation('storage');
  const { completed, total, current, isCancelled } = progress;
  return (
    <div className="upload-card">
      <div className="upload-card-head">
        <Icon name="upload" size={16} style={{ color: 'var(--accent)' }} />
        <span role="status">{t('list.uploadProgress', { completed, total })}</span>
        <Button size="sm" variant="ghost" type="button" disabled={isCancelled} onClick={onCancel}>{t(isCancelled ? 'list.cancelling' : 'list.cancelUpload')}</Button>
      </div>
      <progress max={total} value={completed} aria-label={t('toolbar.upload')} />
      {current && <div className="upload-card-detail">{current}</div>}
      {previews.length > 0 && <div className="upload-previews">{previews.map((image) => <img key={image.url} src={image.url} alt={image.name} />)}</div>}
    </div>
  );
}

function FailedUpload({ failures, isSending, onRetry, onDismiss }: { failures: UploadFailure[]; isSending: boolean; onRetry: (failures: UploadFailure[]) => void; onDismiss: () => void }) {
  const { t } = useTranslation('storage');
  // The folder only matters once the list holds failures of uploads to different ones.
  const isMixed = new Set(failures.map((failure) => failure.destination)).size > 1;
  const retryable = failures.filter((failure) => failure.item.type !== 'error');
  return (
    <div role="alert" className="upload-card">
      <div className="upload-card-head">
        <Icon name="warning" size={16} style={{ color: 'var(--danger)' }} />
        <span>{t('list.uploadFailures', { count: failures.length })}</span>
        <ToolbarButton icon="close" label={t('list.dismissFailures')} onClick={onDismiss} />
      </div>
      <ul className="upload-failures">
        {failures.map((failure, index) => <li key={index}>
          <div>{isMixed ? `/${failure.destination}` : ''}{failure.item.path}<small>{failure.error}</small></div>
          {failure.item.type !== 'error' && <ToolbarButton icon="refresh" disabled={isSending} label={t('list.retryOne', { name: failure.item.path })} onClick={() => onRetry([failure])} />}
        </li>)}
      </ul>
      {retryable.length > 1 && <div className="dialog-actions"><Button size="sm" type="button" disabled={isSending} onClick={() => onRetry(retryable)}>{t('list.retryAll')}</Button></div>}
    </div>
  );
}
