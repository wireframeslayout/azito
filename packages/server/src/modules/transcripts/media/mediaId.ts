import { isStoredAttachmentName } from '../../windows/windowAttachmentPath';

/**
 * What a picture or a file of a conversation is asked for by. It comes back from the browser, so every part is checked for
 * its form here before any of it is used.
 *
 * - `att:<folder>/<stored name>`: an attachment of this machine.
 * - `img:<conversation>:<subagent or ->:<byte where the line starts>:<record key or ->:<position[.inner]>`: an image a
 *   record holds. A record of Codex has no lasting ID, and a long conversation is not read through again: the line is named.
 */
export type MediaRef =
  | { kind: 'attachment'; folder: string; name: string }
  | { kind: 'image'; conversation: string; subagent: string | null; offset: number; key: string; index: number; inner: number | null };

const ATTACHMENT = /^att:(g\d+-[sw]\d+)\/([^/\\\u0000-\u001f]{1,300})$/;
const IMAGE = /^img:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(-|[A-Za-z0-9_-]{1,100}):(\d{1,15}):([A-Za-z0-9_-]{1,200}):(\d{1,4})(?:\.(\d{1,4}))?$/i;

export function parseMediaId(mediaId: string): MediaRef | null {
  const attachment = ATTACHMENT.exec(mediaId);
  if (attachment) {
    const [, folder, name] = attachment;
    return isStoredAttachmentName(name) ? { kind: 'attachment', folder, name } : null;
  }
  const image = IMAGE.exec(mediaId);
  if (!image) return null;
  const [, conversation, subagent, offset, key, index, inner] = image;
  return {
    kind: 'image', conversation, subagent: subagent === '-' ? null : subagent, offset: Number(offset), key,
    index: Number(index), inner: inner === undefined ? null : Number(inner),
  };
}

export function attachmentMediaId(folder: string, name: string): string {
  return `att:${folder}/${name}`;
}

/** The part of an image's ID that the whole conversation (or subagent) shares. */
export interface ImageLine {
  conversation: string;
  subagent: string | null;
  offset: number;
  key: string;
}

export function imageMediaId(line: ImageLine, index: number, inner: number | null): string {
  return `img:${line.conversation}:${line.subagent ?? '-'}:${line.offset}:${line.key}:${inner === null ? index : `${index}.${inner}`}`;
}
