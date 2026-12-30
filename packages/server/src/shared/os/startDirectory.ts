import { FileOpsError, type IFileOps } from '../fs/fileOps';
import { resolveShellDirectory } from './changeDirectoryLine';
import { invalidWorkingDirectoryReason } from './hostPath';

export type StartDirectory = { ok: true; directory: string } | { ok: false; reason: string };

/**
 * The folder a new window is to start in, as its host names it, or why it cannot: asked before the window is made.
 */
export async function resolveStartDirectory(files: IFileOps, dir: string): Promise<StartDirectory> {
  const invalid = invalidWorkingDirectoryReason(files.platform, dir);
  if (invalid) return { ok: false, reason: `Cannot start in "${dir}": ${invalid}` };
  const directory = await resolveShellDirectory(() => files, dir);
  try {
    const found = await files.stat(directory);
    if (!found) return { ok: false, reason: `The folder does not exist: ${directory}` };
    if (found.kind !== 'directory') return { ok: false, reason: `Not a folder: ${directory}` };
    // Looked up inside it: that takes the permission a process needs to start there.
    if (!(await files.stat(`${directory}/.`))) return { ok: false, reason: `The folder cannot be opened: ${directory}` };
  } catch (err) {
    if (!(err instanceof FileOpsError)) throw err;
    return { ok: false, reason: `The folder cannot be opened: ${directory}` };
  }
  return { ok: true, directory };
}
