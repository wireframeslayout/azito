// A message and its attachments: what is sent is the text with the paths behind it, so a message is split back the same way.
import {
  attachmentMediaId, attachmentNameOf, findAttachmentSpans, imageTypeByName, SHOWN_IMAGE_TYPES, takeAttachmentPaths,
  type AttachmentSpan,
} from '@azito/shared';
import type { MediaBlock } from '../components/transcript/transcriptTypes';

export const attachmentTypeOf = (name: string): string => imageTypeByName(name) ?? 'application/octet-stream';

/** What is sent: the text, then the path of each attachment. */
export function composeMessage(text: string, paths: readonly string[]): string {
  return [text, ...paths].filter((part) => part !== '').join(' ');
}

/** Whether a path is one an attachment is told by: nothing but `<root>/.azito/attachments/<folder>/<stored name>`. */
export function isAttachmentPath(path: string): boolean {
  const [span] = findAttachmentSpans(path);
  return span?.path === path;
}

export const anyAttachment = (): boolean => true;

/** Whether an attachment is in the folder of this chat or window itself (`g<generation>-s<id>` / `-w<id>`). */
export function isAttachedIn(self: { sessionId: number } | { windowId: number }): (span: AttachmentSpan) => boolean {
  const own = 'sessionId' in self ? `s${self.sessionId}` : `w${self.windowId}`;
  return (span) => span.folder.endsWith(`-${own}`);
}

/**
 * A message without the attached paths at its start or end, and those paths. A path `accept` says no to is a part of the
 * text: one the person wrote.
 */
export function splitMessage(message: string, accept: (span: AttachmentSpan) => boolean): { text: string; attachments: AttachmentSpan[] } {
  const { text, taken } = takeAttachmentPaths(message, accept);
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
  const { text, attachments } = splitMessage(message, anyAttachment);
  return text !== '' ? text : attachments.map((span) => attachmentNameOf(span.name)).join(', ');
}
