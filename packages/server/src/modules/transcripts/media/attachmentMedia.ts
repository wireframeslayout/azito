import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeAttachmentPaths, type AttachmentSpan } from '@azito/shared';
import { pathRulesOf } from '../../../shared/os/hostEnv';
import { attachmentRoot } from '../../windows/windowAttachmentPath';
import type { TranscriptBlock, TranscriptEntry } from '../sources/TranscriptSource';
import { attachmentMediaId, parseMediaId } from './mediaId';
import { MAX_MEDIA_BYTES, MediaTooLargeError } from './mediaLimits';
import { SHOWN_IMAGE_TYPES, SNIFF_BYTES, sniffMediaType } from './sniffMediaType';

type MediaBlock = Extract<TranscriptBlock, { kind: 'media' }>;

/** By its name, what a file that is gone or cannot be shown was meant to be. */
const IMAGE_NAMES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', heic: 'image/heic', tif: 'image/tiff', tiff: 'image/tiff',
};
const ACTIVE_NAMES: ReadonlySet<string> = new Set(['html', 'htm', 'xhtml']);
const STORED_PREFIX = /^\d+_[0-9a-f]{8}_/;
/** What filesystems take for one name. A stored attachment's is far shorter. */
const MAX_FILE_NAME_BYTES = 255;

export const displayNameOf = (storedName: string): string => storedName.replace(STORED_PREFIX, '');

/** A failure of a file operation (it carries the system's `code`), as opposed to a fault of the program. */
function isFileError(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && typeof (err as NodeJS.ErrnoException).code === 'string';
}

interface Located {
  file: string;
  size: number;
  /** Which entry was looked at: what is opened later must be this one. */
  dev: bigint;
  ino: bigint;
}

/**
 * The file of an attachment on this machine: `missing` when it is gone, null when what is there is not to be read (a link,
 * something else than a file, or a folder that leads elsewhere). Throws when it cannot be told.
 */
function locate(root: string, folder: string, name: string): Located | 'missing' | null {
  // Only something written in a message. Said here: asked for such a name, Linux says it is too long and Windows that it is not there.
  if (Buffer.byteLength(name, 'utf8') > MAX_FILE_NAME_BYTES) return null;
  const file = path.join(root, folder, name);
  let stat: fs.BigIntStats;
  try {
    stat = fs.lstatSync(file, { bigint: true });
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === 'ENOENT') return 'missing';
    if (code === 'ENOTDIR') return null;
    throw err;
  }
  if (!stat.isFile() || fs.realpathSync(file) !== path.join(fs.realpathSync(root), folder, name)) return null;
  return { file, size: Number(stat.size), dev: stat.dev, ino: stat.ino };
}

/**
 * Hands `read` the file that was looked at, opened without following a link; null when something else stands under its
 * name by now. Windows has no flag against links, so what was opened is compared on every system.
 */
function withOpened<T>({ file, dev, ino }: Located, read: (fd: number, size: number) => T): T | null {
  // Not blocking: a pipe put there meanwhile must not stop the process.
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    // Node 24.0 and 24.1 on Windows give the whole volume number for a path and its lower 32 bits for an open file.
    const sameVolume = BigInt.asUintN(32, opened.dev) === BigInt.asUintN(32, dev);
    return opened.isFile() && sameVolume && opened.ino === ino ? read(fd, Number(opened.size)) : null;
  } finally {
    fs.closeSync(fd);
  }
}

/** The first `length` bytes of an open file, fewer when it is shorter. */
function readStart(fd: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const got = fs.readSync(fd, buffer, read, length - read, read);
    if (got === 0) break;
    read += got;
  }
  return buffer.subarray(0, read);
}

/**
 * How one attachment stands in a message; null when its path is to stay as text. Whatever its file does (no permission,
 * a loop of links, gone while it is looked at) stays with this attachment: the rest of the conversation is read.
 */
