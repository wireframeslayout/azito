import { z } from 'zod';
import type { HostPlatform } from '../os/hostEnv';
import {
  FileOpsError,
  type CommitUploadOptions,
  type ContentSearchOptions,
  type ContentSearchResult,
  type CreateOptions,
  type DirEntry,
  type FileContent,
  type FileStat,
  type IFileOps,
  type WalkOptions,
  type WalkResult,
  type WriteOptions,
  type WriteResult,
} from './fileOps';

/** Agent endpoint (behind the agent token) that performs one {@link IFileOps} operation on the agent's host. */
export const AGENT_FILE_OPS_PATH = '/api/fileops';

/** The most bytes one read returns or one write carries. */
export const MAX_FILE_OPS_BYTES = 64 * 1024 * 1024;
/** The request body limit of the endpoint: a write at the byte limit, as base64, plus the envelope. */
export const FILE_OPS_BODY_LIMIT = Math.ceil(MAX_FILE_OPS_BYTES / 3) * 4 + 4096;

/** What one walk request may ask for. The time budget leaves room, within the hub's HTTP deadline for a file operation, for the answer to come back. */
export const MAX_WALK_ENTRIES = 1_000_000;
export const MAX_WALK_TIME_BUDGET_MS = 45_000;
const MAX_WALK_EXCLUDES = 100;
/** What one content search request may ask for. */
const MAX_SEARCH_QUERY_LENGTH = 1000;
export const MAX_SEARCH_GLOB_LENGTH = 1000;
/** Globs one request may carry, in `include` and in `exclude` each. */
export const MAX_SEARCH_GLOBS = 100;
const MAX_SEARCH_HITS = 10_000;

const filePath = z.string().min(1);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

/** One operation, as the hub sends it. Validated on the agent: this is the edge a request crosses. */
export const fileOpRequestSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('list'), path: filePath }),
  z.object({ op: z.literal('stat'), path: filePath, followLinks: z.boolean().optional(), withAge: z.boolean().optional() }),
  z.object({ op: z.literal('read'), path: filePath, maxBytes: z.number().int().positive().max(MAX_FILE_OPS_BYTES).optional(),
    headBytes: z.number().int().positive().max(MAX_FILE_OPS_BYTES).optional(),
  }),
  z.object({
    op: z.literal('write'),
    path: filePath,
    dataBase64: z.string(),
    expect: z.object({ mtimeMs: z.number().optional(), sha256: sha256.optional() }).optional(),
  }),
  // A separate op, not a flag on `write`: an agent that predates it rejects the request (400) instead of dropping an unknown flag and
  // writing the file readable by others.
  z.object({
    op: z.literal('writeOwnerOnly'),
    path: filePath,
    dataBase64: z.string(),
    expect: z.object({ mtimeMs: z.number().optional(), sha256: sha256.optional() }).optional(),
  }),
  z.object({ op: z.literal('create'), path: filePath, kind: z.enum(['file', 'directory']), recursive: z.boolean().optional() }),
  // Not a flag on `create`: an agent that predates it rejects the request instead of ignoring the flag and creating a folder others can use.
  z.object({ op: z.literal('createOwnerOnly'), path: filePath, kind: z.enum(['file', 'directory']), recursive: z.boolean().optional() }),
  z.object({ op: z.literal('remove'), path: filePath }),
  // Not a flag on `remove`: an agent that predates it rejects the request instead of ignoring the flag and removing a directory tree.
  z.object({ op: z.literal('unlink'), path: filePath }),
  z.object({ op: z.literal('rename'), from: filePath, to: filePath }),
  z.object({ op: z.literal('replaceDirectory'), staging: filePath, target: filePath }),
  z.object({
    op: z.literal('walk'),
    path: filePath,
    excludeNames: z.array(z.string()).max(MAX_WALK_EXCLUDES),
    maxEntries: z.number().int().positive().max(MAX_WALK_ENTRIES),
    timeBudgetMs: z.number().int().positive().max(MAX_WALK_TIME_BUDGET_MS),
  }),
  z.object({
    op: z.literal('searchContent'),
    path: filePath,
    query: z.string().min(1).max(MAX_SEARCH_QUERY_LENGTH),
    caseSensitive: z.boolean(),
    wholeWord: z.boolean(),
    regex: z.boolean(),
    include: z.array(z.string().max(MAX_SEARCH_GLOB_LENGTH)).max(MAX_SEARCH_GLOBS),
    exclude: z.array(z.string().max(MAX_SEARCH_GLOB_LENGTH)).max(MAX_SEARCH_GLOBS),
    maxHits: z.number().int().positive().max(MAX_SEARCH_HITS),
    timeBudgetMs: z.number().int().positive().max(MAX_WALK_TIME_BUDGET_MS),
  }),
  z.object({ op: z.literal('realpath'), path: filePath }),
  z.object({ op: z.literal('readlink'), path: filePath }),
  z.object({ op: z.literal('writeUploadChunk'), path: filePath, offset: z.number().int().nonnegative(), dataBase64: z.string(), ownerOnly: z.boolean().optional() }),
  z.object({
    op: z.literal('commitUpload'),
    staging: filePath,
    target: filePath,
    overwrite: z.boolean(),
    expect: z.object({ mtimeMs: z.number().optional(), sha256: sha256.optional() }).optional(),
  }),
  z.object({ op: z.literal('hashFile'), path: filePath }),
]);
export type FileOpRequest = z.infer<typeof fileOpRequestSchema>;

