import { postFormWithProgress } from '../../../api/client';
import { callApiWithStatusAt, contractPathAt } from '../../../api/contractClient';

export type ConflictMode = 'fail' | 'keepBoth' | 'overwrite';

export interface UploadConflict {
  path: string;
  kind: 'file' | 'directory' | 'symlink' | 'other';
  size?: number;
  mtimeMs?: number;
  sha256?: string;
  /** A file without `sha256`: why it could not be checked, so it cannot be overwritten. */
  unverifiable?: 'too_large' | 'permission' | 'timeout' | 'failed';
}

export interface UploadCheck {
  maxFileSize: number;
  conflicts: UploadConflict[];
  rejected: Array<{ path: string; code: string }>;
}

/** A refusal of the hub: `code` says which, `message` is its own wording. */
export class UploadRefused extends Error {
  constructor(readonly code: string | undefined, message: string) {
    super(message);
    this.name = 'UploadRefused';
  }
}

/** Where an upload goes. */
export interface UploadPlace { serverName: string; projectId: number; destination: string }

const MAX_CHECKED_PATHS = 10_000;
const root = (serverName: string): `/servers/${string}/files/upload` => `/servers/${encodeURIComponent(serverName)}/files/upload`;

function unwrap<T>({ status, body }: { status: number; body: T & { error?: string; code?: string } }): T {
  if (status >= 400) throw new UploadRefused(body.code, body.error ?? `HTTP ${status}`);
  return body;
}

type Refusable<T> = Promise<{ status: number; body: T & { error?: string; code?: string } }>;

export async function checkUpload({ serverName, projectId, destination }: UploadPlace, paths: string[]): Promise<UploadCheck> {
  const result: UploadCheck = { maxFileSize: 0, conflicts: [], rejected: [] };
  // Asked at least once, so that a host that cannot take an upload says so even for empty folders.
  for (let start = 0; start === 0 || start < paths.length; start += MAX_CHECKED_PATHS) {
    const part = unwrap(await (callApiWithStatusAt('POST /api/servers/:name/files/upload/check', `${root(serverName)}/check`, {
      body: { projectId, destination, paths: paths.slice(start, start + MAX_CHECKED_PATHS) },
    }) as Refusable<UploadCheck>));
    result.maxFileSize = part.maxFileSize;
    result.conflicts.push(...part.conflicts);
    result.rejected.push(...part.rejected);
  }
  return result;
}

export async function createUploadFolder({ serverName, projectId, destination }: UploadPlace, path: string): Promise<void> {
  unwrap(await (callApiWithStatusAt('POST /api/servers/:name/files/upload/directory', `${root(serverName)}/directory`, { body: { projectId, destination, path } }) as Refusable<unknown>));
}

export async function sendUpload(
  { serverName, projectId, destination }: UploadPlace,
  { path, file, conflict, expected }: { path: string; file: File; conflict: ConflictMode; expected?: UploadConflict },
  options: { onProgress: (fraction: number) => void; signal: AbortSignal },
): Promise<{ name: string }> {
  const form = new FormData();
  // The fields go ahead of the file: the hub reads them before the body of the file.
  const fields: Record<string, string> = { projectId: String(projectId), destination, path, size: String(file.size), conflict };
  if (conflict === 'overwrite' && expected) {
    fields.expectMtimeMs = String(expected.mtimeMs);
    if (expected.sha256) fields.expectSha256 = expected.sha256;
  }
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  form.append('file', file);
  const answer = await postFormWithProgress<{ file: { name: string }; error?: string; code?: string }>(contractPathAt('POST /api/servers/:name/files/upload', root(serverName)), form, options);
  return unwrap(answer).file;
}