function attachmentBlock(root: string, { folder, name: storedName }: AttachmentSpan): MediaBlock | null {
  const name = displayNameOf(storedName);
  const extension = name.split('.').pop()!.toLowerCase();
  const byName = IMAGE_NAMES[extension];
  const base = { kind: 'media' as const, mediaId: attachmentMediaId(folder, storedName), name };
  const absent = (state: 'expired' | 'unreadable'): MediaBlock => (
    { ...base, mediaType: byName ?? 'application/octet-stream', size: null, state }
  );
  try {
    const located = locate(root, folder, storedName);
    if (located === null) return null;
    if (located === 'missing') return absent('expired');
    const head = withOpened(located, (fd) => readStart(fd, SNIFF_BYTES));
    if (head === null) return absent('unreadable');
    const sniffed = sniffMediaType(head);
    const { size } = located;
    if (sniffed !== null && SHOWN_IMAGE_TYPES.has(sniffed)) return { ...base, mediaType: sniffed, size, state: 'ready' };
    // Named like a picture or a page and not one that is shown: kept to be saved, never opened.
    if (byName !== undefined || ACTIVE_NAMES.has(extension)) {
      return { ...base, mediaType: byName ?? 'application/octet-stream', size, state: 'unsupported' };
    }
    return { ...base, mediaType: sniffed ?? 'application/octet-stream', size, state: 'ready' };
  } catch (err) {
    if (!isFileError(err)) throw err;
    return absent(err.code === 'ENOENT' ? 'expired' : 'unreadable');
  }
}

/** The literal root, and where it really is when that can be told. */
function rootsOf(root: string): string[] {
  try {
    return [path.resolve(root), fs.realpathSync(root)];
  } catch (err) {
    if (!isFileError(err)) throw err;
    return [path.resolve(root)];
  }
}

/** The attached paths of a message of the user become media blocks, for the folders this conversation may read. */
export function withAttachments(entry: TranscriptEntry, folders: readonly string[], homeDir: string = os.homedir()): TranscriptEntry {
  if (entry.type !== 'user') return entry;
  const root = attachmentRoot(pathRulesOf(process.platform), homeDir);
  let roots: string[] | null = null;
  const media: MediaBlock[] = [];
  let changed = false;

  const accept = (span: AttachmentSpan, found: Map<string, MediaBlock>): boolean => {
    if (!folders.includes(span.folder)) return false;
    // Asked only once a path of an allowed folder is there: a message without one costs nothing.
    roots ??= rootsOf(root);
    if (!roots.includes(path.resolve(span.root))) return false;
    const block = attachmentBlock(root, span);
    if (block === null) return false;
    found.set(span.path, block);
    return true;
  };

  const blocks = entry.blocks.flatMap((block): TranscriptBlock[] => {
    if (block.kind !== 'text') return [block];
    const found = new Map<string, MediaBlock>();
    const { text, taken } = takeAttachmentPaths(block.text, (span) => accept(span, found));
    if (taken.length === 0) return [block];
    changed = true;
    media.push(...taken.map((span) => found.get(span.path)!));
    return text === '' ? [] : [{ kind: 'text', text }];
  });
  return changed ? { ...entry, blocks: [...blocks, ...media] } : entry;
}

/** The bytes of an attachment in one of `folders`; null when there is none that may be read. */
export function readAttachment(mediaId: string, folders: readonly string[], homeDir: string = os.homedir()): Buffer | null {
  const ref = parseMediaId(mediaId);
  if (ref?.kind !== 'attachment' || !folders.includes(ref.folder)) return null;
  const located = locate(attachmentRoot(pathRulesOf(process.platform), homeDir), ref.folder, ref.name);
  if (located === null || located === 'missing') return null;
  return withOpened(located, (fd, size) => {
    if (size > MAX_MEDIA_BYTES) throw new MediaTooLargeError();
    return readStart(fd, size);
  });
}
