import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';
import { WindowAttachmentError } from '../../lib/windowAttachment';
import type { AttachmentFailure } from '../../hooks/useWindowAttachments';
import { formatSize } from '../../utils/formatSize';

interface AttachmentStatusProps {
  progress: { done: number; total: number };
  failures: AttachmentFailure[];
  onDismissFailures: () => void;
}

/** Codes the server answers that have their own text; any other `error` (a host that is not supported, ...) is already the reason in words. */
const KNOWN_CODES = ['too_large', 'empty', 'no_file', 'window_not_found', 'agent_unreachable', 'agent_outdated', 'unsafe_folder'];

const UNSAFE_FOLDER_PROBLEMS = ['link', 'not_directory', 'missing', 'open_permissions', 'outside'];

/** A folder the server refused, with what to do about it where that is known: `open_permissions` is what a drive mounted into WSL (`/mnt/c`) always looks like. */
function unsafeFolderReason(error: WindowAttachmentError, t: TFunction<'transcript'>): string {
  const detail = error.detail ?? '';
  return error.problem !== undefined && UNSAFE_FOLDER_PROBLEMS.includes(error.problem)
    ? t(`promptBar.attach.error.unsafe_folder_${error.problem}`, { detail })
    : t('promptBar.attach.error.unsafe_folder', { detail });
}

function reasonOf({ error }: AttachmentFailure, t: TFunction<'transcript'>): string {
  if (!(error instanceof WindowAttachmentError)) return t('promptBar.attach.error.network', { message: error.message });
  if (error.code === 'too_large' && error.maxBytes !== undefined) return t('promptBar.attach.error.too_large', { size: formatSize(error.maxBytes) });
  if (error.code === 'unsafe_folder') return unsafeFolderReason(error, t);
  return KNOWN_CODES.includes(error.code) ? t(`promptBar.attach.error.${error.code}`) : error.code;
}

/** The upload progress line (a polite status) and the failed files (an alert) above the prompt bar's input row. */
export function AttachmentStatus({ progress, failures, onDismissFailures }: AttachmentStatusProps) {
  const { t } = useTranslation('transcript');
  return (
    <>
      <div role="status" aria-live="polite" style={progress.total > 0 ? { marginTop: 'var(--space-2)', fontSize: 'var(--font-xs)', color: 'var(--text-dim)' } : undefined}>
        {progress.total > 0 && t('promptBar.attach.uploading', { done: progress.done, total: progress.total })}
      </div>
      {failures.length > 0 && (
        <div role="alert" style={{ marginTop: 'var(--space-2)', display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', fontSize: 'var(--font-xs)', color: 'var(--danger)' }}>
          <ul style={{ flex: 1, minWidth: 0, margin: 0, padding: 0, listStyle: 'none', overflowWrap: 'anywhere' }}>
            {failures.map((failure, i) => (
              <li key={`${failure.fileName}-${i}`}>{t('promptBar.attach.failed', { name: failure.fileName, reason: reasonOf(failure, t) })}</li>
            ))}
          </ul>
          <IconButton size="sm" onClick={onDismissFailures} title={t('promptBar.attach.dismiss')} aria-label={t('promptBar.attach.dismiss')}>
            <Icon name="close" size={14} />
          </IconButton>
        </div>
      )}
    </>
  );
}
