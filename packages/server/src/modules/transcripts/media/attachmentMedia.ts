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

export const displayNameOf = (storedName: string): string => storedName.replace(STORED_PREFIX, '');

/** The real path, or null when nothing is there. */
function realPathOf(target: string): string | null {
  try {
    return fs.realpathSync(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * The file of an attachment on this machine: `missing` when it is gone, null when what is there is not to be read (a link,
 * something else than a file, or a folder that leads elsewhere).
 */
function locate(root: string, folder: string, name: string): { file: string; size: number } | 'missing' | null {
  const file = path.join(root, folder, name);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(file);
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === 'ENOENT') return 'missing';
    // A name no file can have is only something written in a message.
    if (code === 'ENOTDIR' || code === 'ENAMETOOLONG') return null;
    throw err;
  }
  if (!stat.isFile()) return null;
  const realRoot = realPathOf(root);
  return realRoot !== null && realPathOf(file) === path.join(realRoot, folder, name) ? { file, size: stat.size } : null;
}

function headOf(file: string): Buffer {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(SNIFF_BYTES);
    return head.subarray(0, fs.readSync(fd, head, 0, SNIFF_BYTES, 0));
  } finally {
    fs.closeSync(fd);
  }
}

function attachmentBlock(span: AttachmentSpan, found: { file: string; size: number } | 'missing'): MediaBlock {
  const name = displayNameOf(span.name);
  const extension = name.split('.').pop()!.toLowerCase();
  const byName = IMAGE_NAMES[extension];
  const base = { kind: 'media' as const, mediaId: attachmentMediaId(span.folder, span.name), name };
  if (found === 'missing') return { ...base, mediaType: byName ?? 'application/octet-stream', size: null, state: 'expired' };
  const sniffed = sniffMediaType(headOf(found.file));
  if (sniffed !== null && SHOWN_IMAGE_TYPES.has(sniffed)) return { ...base, mediaType: sniffed, size: found.size, state: 'ready' };
  // Named like a picture or a page and not one that is shown: kept to be saved, never opened.
  if (byName !== undefined || ACTIVE_NAMES.has(extension)) {
    return { ...base, mediaType: byName ?? 'application/octet-stream', size: found.size, state: 'unsupported' };
  }
  return { ...base, mediaType: sniffed ?? 'application/octet-stream', size: found.size, state: 'ready' };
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
    roots ??= [path.resolve(root), realPathOf(root)].filter((r): r is string => r !== null);
    if (!roots.includes(path.resolve(span.root))) return false;
    const located = locate(root, span.folder, span.name);
    if (located === null) return false;
    found.set(span.path, attachmentBlock(span, located));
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
  if (located.size > MAX_MEDIA_BYTES) throw new MediaTooLargeError();
  return fs.readFileSync(located.file);
}
