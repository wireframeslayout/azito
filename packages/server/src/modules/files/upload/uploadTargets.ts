import { FileOpsError, type IFileOps } from '../../../shared/fs/fileOps';
import { pathApiFor } from '../../../shared/os/hostPath';
import { assertDirectoryContained, assertNewPathContained, assertPathContained } from '../../git/PathContainment';
import { toUploadError, UploadError } from './uploadErrors';
import { rejectedSegment, uploadSegments } from './uploadNames';

/** The folder an upload goes into: its real path, and the real path of the project's working directory it has to stay in. */
export interface UploadDestination { root: string; dir: string }
export interface UploadTarget { parent: string; name: string }

async function contained<T>(check: () => Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (err) {
    // Only a verdict is "outside": a host that could not be asked says why itself.
    const cause = err instanceof Error ? err.cause : undefined;
    if (cause !== undefined) throw toUploadError(cause) ?? cause;
    throw new UploadError(400, 'outside', err instanceof Error ? err.message : String(err));
  }
}

/** No segment from the working directory down may be `.git`, however the request spelled its way there (a link, a short name). */
function assertOutsideGit(ops: IFileOps, root: string, target: string): void {
  const api = pathApiFor(ops.platform);
  const segments = api.relative(root, target).split(api.sep).filter(Boolean);
  if (segments.some((segment) => rejectedSegment(ops.platform, segment) === 'git')) throw new UploadError(400, 'git', 'Nothing is uploaded into .git');
}

export async function resolveDestination(ops: IFileOps, workingDirectory: string, destination: string): Promise<UploadDestination> {
  const dir = await contained(() => assertPathContained(ops, { target: destination, allowedRoot: workingDirectory }, 'destination'));
  const root = await ops.realpath(workingDirectory);
  if ((await ops.stat(dir))?.kind !== 'directory') throw new UploadError(400, 'not_directory', 'The destination is not a directory');
  assertOutsideGit(ops, root, dir);
  return { root, dir };
}

/**
 * Where `relativePath` below the destination goes: the real path of its parent (which may not exist yet) and the name. The
 * name itself is not resolved, so a symbolic link there is refused by the commit instead of being written through.
 */
export async function resolveTarget(ops: IFileOps, { root, dir }: UploadDestination, relativePath: string): Promise<UploadTarget> {
  const parsed = uploadSegments(ops.platform, relativePath);
  if ('rejection' in parsed) throw new UploadError(400, parsed.rejection, `Refused name: ${relativePath}`);
  const api = pathApiFor(ops.platform);
  const name = parsed.segments[parsed.segments.length - 1];
  const wanted = api.join(dir, ...parsed.segments.slice(0, -1));
  const parent = await contained(() => assertNewPathContained(ops, { target: wanted, allowedRoot: root }, 'destination'));
  assertOutsideGit(ops, root, api.join(parent, name));
  return { parent, name };
}

/**
 * Whether the folder is there; refuses one that cannot be made because a file is where it, or a folder above it, should be. Windows answers "not
 * found" for a path below a file (Unix says it is not a directory), so a missing folder is followed up to what exists.
 */
export async function isFolderThere(ops: IFileOps, folder: string): Promise<boolean> {
  const api = pathApiFor(ops.platform);
  for (let at = folder; ; at = api.dirname(at)) {
    const found = await ops.stat(at);
    if (found && found.kind !== 'directory') throw new UploadError(400, 'not_directory', `Not a directory: ${at}`);
    if (found || api.dirname(at) === at) return found !== null && at === folder;
  }
}

/** Makes the folder if it is missing and checks again where it really is: a link may have been in the way. */
export async function ensureFolder(ops: IFileOps, { root }: UploadDestination, folder: string): Promise<string> {
  try {
    await ops.create(folder, 'directory', { recursive: true });
  } catch (err) {
    if (err instanceof FileOpsError && err.code === 'ALREADY_EXISTS') throw new UploadError(400, 'not_directory', err.message);
    if (err instanceof FileOpsError && err.code === 'NOT_FOUND') await isFolderThere(ops, folder);
    throw err;
  }
  const resolved = await contained(() => assertDirectoryContained(ops, { target: folder, allowedRoot: root }, 'destination'));
  assertOutsideGit(ops, root, resolved);
  return resolved;
}
