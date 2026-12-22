import type { DirEntry, IFileOps } from '../../../shared/fs/fileOps';
import { pathApiFor } from '../../../shared/os/hostPath';
import { MAX_UPLOAD_FILE_SIZE } from './SqliteFileUploadSettingsRepository';
import { toUploadError, UploadError, type UploadErrorCode } from './uploadErrors';
import { rejectedSegment, sameNameKey } from './uploadNames';
import { discardStaging, removeStaleStaging, stagingPath, type UploadLog } from './uploadStaging';
import { resolveTarget, type UploadDestination, type UploadTarget } from './uploadTargets';

export interface UploadConflict {
  /** As asked, relative to the destination. */
  path: string;
  kind: 'file' | 'directory' | 'symlink' | 'other';
  size?: number;
  mtimeMs?: number;
  /** For a file: what an overwrite has to still find there. */
  sha256?: string;
}

export interface UploadCheck {
  conflicts: UploadConflict[];
  rejected: Array<{ path: string; code: UploadErrorCode }>;
}

interface Asked extends UploadTarget { path: string }

/** Proves, before anything is sent, that this host takes an upload here (an agent too old, no permission, a full disk). */
async function probe(ops: IFileOps, folder: string, log: UploadLog): Promise<void> {
  const staging = stagingPath(ops, folder);
  await ops.writeUploadChunk(staging, 0, Buffer.alloc(0), { ownerOnly: true });
  await discardStaging(ops, staging, log);
}

async function listIfThere(ops: IFileOps, folder: string): Promise<DirEntry[]> {
  const found = await ops.stat(folder);
  return found?.kind === 'directory' ? ops.list(folder) : [];
}

async function conflictOf(ops: IFileOps, asked: Asked, entry: DirEntry): Promise<UploadConflict> {
  const conflict: UploadConflict = { path: asked.path, kind: entry.kind, size: entry.size, mtimeMs: entry.mtimeMs };
  if (entry.kind !== 'file' || (entry.size ?? 0) > MAX_UPLOAD_FILE_SIZE) return conflict;
  return { ...conflict, sha256: await ops.hashFile(pathApiFor(ops.platform).join(asked.parent, entry.name)) };
}

/** Which of the files about to be sent cannot be sent, and which already have something under their name. One listing per folder. */
export async function checkUpload(ops: IFileOps, destination: UploadDestination, paths: string[], log: UploadLog): Promise<UploadCheck> {
  await probe(ops, destination.dir, log);
  const result: UploadCheck = { conflicts: [], rejected: [] };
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
      const refused = toUploadError(err);
      if (!refused) throw err;
      result.rejected.push({ path, code: refused.code });
    }
  }
  for (const [folder, asked] of folders) {
    const entries = await listIfThere(ops, folder);
    await removeStaleStaging(ops, folder, entries, log);
    const byName = new Map(entries.map((entry) => [sameNameKey(ops.platform, entry.name), entry]));
    for (const one of asked) {
      const entry = byName.get(sameNameKey(ops.platform, one.name));
      if (entry) result.conflicts.push(await conflictOf(ops, one, entry));
    }
  }
  return result;
}
