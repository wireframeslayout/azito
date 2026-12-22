import { createWriteStream, promises as fs } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { pipeline } from 'stream/promises';
import type { FastifyRequest } from 'fastify';

export interface ReceivedStorageFile { filename: string; mimetype: string; path: string; size: number }
export type StorageUploadBody =
  | { file: ReceivedStorageFile; prefix: unknown }
  | { refusal: { status: number; body: { error: string; code?: string } } };

async function readParts(request: FastifyRequest, maxFileSize: number, folder: string): Promise<StorageUploadBody> {
  const tooLarge = { refusal: { status: 413, body: { error: `File too large. Max ${Math.round(maxFileSize / 1024 / 1024)}MB` } } };
  let file: ReceivedStorageFile | undefined;
  let prefix: unknown = (request.query as { prefix?: unknown }).prefix;
  let hasPrefixField = false;
  try {
    // The configured limit is this request's own: the plugin's (lower) default would cut a file the settings allow.
    for await (const part of request.parts({ limits: { fileSize: maxFileSize } })) {
      if (part.type === 'file') {
        if (file) {
          part.file.resume();
          return { refusal: { status: 400, body: { error: 'Only one file is supported' } } };
        }
        const target = path.join(folder, 'body');
        await pipeline(part.file, createWriteStream(target, { mode: 0o600 }));
        if (part.file.truncated) return tooLarge;
        file = { filename: part.filename, mimetype: part.mimetype, path: target, size: (await fs.stat(target)).size };
      } else if (part.fieldname === 'prefix') {
        if (hasPrefixField) return { refusal: { status: 400, body: { error: 'Invalid prefix', code: 'invalid_path' } } };
        hasPrefixField = true;
        prefix = part.value;
      }
    }
  } catch (err) {
    if ((err as { code?: unknown }).code !== 'FST_REQ_FILE_TOO_LARGE') throw err;
    return tooLarge;
  }
  return file ? { file, prefix } : { refusal: { status: 400, body: { error: 'No file uploaded' } } };
}

const FOLDER_RE = /^azito-storage-upload-(\d+)-/;

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Removes the folders of hubs that ended in the middle of an upload: this user's, named after a process that is gone. */
export async function removeAbandonedStorageUploads(root: string = tmpdir()): Promise<void> {
  for (const name of await fs.readdir(root)) {
    const pid = Number(FOLDER_RE.exec(name)?.[1]);
    if (!pid || isRunning(pid)) continue;
    const folder = path.join(root, name);
    const stat = await fs.lstat(folder).catch(() => null);
    if (!stat?.isDirectory() || (process.getuid && stat.uid !== process.getuid())) continue;
    await fs.rm(folder, { recursive: true, force: true });
  }
}

/**
 * Takes the multipart body of a storage upload into a temporary file (the memory it takes does not grow with the file), hands
 * it to `use`, and removes it however that ends.
 */
export async function withStorageUpload<T>(request: FastifyRequest, maxFileSize: number, use: (body: StorageUploadBody) => Promise<T>): Promise<T> {
  const folder = await fs.mkdtemp(path.join(tmpdir(), `azito-storage-upload-${process.pid}-`));
  try {
    return await use(await readParts(request, maxFileSize, folder));
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
}