const entryKind = z.enum(['file', 'directory', 'symlink', 'other']);
const fileStatSchema = z.object({ kind: entryKind, size: z.number(), mtimeMs: z.number(), ctimeMs: z.number().optional(), mode: z.number(), ageMs: z.number().optional() });
const errorCode = z.enum(['NOT_FOUND', 'NOT_A_DIRECTORY', 'NOT_A_FILE', 'ALREADY_EXISTS', 'PERMISSION_DENIED', 'TOO_LARGE', 'CONFLICT', 'SYMLINK_REFUSED', 'INVALID_PATH', 'NO_SPACE', 'RESTORE_FAILED', 'UNSUPPORTED', 'FAILED']);

/** The body of a response: the result, or the {@link FileOpsError} the operation ended with (HTTP 200 for both; a bad request is 400). */
const fileOpResponseSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({
    ok: z.literal(false),
    code: errorCode,
    message: z.string(),
    details: z.object({ size: z.number().optional(), currentMtimeMs: z.number().nullable().optional(), hashUnavailable: z.boolean().optional(), backupPath: z.string().optional(), stagedPath: z.string().optional() }),
  }),
]);
export type FileOpResponse = z.infer<typeof fileOpResponseSchema>;

const resultSchemas = {
  list: z.array(z.object({ name: z.string(), kind: entryKind, size: z.number().optional(), mtimeMs: z.number().optional() })),
  stat: fileStatSchema.nullable(),
  read: z.object({ dataBase64: z.string(), stat: fileStatSchema }),
  write: z.object({ mtimeMs: z.number(), sha256 }),
  writeOwnerOnly: z.object({ mtimeMs: z.number(), sha256 }),
  create: z.object({ created: z.boolean() }),
  createOwnerOnly: z.object({ created: z.boolean() }),
  remove: z.null(),
  unlink: z.null(),
  rename: z.null(),
  replaceDirectory: z.null(),
  walk: z.object({ entries: z.array(z.object({ path: z.string(), mtimeMs: z.number() })), truncated: z.boolean() }),
  searchContent: z.object({
    hits: z.array(z.object({
      path: z.string(), line: z.number(), column: z.number(), text: z.string(), matchStart: z.number(), matchEnd: z.number(),
    })),
    truncated: z.boolean(),
    timedOut: z.boolean(),
  }),
  realpath: z.string(),
  readlink: z.string(),
  writeUploadChunk: z.null(),
  commitUpload: z.object({ mtimeMs: z.number(), size: z.number() }),
  hashFile: z.string(),
};

