import fs from 'fs';
import { isHubPointerVersion } from './hubVersion';

/**
 * `<prefix>\hub\current.txt`, the pointer a Windows hub update switches (the Unix `current` symlink's counterpart). One line: the
 * version folder under `hub\` to run, as install.ps1 writes it: UTF-8, no BOM, `<tag>\r\n`. A person may write it by hand, so
 * every reader takes the line with CRLF, LF or no line end: azito.cmd (`findstr /x` after `find /v ""`, then `set /p`), the Task
 * Scheduler launcher (`ReadAllText().Trim()` then a regex), install.ps1 and this. Reading here is stricter than the launcher and
 * install.ps1 (they trim a BOM or spaces away; this refuses them, as azito.cmd does) so that such a pointer is found with its reason.
 */
export class HubPointerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HubPointerError';
  }
}

/** The text to write for a version: `<tag>\r\n`. */
export function formatHubPointer(version: string): string {
  if (!isHubPointerVersion(version)) throw new HubPointerError(`Not a version such as v0.12.0: '${version}'`);
  return `${version}\r\n`;
}

/** The version a pointer's content holds; throws {@link HubPointerError} with the reason when it is not one line holding exactly a tag. */
export function parseHubPointer(content: Buffer): string {
  if (content.length === 0) throw new HubPointerError('current.txt is empty');
  if (content[0] === 0xef && content[1] === 0xbb && content[2] === 0xbf) throw new HubPointerError('current.txt starts with a UTF-8 BOM');
  if ((content[0] === 0xff && content[1] === 0xfe) || (content[0] === 0xfe && content[1] === 0xff) || content.includes(0)) {
    throw new HubPointerError('current.txt is not ASCII text (UTF-16?)');
  }
  const text = content.toString('utf8');
  const version = text.replace(/\r?\n$/, '');
  if (/[\r\n]/.test(version)) throw new HubPointerError('current.txt must hold exactly one line');
  if (version !== version.trim()) throw new HubPointerError(`current.txt has spaces around the version ('${version}')`);
  if (!isHubPointerVersion(version)) throw new HubPointerError(`current.txt does not hold a version such as v0.12.0 (it holds '${version}')`);
  return version;
}

/** Reads the pointer file. A missing file is the caller's to handle (`ENOENT` propagates); a malformed one is a {@link HubPointerError}. */
export function readHubPointer(pointerFile: string): string {
  return parseHubPointer(fs.readFileSync(pointerFile));
}

/**
 * Writes the pointer so a reader never sees a half-written or missing file: the content goes to a file beside it (flushed to disk),
 * which then replaces the pointer in one rename. On Windows Node's rename replaces an existing file (MoveFileEx with
 * MOVEFILE_REPLACE_EXISTING), the counterpart of install.ps1's `File.Replace`. If a reader holds the pointer open without sharing
 * delete the rename fails. Whatever fails (write, flush or rename), the error propagates, the temporary file is removed and the old pointer stays.
 */
export function writeHubPointer(pointerFile: string, version: string): void {
  const content = formatHubPointer(version);
  const tmp = `${pointerFile}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, Buffer.from(content, 'utf8'));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, pointerFile);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}
