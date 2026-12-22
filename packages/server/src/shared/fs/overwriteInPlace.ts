import * as fs from 'fs';
import { FileOpsError } from './fileOps';

const ZEROS = Buffer.alloc(1024 * 1024);

/** The writes an overwrite makes into the existing file; apart so that a failure in the middle of one can be reproduced. */
export interface InPlaceIo {
  /** Takes the room between the two sizes before any old byte is touched. */
  reserve: (handle: fs.promises.FileHandle, from: number, to: number) => Promise<void>;
  /** Writes the content of `source` from the start of the file. */
  copy: (handle: fs.promises.FileHandle, source: string) => Promise<void>;
}

async function writeAll(handle: fs.promises.FileHandle, data: Buffer, position: number): Promise<void> {
  for (let written = 0; written < data.length;) {
    written += (await handle.write(data, written, data.length - written, position + written)).bytesWritten;
  }
}

const fileIo: InPlaceIo = {
  // Real zeros, not a longer length: a sparse file would reserve nothing.
  async reserve(handle, from, to) {
    for (let at = from; at < to; at += ZEROS.length) await writeAll(handle, ZEROS.subarray(0, Math.min(ZEROS.length, to - at)), at);
    await handle.sync();
  },
  async copy(handle, source) {
    let position = 0;
    for await (const chunk of fs.createReadStream(source)) {
      await writeAll(handle, chunk as Buffer, position);
      position += (chunk as Buffer).length;
    }
  },
};

async function makeBackup(target: string, backup: string): Promise<void> {
  try {
    await fs.promises.copyFile(target, backup, fs.constants.COPYFILE_EXCL);
    const handle = await fs.promises.open(backup, 'r+');
    try { await handle.sync(); } finally { await handle.close(); }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') await fs.promises.rm(backup, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Replaces the content of `target` with that of `source` while it stays the same file (on Windows that keeps its ACL; a
 * rename would not). The old content is copied to `backup` first and the extra room is taken before the first old byte is
 * written over, so a full disk fails with the file as it was. A failure later puts the old content back. If even that fails,
 * `backup` and `source` both stay and the error (`RESTORE_FAILED`) says where they are.
 */
export async function overwriteInPlace(target: string, source: string, backup: string, io: InPlaceIo = fileIo): Promise<void> {
  const newSize = (await fs.promises.stat(source)).size;
  await makeBackup(target, backup);
  const handle = await fs.promises.open(target, 'r+');
  let oldSize: number;
  try {
    oldSize = (await handle.stat()).size;
    let isWritingOver = false;
    try {
      if (newSize > oldSize) await io.reserve(handle, oldSize, newSize);
      isWritingOver = true;
      await io.copy(handle, source);
      await handle.truncate(newSize);
      await handle.sync();
    } catch (err) {
      await restore(handle, { backup, oldSize, isWritingOver, io }).catch((restoreError: unknown) => {
        const reason = restoreError instanceof Error ? restoreError.message : String(restoreError);
        throw new FileOpsError('RESTORE_FAILED', `Could not put the previous content back (${reason}). It is at ${backup}, and what was sent at ${source}`, { backupPath: backup, stagedPath: source });
      });
      await fs.promises.rm(backup, { force: true }).catch(() => undefined);
      throw err;
    }
  } finally {
    await handle.close();
  }
  await fs.promises.rm(backup, { force: true }).catch(() => undefined);
}

async function restore(handle: fs.promises.FileHandle, { backup, oldSize, isWritingOver, io }: { backup: string; oldSize: number; isWritingOver: boolean; io: InPlaceIo }): Promise<void> {
  // Cut to the old length first: the old content fits in what the file already holds, so this needs no new room.
  await handle.truncate(oldSize);
  if (isWritingOver) await io.copy(handle, backup);
  await handle.sync();
}
