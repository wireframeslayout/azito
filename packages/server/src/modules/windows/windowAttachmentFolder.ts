import { FileOpsError, type IFileOps } from '../../shared/fs/fileOps';
import { assertPathContained } from '../git/PathContainment';
import { AttachmentError, type UnsafeFolderProblem } from './AttachmentError';
import type { HostPlatform } from '../../shared/os/hostEnv';
import { attachmentRoot } from './windowAttachmentPath';

/** Permission bits of group and others. A POSIX folder with any of them set is usable by someone else. */
const OTHERS_MASK = 0o077;

function unsafe(folder: string, why: string, problem: UnsafeFolderProblem): AttachmentError {
  return new AttachmentError('unsafe_folder', `${folder} ${why}`, problem);
}

/**
 * One folder of the chain must be a real directory of ours: not a symbolic link or junction (checked without following), a directory,
 * and on a POSIX host not open to group or others. Anything else is refused: a folder somebody else made first, or turned into a link,
 * is not written into and not cleaned.
 */
async function assertOwnDirectory(files: IFileOps, folder: string): Promise<void> {
  const stat = await files.stat(folder, { followLinks: false });
  if (stat === null) throw unsafe(folder, 'does not exist after it was created', 'missing');
  if (stat.kind === 'symlink') throw unsafe(folder, 'is a link', 'link');
  if (stat.kind !== 'directory') throw unsafe(folder, 'is not a directory', 'not_directory');
  if (files.platform !== 'win32' && (stat.mode & OTHERS_MASK) !== 0) {
    throw unsafe(folder, `is open to other users (mode ${(stat.mode & 0o7777).toString(8)})`, 'open_permissions');
  }
}

/** An unsafe-folder refusal for a folder that could not be made, by what the host said. Anything the host's own error does not name is `cannot_create`. */
function creationFailure(folder: string, err: FileOpsError): AttachmentError {
  const why = `could not be created (${err.code})`;
  switch (err.code) {
    case 'ALREADY_EXISTS':
    case 'NOT_A_DIRECTORY': return unsafe(folder, why, 'not_directory');
    case 'PERMISSION_DENIED': return unsafe(folder, why, 'permission_denied');
    case 'SYMLINK_REFUSED': return unsafe(folder, why, 'link');
    default: return unsafe(folder, why, 'cannot_create');
  }
}

async function createOwnDirectory(files: IFileOps, folder: string): Promise<void> {
  try {
    await files.create(folder, 'directory', { recursive: true, ownerOnly: true });
  } catch (err) {
    if (err instanceof FileOpsError) throw creationFailure(folder, err);
    throw err;
  }
}

/**
 * Makes the folder `folderFor` names under `<home>/.azito/attachments` on the host (owner-only where the host has such bits; on Windows the folder takes the ACL
 * of the user's own profile) and verifies it before anything is written or removed there: both `attachments` and `w<id>` are real
 * directories (no links), and the real path of the window folder lies within the real path of `attachments`. Returns the window folder's
 * real path: the caller writes and cleans up there, never at the path it started from. Any failure is {@link AttachmentError}
 * `unsafe_folder`, or a `FileOpsError` of the host itself.
 */
export async function prepareAttachmentDir(
  files: IFileOps, home: string, folderFor: (platform: HostPlatform, root: string) => string,
): Promise<string> {
  const root = attachmentRoot(files.platform, home);
  const dir = folderFor(files.platform, root);
  await createOwnDirectory(files, root);
  await assertOwnDirectory(files, root);
  await createOwnDirectory(files, dir);
  await assertOwnDirectory(files, dir);
  try {
    return await assertPathContained(files, { target: dir, allowedRoot: root }, 'The attachment folder');
  } catch (err) {
    if (err instanceof FileOpsError) throw err;
    throw unsafe(dir, err instanceof Error ? err.message : String(err), 'outside');
  }
}
