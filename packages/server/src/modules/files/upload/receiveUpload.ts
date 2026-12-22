import { FileOpsError, type IFileOps } from '../../../shared/fs/fileOps';
import { pathApiFor } from '../../../shared/os/hostPath';
import { UploadError } from './uploadErrors';
import { numberedName } from './uploadNames';
import { discardStaging, stagingPath, type UploadLog } from './uploadStaging';
import { ensureFolder, resolveTarget, type UploadDestination } from './uploadTargets';

/** How much of a file is held in memory and sent to the host at once. */
export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_NAME_NUMBER = 1000;

export type ConflictMode = 'fail' | 'keepBoth' | 'overwrite';

export interface IncomingFile {
  relativePath: string;
  /** What the sender says the file has: a body that ends short (a cut connection) must not become a file. */
  size: number;
  conflict: ConflictMode;
  /** For `overwrite`: what was there when the person said so. */
  expect?: { mtimeMs: number; sha256?: string };
  content: AsyncIterable<Buffer>;
  /** Whether the body was cut at the size limit. */
  isTruncated: () => boolean;
  isAborted: () => boolean;
}

export interface UploadedFile { name: string; path: string; size: number }

/** Regroups the stream into pieces of {@link UPLOAD_CHUNK_BYTES}: the memory an upload takes does not grow with the file. */
async function* inChunks(content: AsyncIterable<Buffer>): AsyncIterable<Buffer> {
  let held: Buffer[] = [];
  let length = 0;
  for await (const data of content) {
    held.push(data);
    length += data.length;
    while (length >= UPLOAD_CHUNK_BYTES) {
      const all = Buffer.concat(held);
      yield all.subarray(0, UPLOAD_CHUNK_BYTES);
      held = [all.subarray(UPLOAD_CHUNK_BYTES)];
      length -= UPLOAD_CHUNK_BYTES;
    }
  }
  if (length > 0) yield Buffer.concat(held);
}

async function stage(ops: IFileOps, staging: string, file: IncomingFile): Promise<void> {
  let received = 0;
  for await (const chunk of inChunks(file.content)) {
    if (received + chunk.length > file.size) throw new UploadError(400, 'incomplete', 'More was sent than announced');
    await ops.writeUploadChunk(staging, received, chunk);
    received += chunk.length;
  }
  if (file.isTruncated()) throw new UploadError(413, 'too_large', 'The file is over the upload size limit');
  if (received !== file.size || file.isAborted()) throw new UploadError(400, 'incomplete', 'The upload was cut off');
}

async function commit(ops: IFileOps, staging: string, folder: string, name: string, file: IncomingFile): Promise<UploadedFile> {
  const api = pathApiFor(ops.platform);
  for (let number = 1; ; number++) {
    const finalName = numberedName(name, number);
    const path = api.join(folder, finalName);
    try {
      const { size } = await ops.commitUpload(staging, path, { overwrite: file.conflict === 'overwrite', expect: file.expect });
      return { name: finalName, path, size };
    } catch (err) {
      const isTaken = err instanceof FileOpsError && err.code === 'ALREADY_EXISTS';
      if (!isTaken || file.conflict !== 'keepBoth' || number >= MAX_NAME_NUMBER) throw err;
    }
  }
}

/** Takes one file into a staging file beside its destination and only then puts it there. Whatever ends it early removes the staging file. */
export async function receiveUpload(ops: IFileOps, destination: UploadDestination, file: IncomingFile, log: UploadLog): Promise<UploadedFile> {
  const target = await resolveTarget(ops, destination, file.relativePath);
  const folder = await ensureFolder(ops, destination, target.parent);
  const staging = stagingPath(ops, folder);
  // Before the body is read: a host that cannot take it says so without making the sender send it.
  await ops.writeUploadChunk(staging, 0, Buffer.alloc(0), { ownerOnly: file.conflict === 'overwrite' });
  try {
    await stage(ops, staging, file);
    return await commit(ops, staging, folder, target.name, file);
  } catch (err) {
    await discardStaging(ops, staging, log);
    throw err;
  }
}
