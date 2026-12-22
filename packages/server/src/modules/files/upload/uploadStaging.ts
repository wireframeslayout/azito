import { randomBytes } from 'crypto';
import { isUploadStagingName, type DirEntry, type IFileOps } from '../../../shared/fs/fileOps';
import { pathApiFor } from '../../../shared/os/hostPath';

/** A staged file that nothing has written to for this long belongs to an upload that is gone (the hub or the link went down). */
export const STALE_STAGING_MS = 60 * 60 * 1000;

export interface UploadLog { warn: (details: object, message: string) => void }

export function stagingPath(ops: IFileOps, folder: string): string {
  return pathApiFor(ops.platform).join(folder, `.azito-upload-${randomBytes(8).toString('hex')}.part`);
}

/** Removes a staged file. A failure is logged and left to the next cleanup: it must not replace the reason the upload ended. */
export async function discardStaging(ops: IFileOps, staging: string, log: UploadLog): Promise<void> {
  try {
    await ops.unlink(staging);
  } catch (err) {
    log.warn({ err, staging }, 'could not remove an upload staging file');
  }
}

/** Removes the leftovers of uploads that never finished from a folder that was just listed. */
export async function removeStaleStaging(ops: IFileOps, folder: string, entries: DirEntry[], log: UploadLog): Promise<void> {
  const api = pathApiFor(ops.platform);
  for (const entry of entries) {
    if (entry.kind !== 'file' || !isUploadStagingName(entry.name)) continue;
    const staging = api.join(folder, entry.name);
    const age = (await ops.stat(staging, { followLinks: false, withAge: true }))?.ageMs;
    if (age !== undefined && age > STALE_STAGING_MS) await discardStaging(ops, staging, log);
  }
}