async function perform(ops: IFileOps, request: FileOpRequest, signal: AbortSignal | undefined): Promise<unknown> {
  switch (request.op) {
    case 'list': return ops.list(request.path);
    case 'stat': return ops.stat(request.path, { followLinks: request.followLinks, withAge: request.withAge });
    case 'read': {
      // A head read returns at most `headBytes`, so the size limit of a whole read does not apply to it.
      const maxBytes = request.maxBytes ?? (request.headBytes === undefined ? MAX_FILE_OPS_BYTES : undefined);
      const { data, stat } = await ops.read(request.path, { maxBytes, headBytes: request.headBytes });
      return { dataBase64: data.toString('base64'), stat };
    }
    case 'write': {
      const data = Buffer.from(request.dataBase64, 'base64');
      if (data.length > MAX_FILE_OPS_BYTES) throw new FileOpsError('TOO_LARGE', `Content too large (${data.length} bytes, limit ${MAX_FILE_OPS_BYTES})`, { size: data.length });
      return ops.write(request.path, data, { expect: request.expect });
    }
    case 'writeOwnerOnly': {
      const data = Buffer.from(request.dataBase64, 'base64');
      if (data.length > MAX_FILE_OPS_BYTES) throw new FileOpsError('TOO_LARGE', `Content too large (${data.length} bytes, limit ${MAX_FILE_OPS_BYTES})`, { size: data.length });
      return ops.write(request.path, data, { expect: request.expect, ownerOnly: true });
    }
    case 'create': return ops.create(request.path, request.kind, { recursive: request.recursive });
    case 'createOwnerOnly': return ops.create(request.path, request.kind, { recursive: request.recursive, ownerOnly: true });
    case 'remove': await ops.remove(request.path); return null;
    case 'unlink': await ops.unlink(request.path); return null;
    case 'rename': await ops.rename(request.from, request.to); return null;
    case 'replaceDirectory': await ops.replaceDirectory(request.staging, request.target); return null;
    case 'walk': return ops.walk(request.path, { excludeNames: request.excludeNames, maxEntries: request.maxEntries, timeBudgetMs: request.timeBudgetMs, signal });
    case 'searchContent': {
      const { path, query, caseSensitive, wholeWord, regex, include, exclude, maxHits, timeBudgetMs } = request;
      return ops.searchContent(path, { query, caseSensitive, wholeWord, regex, include, exclude, maxHits, timeBudgetMs });
    }
    case 'realpath': return ops.realpath(request.path);
    case 'readlink': return ops.readlink(request.path);
    case 'writeUploadChunk': {
      const data = Buffer.from(request.dataBase64, 'base64');
      if (data.length > MAX_FILE_OPS_BYTES) throw new FileOpsError('TOO_LARGE', `Content too large (${data.length} bytes, limit ${MAX_FILE_OPS_BYTES})`, { size: data.length });
      await ops.writeUploadChunk(request.path, request.offset, data, { ownerOnly: request.ownerOnly });
      return null;
    }
    case 'commitUpload': return ops.commitUpload(request.staging, request.target, { overwrite: request.overwrite, expect: request.expect });
    case 'hashFile': return ops.hashFile(request.path);
  }
}

/** The agent side: performs the operation with the same code the hub uses for its own files and reports how it ended. Unexpected errors propagate. */
export async function executeFileOp(ops: IFileOps, request: FileOpRequest, signal?: AbortSignal): Promise<FileOpResponse> {
  try {
    return { ok: true, result: await perform(ops, request, signal) };
  } catch (err) {
    if (err instanceof FileOpsError) return { ok: false, code: err.code, message: err.message, details: err.details };
    throw err;
  }
}

/**
 * The hub side: an {@link IFileOps} whose every operation is one request to an agent's `POST /api/fileops`. `send` carries a
 * request and returns the response body (it throws for an agent that cannot be reached or that answered with an HTTP error).
 */
