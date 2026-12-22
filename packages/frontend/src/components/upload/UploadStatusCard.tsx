import type { ReactNode } from 'react';
import { Button, ToolbarButton } from '../ui';
import { Icon } from '../ui/Icon';

export interface RunningUploadView {
  /** Announced to screen readers when it changes. */
  label: string;
  /** Shown beside the label when the label does not carry the count itself. */
  count?: string;
  completed: number;
  total: number;
  progressLabel: string;
  detail?: string | null;
  previews?: Array<{ url: string; name: string }>;
  /** The button that stops the upload. */
  cancel: ReactNode;
  showIcon?: boolean;
}

export interface FailedUploadRow {
  name: string;
  reason: string;
  retryLabel: string;
  /** Absent when sending it again cannot help. */
  onRetry?: () => void;
}

export interface FailedUploadView {
  title: string;
  rows: FailedUploadRow[];
  dismissLabel: string;
  onDismiss: () => void;
  isSending: boolean;
  retryAll?: { label: string; onRetry: () => void };
}

/** An upload while it runs: what, how far, and the way to stop it. */
export function RunningUploadCard({ label, count, completed, total, progressLabel, detail, previews = [], cancel, showIcon = false }: RunningUploadView) {
  return (
    <div className="upload-card">
      <div className="upload-card-head">
        {showIcon && <Icon name="upload" size={16} style={{ color: 'var(--accent)' }} />}
        <span role="status" className="upload-card-status">
          <span>{label}</span>
          {count && <span className="upload-card-count">{count}</span>}
        </span>
        {cancel}
      </div>
      <progress max={total} value={completed} aria-label={progressLabel} />
      {detail && <div className="upload-card-detail">{detail}</div>}
      {previews.length > 0 && <div className="upload-previews">{previews.map((image) => <img key={image.url} src={image.url} alt={image.name} />)}</div>}
    </div>
  );
}

/** What an upload could not send, why, and the way to send it again. */
export function FailedUploadCard({ title, rows, dismissLabel, onDismiss, isSending, retryAll }: FailedUploadView) {
  return (
    <div role="alert" className="upload-card">
      <div className="upload-card-head">
        <Icon name="warning" size={16} style={{ color: 'var(--danger)' }} />
        <span>{title}</span>
        <ToolbarButton icon="close" label={dismissLabel} onClick={onDismiss} />
      </div>
      <ul className="upload-failures">
        {rows.map((row, index) => <li key={index}>
          <div>{row.name}<small>{row.reason}</small></div>
          {row.onRetry && <ToolbarButton icon="refresh" disabled={isSending} label={row.retryLabel} onClick={row.onRetry} />}
        </li>)}
      </ul>
      {retryAll && <div className="dialog-actions"><Button size="sm" type="button" disabled={isSending} onClick={retryAll.onRetry}>{retryAll.label}</Button></div>}
    </div>
  );
}
