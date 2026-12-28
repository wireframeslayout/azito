import { randomBytes } from 'node:crypto';
import { CURRENT_GENERATION } from '../../shared/db/generation/generations';
import type { HostPlatform } from '../../shared/os/hostEnv';
import { isHostPathContained, pathApiFor } from '../../shared/os/hostPath';
import { sanitizeFileName } from '../../shared/fs/sanitizeFileName';

/** Longest stored base name in UTF-8 bytes. A file name is limited to 255 bytes on most filesystems; the time and random prefix take 24. */
const MAX_NAME_BYTES = 150;
const WHITESPACE = /\s/gu;
const WIN32_FORBIDDEN = /[<>:"|?*]/g;
const WIN32_TRAILING = /[. ]+$/;
const MAX_EXTENSION_LENGTH = 16;

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function truncateToBytes(text: string, maxBytes: number): string {
  let out = '';
  for (const ch of text) {
    if (byteLength(out + ch) > maxBytes) break;
    out += ch;
  }
  return out;
}

/**
 * The uploaded name as it may be part of a stored file name on `platform`: no separator, control character or leading dot
 * (`sanitizeFileName`), no whitespace (so the path is one word in a sentence), none of the characters a Windows host refuses (`:` is an alternate data stream there), no trailing dot or
 * space on Windows, and short enough for a file name (the extension is kept).
 */
export function attachmentDisplayName(raw: string, platform: HostPlatform): string {
  let name = sanitizeFileName(raw);
  if (platform === 'win32') name = name.replace(WIN32_FORBIDDEN, '_').replace(WIN32_TRAILING, '') || 'file';
  name = name.replace(WHITESPACE, '_');
  if (byteLength(name) <= MAX_NAME_BYTES) return name;
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 && name.length - dot <= MAX_EXTENSION_LENGTH ? name.slice(dot) : '';
  const stem = extension ? name.slice(0, dot) : name;
  return truncateToBytes(stem, MAX_NAME_BYTES - byteLength(extension)) + extension;
}

/**
 * The path of a new attachment: `<dir>/<time>_<random>_<name>` by the host's own path rules. The result must be a direct child of
 * `dir` (checked with the host's `relative()`, never a string prefix); anything else throws, so a name can never leave the folder.
 */
export function buildAttachmentPath(platform: HostPlatform, dir: string, displayName: string, now: number): string {
  const api = pathApiFor(platform);
  const storedName = `${now}_${randomBytes(4).toString('hex')}_${displayName}`;
  const target = api.join(dir, storedName);
  if (api.relative(dir, target) !== storedName || !isHostPathContained(platform, { target, allowedRoot: dir })) {
    throw new Error(`Attachment name ${JSON.stringify(displayName)} would leave the attachment folder`);
  }
  return target;
}

/** The name `buildAttachmentPath` gives a stored file: `<time>_<8 hex>_<name>`. Only a file named like this is ours to clean up. */
const STORED_NAME = /^\d+_[0-9a-f]{8}_.+$/;

export function isStoredAttachmentName(name: string): boolean {
  return STORED_NAME.test(name);
}

/** The folder of all attachments on a host: `<home>/.azito/attachments`. `home` is the user's home in the host's notation, resolved by the caller. */
export function attachmentRoot(platform: HostPlatform, home: string): string {
  return pathApiFor(platform).join(home, '.azito', 'attachments');
}

/** The name of the folder of one headless conversation's attachments. Numbers are issued by both database generations, like task numbers (see `resourceNames`). */
export function sessionAttachmentFolderName(sessionId: number): string {
  return `g${CURRENT_GENERATION}-s${sessionId}`;
}

/** The name of the folder of one window's attachments. */
export function windowAttachmentFolderName(windowId: number): string {
  return `g${CURRENT_GENERATION}-w${windowId}`;
}

/** The folder of one headless conversation's attachments, beside the windows'. */
export function sessionAttachmentDir(platform: HostPlatform, root: string, sessionId: number): string {
  return pathApiFor(platform).join(root, sessionAttachmentFolderName(sessionId));
}

/** The folder of one window's attachments, directly under {@link attachmentRoot}. */
export function windowAttachmentDir(platform: HostPlatform, root: string, windowId: number): string {
  return pathApiFor(platform).join(root, windowAttachmentFolderName(windowId));
}