export class RemoteFileOps implements IFileOps {
  /** `workBytes`: how much the host has to read or write to answer, for operations whose time grows with a file. */
  constructor(readonly platform: HostPlatform, private readonly send: (request: FileOpRequest, workBytes?: number, signal?: AbortSignal) => Promise<unknown>) {}

  private async call<K extends keyof typeof resultSchemas>(op: K, request: FileOpRequest, workBytes?: number, signal?: AbortSignal): Promise<z.infer<(typeof resultSchemas)[K]>> {
    const response = fileOpResponseSchema.parse(await this.send(request, workBytes, signal));
    if (!response.ok) throw new FileOpsError(response.code, response.message, response.details);
    return resultSchemas[op].parse(response.result) as z.infer<(typeof resultSchemas)[K]>;
  }

  list(path: string): Promise<DirEntry[]> {
    return this.call('list', { op: 'list', path });
  }

  stat(path: string, options: { followLinks?: boolean; withAge?: boolean } = {}): Promise<FileStat | null> {
    return this.call('stat', { op: 'stat', path, followLinks: options.followLinks, withAge: options.withAge });
  }

  async read(path: string, options: { maxBytes?: number; headBytes?: number } = {}): Promise<FileContent> {
    const { dataBase64, stat } = await this.call('read', { op: 'read', path, maxBytes: options.maxBytes, headBytes: options.headBytes });
    return { data: Buffer.from(dataBase64, 'base64'), stat };
  }

  write(path: string, data: Buffer, options: WriteOptions = {}): Promise<WriteResult> {
    const dataBase64 = data.toString('base64');
    if (options.ownerOnly) return this.call('writeOwnerOnly', { op: 'writeOwnerOnly', path, dataBase64, expect: options.expect });
    return this.call('write', { op: 'write', path, dataBase64, expect: options.expect });
  }

  create(path: string, kind: 'file' | 'directory', options: CreateOptions = {}): Promise<{ created: boolean }> {
    if (options.ownerOnly) return this.call('createOwnerOnly', { op: 'createOwnerOnly', path, kind, recursive: options.recursive });
    return this.call('create', { op: 'create', path, kind, recursive: options.recursive });
  }

  async unlink(path: string): Promise<void> {
    await this.call('unlink', { op: 'unlink', path });
  }

  async remove(path: string): Promise<void> {
    await this.call('remove', { op: 'remove', path });
  }

  async rename(from: string, to: string): Promise<void> {
    await this.call('rename', { op: 'rename', from, to });
  }

  async replaceDirectory(staging: string, target: string): Promise<void> {
    await this.call('replaceDirectory', { op: 'replaceDirectory', staging, target });
  }

  walk(root: string, options: WalkOptions): Promise<WalkResult> {
    return this.call('walk', { op: 'walk', path: root, excludeNames: options.excludeNames, maxEntries: options.maxEntries, timeBudgetMs: options.timeBudgetMs }, undefined, options.signal);
  }

  searchContent(root: string, options: ContentSearchOptions): Promise<ContentSearchResult> {
    return this.call('searchContent', { op: 'searchContent', path: root, ...options });
  }

  readlink(path: string): Promise<string> {
    return this.call('readlink', { op: 'readlink', path });
  }

  realpath(path: string): Promise<string> {
    return this.call('realpath', { op: 'realpath', path });
  }

  async writeUploadChunk(staging: string, offset: number, data: Buffer, options: { ownerOnly?: boolean } = {}): Promise<void> {
    await this.call('writeUploadChunk', { op: 'writeUploadChunk', path: staging, offset, dataBase64: data.toString('base64'), ownerOnly: options.ownerOnly });
  }

  commitUpload(staging: string, target: string, options: CommitUploadOptions): Promise<{ mtimeMs: number; size: number }> {
    return this.call('commitUpload', { op: 'commitUpload', staging, target, overwrite: options.overwrite, expect: options.expect }, options.size);
  }

  hashFile(path: string, size?: number): Promise<string> {
    return this.call('hashFile', { op: 'hashFile', path }, size);
  }
}
