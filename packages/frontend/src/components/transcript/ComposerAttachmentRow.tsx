import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { attachmentMediaId, findAttachmentSpans, SHOWN_IMAGE_TYPES } from '@azito/shared';
import { formatSize } from '../../utils/formatSize';
import { Icon } from '../ui/Icon';
import { Spinner } from '../ui/Spinner';
import { attachmentFailureReason } from './attachmentFailureReason';
import { isGone, type ComposerAttachment, type StoredDraftAttachment } from './composerAttachments';
import { useMedia } from './mediaScope';

export interface ComposerAttachmentRowProps {
  attachments: readonly ComposerAttachment[];
  onRemove: (id: string) => void;
  /** What asking the hub for a file said; `size` once its bytes are here. */
  onChecked: (id: string, check: StoredDraftAttachment['check'], size: number | null) => void;
  /** A send has no answer yet: what it took is not to be changed. */
  disabled: boolean;
}

/** The ID the hub gives the bytes of a stored path by. */
function mediaIdOf(path: string): string {
  const [{ folder, name }] = findAttachmentSpans(path);
  return attachmentMediaId(folder, name);
}

/**
 * Asks the hub for an uploaded file this screen does not hold, and tells whether it is there. Nothing is asked for one
 * that is not uploaded yet.
 */
function useStoredFile(item: ComposerAttachment, onChecked: ComposerAttachmentRowProps['onChecked']) {
  const stored = item.status === 'stored' ? item : null;
  const wanted = stored !== null && !isGone(stored.check)
    && (stored.check !== 'ok' || (SHOWN_IMAGE_TYPES.has(stored.mediaType) && stored.previewUrl === null));
  const { load, retry } = useMedia(stored ? mediaIdOf(stored.path) : '', item.mediaType, wanted);
  useEffect(() => {
    if (load.status === 'error') onChecked(item.id, load.reason, null);
    if (load.status === 'ready') onChecked(item.id, 'ok', load.size);
  }, [load]);
  return { load, retry };
}

interface ChipProps {
  name: string;
  disabled: boolean;
  onRemove: () => void;
}

function RemoveButton({ name, disabled, onRemove }: ChipProps) {
  const { t } = useTranslation('transcript');
  return (
    <button type="button" className="reference-remove" disabled={disabled} aria-label={t('promptBar.attach.remove', { name })} onClick={onRemove}>
      <Icon name="close" size={14} />
    </button>
  );
}

/** A picture as a thumbnail: of the file held here, or of the one read back. */
function Thumbnail({ url, progress, ...chip }: ChipProps & { url: string | null; progress: number | null }) {
  const { t } = useTranslation('transcript');
  return (
    <li className="attachment-tile" title={chip.name}>
      {url ? <img src={url} alt={chip.name} /> : <span className="attachment-tile-wait" role="img" aria-label={t('media.loading')}><Spinner size={14} /></span>}
      {progress !== null && (
        <span className="attachment-tile-progress" role="progressbar" aria-label={t('promptBar.attach.uploadingName', { name: chip.name })} aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
          {progress}%
        </span>
      )}
      <RemoveButton {...chip} />
    </li>
  );
}

type ItemProps = Pick<ComposerAttachmentRowProps, 'onRemove' | 'onChecked' | 'disabled'> & { item: ComposerAttachment };

/** One attachment. One component for all its states, so that the focus stays on it when an upload ends. */
function AttachmentItem({ item, onRemove, onChecked, disabled }: ItemProps) {
  const { t } = useTranslation('transcript');
  const { load, retry } = useStoredFile(item, onChecked);
  const chip = { name: item.name, disabled: disabled && item.status === 'stored', onRemove: () => onRemove(item.id) };
  const isPicture = SHOWN_IMAGE_TYPES.has(item.mediaType);
  const progress = item.status === 'uploading' ? Math.floor(item.progress * 100) : null;
  const check = item.status === 'stored' ? item.check : null;
  const gone = check !== null && isGone(check);
  const unconfirmed = !gone && check !== null && check !== 'ok' && check !== 'checking';

  if (isPicture && item.status !== 'failed' && !gone && !unconfirmed) {
    return <Thumbnail {...chip} url={item.previewUrl ?? (load.status === 'ready' ? load.url : null)} progress={progress} />;
  }
  const tone = item.status === 'failed' ? ' is-failed' : gone || unconfirmed ? ' is-missing' : '';
  return (
    <li className={`reference-chip attachment-chip${tone}`}>
      {progress !== null ? <Spinner size={12} /> : <Icon name={item.status === 'failed' ? 'warning' : isPicture ? 'image' : 'file-text'} size={14} />}
      <span className="reference-name" title={item.name}>{item.name}</span>
      {item.status !== 'failed' && (progress !== null || check === 'ok') && item.size !== null && <span className="reference-state">{formatSize(item.size)}</span>}
      {check === 'checking' && <span className="reference-state">{t('promptBar.attach.checking')}</span>}
      {progress !== null && (
        <span className="reference-state" role="progressbar" aria-label={t('promptBar.attach.uploadingName', { name: item.name })} aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
          {progress}%
        </span>
      )}
      {item.status === 'failed' && (
        <span className="attachment-reason" role="alert">{t('promptBar.attach.failed', { reason: attachmentFailureReason(item.error, t) })}</span>
      )}
      {(gone || unconfirmed) && (
        <span className="attachment-reason" role="status">{t(gone ? 'promptBar.attach.unavailable' : 'promptBar.attach.unconfirmed')}</span>
      )}
      {unconfirmed && <button type="button" className="attachment-retry" onClick={retry}>{t('media.retry')}</button>}
      <RemoveButton {...chip} />
    </li>
  );
}

/** Under the input: what goes with the message, in the order it was attached. */
export function ComposerAttachmentRow({ attachments, onRemove, onChecked, disabled }: ComposerAttachmentRowProps) {
  const { t } = useTranslation('transcript');
  if (attachments.length === 0) return null;
  return (
    <ul className="attachment-list" aria-label={t('promptBar.attach.list')}>
      {attachments.map((item) => <AttachmentItem key={item.id} item={item} onRemove={onRemove} onChecked={onChecked} disabled={disabled} />)}
    </ul>
  );
}
