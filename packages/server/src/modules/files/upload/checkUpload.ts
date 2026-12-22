import { FileOpsError, type DirEntry, type IFileOps } from '../../../shared/fs/fileOps';
import { pathApiFor } from '../../../shared/os/hostPath';
import { AgentUnreachableError } from '../../servers/transport/AgentUnreachableError';
import { MAX_UPLOAD_FILE_SIZE } from './SqliteFileUploadSettingsRepository';
import { toUploadError, UploadError, type UploadErrorCode } from './uploadErrors';
import { rejectedSegment, sameNameKey } from './uploadNames';
import type { UploadStaging } from './uploadStaging';
import { resolveTarget, type UploadDestination, type UploadTarget } from './uploadTargets';

export interface UploadConflict {
  /** As asked, relative to the destination. */
  path: string;
  kind: 'file' | 'directory' | 'symlink' | 'other';
  size?: number;
  mtimeMs?: number;
  /** For a file: what an overwrite has to still find there. */
  sha256?: string;
  /** For a file without `sha256`: why its content could not be checked, so it cannot be overwritten. */
  unverifiable?: 'too_large' | 'permission' | 'timeout' | 'failed';
}

export interface UploadCheck {
  conflicts: UploadConflict[];
  rejected: Array<{ path: string; code: UploadErrorCode }>;
}

interface Asked extends UploadTarget { path: string }

/** The existing file's side of a clash; null when it turns out to be gone. One unreadable file is that file's matter only. */
async function conflictOf(ops: IFileOps, asked: Asked, entry: DirEntry): Promise<UploadConflict | null> {
  const conflict: UploadConflict = { path: asked.path, kind: entry.kind, size: entry.size, mtimeMs: entry.mtimeMs };
  if (entry.kind !== 'file') return conflict;
  if ((entry.size ?? 0) > MAX_UPLOAD_FILE_SIZE) return { ...conflict, unverifiable: 'too_large' };
  try {
    return { ...conflict, sha256: await ops.hashFile(pathApiFor(ops.platform).join(asked.parent, entry.name), entry.size) };
  } catch (err) {
    if (err instanceof AgentUnreachableError && err.reason === 'timeout') return { ...conflict, unverifiable: 'timeout' };
    if (!(err instanceof FileOpsError) || err.code === 'UNSUPPORTED') throw err;
    if (err.code === 'NOT_FOUND') return null;
    return { ...conflict, unverifiable: err.code === 'PERMISSION_DENIED' ? 'permission' : 'failed' };
  }
}

/** The entries of a folder the files would go into; a folder that is not there yet has none. */
async function entriesOf(ops: IFileOps, folder: string): Promise<DirEntry[]> {
  const found = await ops.stat(folder);
  if (found === null) return [];
  if (found.kind !== 'directory') throw new UploadError(400, 'not_directory', `Not a directory: ${folder}`);
  return ops.list(folder);
}

/** Where each file would go, by folder; the ones that cannot go anywhere are collected apart. */
async function byFolder(ops: IFileOps, destination: UploadDestination, paths: string[], result: UploadCheck): Promise<Map<string, Asked[]>> {
  const folders = new Map<string, Asked[]>();
  // A sent folder is many files in few folders: where a folder really is gets asked once, not once per file.
  const resolvedParents = new Map<string, string>();
  for (const path of paths) {
    try {
      const slash = path.lastIndexOf('/');
      const folder = path.slice(0, slash + 1);
      const name = path.slice(slash + 1);
      const known = resolvedParents.get(folder);
      const rejection = known === undefined ? null : rejectedSegment(ops.platform, name);
      if (rejection) throw new UploadError(400, rejection, `Refused name: ${path}`);
      const asked = known === undefined ? { path, ...(await resolveTarget(ops, destination, path)) } : { path, parent: known, name };
      resolvedParents.set(folder, asked.parent);
      folders.set(asked.parent, [...(folders.get(asked.parent) ?? []), asked]);
    } catch (err) {
      reject(result, path, err);
    }
  }
  return folders;
}

/** A refusal that concerns these files only; a host that cannot be reached or cannot do this concerns them all. */
function reject(result: UploadCheck, path: string, err: unknown): void {
  const refused = toUploadError(err);
  if (!refused || refused.code === 'unreachable' || refused.code === 'agent_outdated') throw err;
  result.rejected.push({ path, code: refused.code });
}

/** Which of the files about to be sent cannot be sent, and which already have something under their name. One listing per folder. */
export async function checkUpload(staging: UploadStaging, destination: UploadDestination, paths: string[]): Promise<UploadCheck> {
  const { ops } = staging;
  await staging.sweep();
  // Proves, before anything is sent, that this host takes an upload here (an agent too old, no permission, a full disk).
  await staging.discard(await staging.create(destination.dir, { ownerOnly: true }));
  const result: UploadCheck = { conflicts: [], rejected: [] };
  for (const [folder, asked] of await byFolder(ops, destination, paths, result)) {
    let entries: DirEntry[];
    try {
      entries = await entriesOf(ops, folder);
    } catch (err) {
      for (const one of asked) reject(result, one.path, err);
      continue;
    }
    const byName = new Map(entries.map((entry) => [sameNameKey(ops.platform, entry.name), entry]));
    for (const one of asked) {
      const entry = byName.get(sameNameKey(ops.platform, one.name));
      const conflict = entry ? await conflictOf(ops, one, entry) : null;
      if (conflict) result.conflicts.push(conflict);
    }
  }
  return result;
}
