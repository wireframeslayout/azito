// A message and its attachments: what is sent is the text with the paths behind it, so a message is split back the same way.
import {
  attachmentMediaId, attachmentNameOf, imageTypeByName, SHOWN_IMAGE_TYPES, takeAttachmentPaths, type AttachmentSpan,
} from '@azito/shared';
import type { MediaBlock } from '../components/transcript/transcriptTypes';

export const attachmentTypeOf = (name: string): string => imageTypeByName(name) ?? 'application/octet-stream';

/** What is sent: the text, then the path of each attachment. */
export function composeMessage(text: string, paths: readonly string[]): string {
  return [text, ...paths].filter((part) => part !== '').join(' ');
}

/** A message without the attached paths at its start or end, and those paths. */
export function splitMessage(message: string): { text: string; attachments: AttachmentSpan[] } {
  const { text, taken } = takeAttachmentPaths(message, () => true);
  return { text, attachments: taken };
}

/** An attached path as the picture or file the record of the conversation shows for it. */
export function mediaBlockOf({ path, folder, name: storedName }: AttachmentSpan): MediaBlock {
  const name = attachmentNameOf(storedName);
  const mediaType = attachmentTypeOf(name);
  // A kind of picture that is not shown (SVG, ...) is kept to be saved.
  const state = mediaType.startsWith('image/') && !SHOWN_IMAGE_TYPES.has(mediaType) ? 'unsupported' : 'ready';
  return { kind: 'media', mediaId: attachmentMediaId(folder, storedName), name, mediaType, size: null, state, path };
}

/** A message in words, for a list: its text, or the names of its files when it is nothing but those. */
export function messageLabel(message: string): string {
  const { text, attachments } = splitMessage(message);
  return text !== '' ? text : attachments.map((span) => attachmentNameOf(span.name)).join(', ');
}
