// The files attached to the text being written in a chat input, one by one (`composerDraftStore` holds the list).
import type { AttachmentSpan } from '@azito/shared';
import { randomUuid } from '../../lib/uuid';
import { mediaBlockOf } from '../../lib/messageAttachments';
import type { MediaFailure } from './mediaScope';
import type { DraftAttachment } from './transcriptDrafts';

interface Attached {
  id: string;
  name: string;
  mediaType: string;
  /** A picture drawn from the file this screen holds; null: none, or it is read back from the hub. */
  previewUrl: string | null;
}

export interface UploadingAttachment extends Attached {
  status: 'uploading';
  size: number;
  /** 0 to 1. */
  progress: number;
  controller: AbortController;
}

export interface FailedAttachment extends Attached {
  status: 'failed';
  size: number;
  error: Error;
}

export interface StoredDraftAttachment extends Attached {
  status: 'stored';
  path: string;
  size: number | null;
  /** Whether the host still has the file: asked for one that was not uploaded on this screen. */
  check: 'checking' | 'ok' | MediaFailure;
}

export type ComposerAttachment = UploadingAttachment | FailedAttachment | StoredDraftAttachment;

/** Why nothing can be sent with these attached; null: nothing stands in the way. */
export type SendBlock = 'uploading' | 'checking' | 'unavailable';

/** The host has no file to give. Any other failure says nothing about that, and does not stop a send. */
export const isGone = (check: StoredDraftAttachment['check']): boolean => check === 'media_gone' || check === 'unreadable';

export function sendBlockOf(attachments: readonly ComposerAttachment[]): SendBlock | null {
  if (attachments.some((item) => item.status === 'uploading')) return 'uploading';
  if (attachments.some((item) => item.status === 'stored' && isGone(item.check))) return 'unavailable';
  return attachments.some((item) => item.status === 'stored' && item.check === 'checking') ? 'checking' : null;
}

export const storedOf = (attachments: readonly ComposerAttachment[]): StoredDraftAttachment[] =>
  attachments.filter((item): item is StoredDraftAttachment => item.status === 'stored');

/** One known only by what was written down: the backup, or a sent message. */
export function recalledAttachment({ path, name, size, mediaType }: DraftAttachment): StoredDraftAttachment {
  return { id: randomUuid(), status: 'stored', path, name, size, mediaType, previewUrl: null, check: 'checking' };
}

export function attachmentOfSpan(span: AttachmentSpan): StoredDraftAttachment {
  const { name, mediaType, size } = mediaBlockOf(span);
  return recalledAttachment({ path: span.path, name, size, mediaType });
}

export const draftCopyOf = (attachments: readonly ComposerAttachment[]): DraftAttachment[] =>
  storedOf(attachments).map(({ path, name, size, mediaType }) => ({ path, name, size, mediaType }));
