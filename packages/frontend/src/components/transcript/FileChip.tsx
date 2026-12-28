import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatSize } from '../../utils/formatSize';
import { Icon } from '../ui/Icon';
import AttachmentPreviewDialog from './AttachmentPreviewDialog';
import { saveUrl, useMedia } from './mediaScope';
import { attachmentPreviewKind } from './previewKind';
import type { MediaBlock } from './transcriptTypes';

/**
 * A file of a conversation that is not shown as a picture: its name and size. It opens a preview where one can show it
 * read only, is saved otherwise, and says so when it is gone.
 */
export default function FileChip({ file }: { file: MediaBlock }) {
  const { t } = useTranslation('transcript');
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const { load, retry } = useMedia(file.mediaId, 'application/octet-stream', saving);
  const expired = file.state === 'expired';
  const kind = file.state === 'ready' ? attachmentPreviewKind(file.name) : null;

  useEffect(() => {
    if (!saving || load.status !== 'ready') return;
    saveUrl(load.url, file.name);
    setSaving(false);
  }, [saving, load, file.name]);

  const failure = expired ? 'media_gone' : saving && load.status === 'error' ? load.reason : null;
  const note = failure ? t(`media.failure.${failure}`)
    : saving ? t('media.loading')
      : [file.size === null ? null : formatSize(file.size), kind ? null : t('media.saveOnly')].filter(Boolean).join(' · ');

  return (
    <>
      <button
        type="button"
        className="media-chip"
        disabled={expired}
        aria-label={t(kind ? 'media.openFile' : 'media.saveFile', { name: file.name, note })}
        onClick={() => {
          if (kind) setPreviewing(true);
          else if (saving && load.status === 'error') retry();
          else setSaving(true);
        }}
      >
        <Icon name={kind ? 'file-text' : 'download'} size={16} />
        <span className="media-chip-name">{file.name}</span>
        <span className="media-chip-note" role="status">{note}</span>
      </button>
      {previewing && kind && <AttachmentPreviewDialog file={file} kind={kind} onClose={() => setPreviewing(false)} />}
    </>
  );
}
