// Uploading what is attached to a chat input. It goes on when the input is gone: each file ends up in the draft it was
// attached to.
import { SHOWN_IMAGE_TYPES } from '@azito/shared';
import { attachmentTypeOf, isAttachmentPath } from '../../lib/messageAttachments';
import { randomUuid } from '../../lib/uuid';
import type { UploadOptions, WindowAttachment } from '../../lib/windowAttachment';
import { badPathError, type UploadingAttachment } from './composerAttachments';
import { addUploads, endUpload, getDraft, setUploadProgress } from './composerDraftStore';

export type UploadAttachment = (file: File, options: UploadOptions) => Promise<WindowAttachment>;

function uploadingOf(file: File): UploadingAttachment {
  const mediaType = attachmentTypeOf(file.name);
  return {
    id: randomUuid(),
    status: 'uploading',
    name: file.name,
    size: file.size,
    mediaType,
    previewUrl: SHOWN_IMAGE_TYPES.has(mediaType) ? URL.createObjectURL(file) : null,
    progress: 0,
    controller: new AbortController(),
  };
}

/** Shows every file at once and uploads them one after another; one that fails does not stop the rest. */
export async function attachFiles(key: string, files: File[], upload: UploadAttachment): Promise<void> {
  // Chosen in a dialog opened before the input was stopped.
  if (getDraft(key).handingOver) return;
  const queued = files.map((file) => ({ file, item: uploadingOf(file) }));
  addUploads(key, queued.map(({ item }) => item));
  for (const { file, item: { id, controller } } of queued) {
    // Removed while it waited for its turn.
    if (controller.signal.aborted) continue;
    try {
      const stored = await upload(file, { signal: controller.signal, onProgress: (fraction) => setUploadProgress(key, id, fraction) });
      if (!isAttachmentPath(stored.path)) throw badPathError();
      endUpload(key, id, ({ previewUrl, mediaType }) => (
        { id, status: 'stored', path: stored.path, name: stored.name, size: stored.size, mediaType, previewUrl, check: 'ok' }
      ));
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      // A removed one is no longer in the draft, and nothing is changed for it.
      endUpload(key, id, ({ name, mediaType, previewUrl }) => ({ id, status: 'failed', name, mediaType, previewUrl, error }));
    }
  }
}
