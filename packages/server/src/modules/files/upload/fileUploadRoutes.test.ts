import { createHash, randomBytes } from 'crypto';
import { copyFileSync, existsSync, truncateSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, chmodSync } from 'fs';
import { request as httpRequest } from 'http';
import { homedir, tmpdir } from 'os';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalFileOps, localFileOpsHost } from '../../../shared/fs/LocalFileOps';
import { executeFileOp, fileOpRequestSchema, MAX_FILE_OPS_BYTES, RemoteFileOps, type FileOpRequest } from '../../../shared/fs/fileOpsWire';
import type { IFileOps } from '../../../shared/fs/fileOps';
import { up as createSettings } from '../../../shared/db/migrations/089_file_upload_settings';
import { AgentFileOpOutdatedError } from '../../servers/transport/agentFileOpsProtocol';
import { ShellFileOps } from '../../servers/transport/ShellFileOps';
import { fileUploadRoutes } from './fileUploadRoutes';
import { SqliteFileUploadSettingsRepository } from './SqliteFileUploadSettingsRepository';
import { SqliteUploadStagingRepository } from './SqliteUploadStagingRepository';
import { STALE_STAGING_MS } from './uploadStaging';
import { FileOpsError } from '../../../shared/fs/fileOps';
import { AgentUnreachableError } from '../../servers/transport/AgentUnreachableError';

const MB = 1024 * 1024;
const local = new LocalFileOps(localFileOpsHost({ platform: process.platform, homeDir: homedir() }));

/** An agent server: every operation crosses the wire (schema, base64, the agent's own executor). */
function remote(sent: FileOpRequest[], fail?: (request: FileOpRequest) => Error | undefined): IFileOps {
  return new RemoteFileOps(local.platform, async (request) => {
    const error = fail?.(request);
    if (error) throw error;
    sent.push(request);
    return JSON.parse(JSON.stringify(await executeFileOp(local, fileOpRequestSchema.parse(JSON.parse(JSON.stringify(request))))));
  });
}

let base: string;
let root: string;
let app: FastifyInstance;
let settings: SqliteFileUploadSettingsRepository;
let records: SqliteUploadStagingRepository;
let ops: IFileOps;

beforeEach(async () => {
  base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'azito-upload-')));
  root = path.join(base, 'work');
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  const db = new Database(':memory:');
  createSettings(db);
  settings = new SqliteFileUploadSettingsRepository(db);
  records = new SqliteUploadStagingRepository(db);
  ops = local;
  app = Fastify();
  app.decorateRequest('principal', undefined);
  app.addHook('onRequest', async (request) => { request.principal = { class: request.headers['x-task'] ? 'task' : 'operator' } as never; });
  await app.register(multipart, { limits: { fileSize: 2 * MB } });
  await app.register(fileUploadRoutes, {
    serverRepo: { findByName: (name: string) => (name === 'host' ? { name: 'host' } : undefined) } as never,
    projectServerRepo: { find: (id: number) => (id === 1 ? { workingDirectory: root } : null) } as never,
    transportFactory: { getFileOps: () => ops },
    uploadSettingsRepo: settings,
    stagingRepo: records,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
});

afterEach(async () => {
  // An answer can arrive before the server has read the end of the body: closing at that moment would wait for the client's keep-alive.
  const closed = app.close();
  app.server.closeAllConnections();
  await closed;
  rmSync(base, { recursive: true, force: true });
});

const url = (suffix = '') => `http://127.0.0.1:${(app.server.address() as { port: number }).port}/api/servers/host/files/upload${suffix}`;

function form(relativePath: string, data: Buffer, fields: Record<string, string> = {}): FormData {
  const body = new FormData();
  const values = { projectId: '1', destination: path.join(root, 'docs'), path: relativePath, size: String(data.length), conflict: 'fail', ...fields };
  for (const [name, value] of Object.entries(values)) body.append(name, value);
  body.append('file', new Blob([new Uint8Array(data)]), 'x');
  return body;
}

async function upload(relativePath: string, data: Buffer, fields: Record<string, string> = {}) {
  const response = await fetch(url(), { method: 'POST', body: form(relativePath, data, fields) });
  return { status: response.status, body: await response.json() as { code?: string; file?: { name: string; path: string; size: number } } };
}

async function check(paths: string[], fields: Record<string, unknown> = {}) {
  const response = await fetch(url('/check'), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: 1, destination: path.join(root, 'docs'), paths, ...fields }),
  });
  return { status: response.status, body: await response.json() as { code?: string; maxFileSize: number; conflicts: Array<{ path: string; mtimeMs: number; sha256?: string }>; rejected: Array<{ path: string; code: string }> } };
}

const staged = (dir: string): string[] => readdirSync(dir).filter((name) => name.endsWith('.part'));
const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const docs = (name: string): string => path.join(root, 'docs', name);

describe('POST /api/servers/:name/files/upload', () => {
  it('writes a new file, and the folders above it, inside the working directory', async () => {
    const data = Buffer.from('hello');
    const result = await upload('a/b/note.txt', data);
    expect(result).toMatchObject({ status: 200, body: { file: { name: 'note.txt', size: 5 } } });
    expect(readFileSync(docs('a/b/note.txt'))).toEqual(data);
    expect(staged(docs('a/b'))).toEqual([]);
  });

  it('takes a file of exactly the limit and refuses one byte more, past the plugin default as well', async () => {
    settings.update({ maxFileSize: 3 * MB });
    expect((await upload('exact.bin', Buffer.alloc(3 * MB))).status).toBe(200);
    expect(await upload('over.bin', Buffer.alloc(3 * MB + 1))).toMatchObject({ status: 413, body: { code: 'too_large' } });
    // A sender that understates the size is stopped by the limit on the body itself.
    expect((await upload('lied.bin', Buffer.alloc(4 * MB), { size: '10' })).status).toBeGreaterThanOrEqual(400);
    expect(readdirSync(path.join(root, 'docs'))).toEqual(['exact.bin']);
  });

  it('sends a file over the agent’s per-request limit in pieces and puts it together intact', async () => {
    const sent: FileOpRequest[] = [];
    ops = remote(sent);
    const data = randomBytes(MAX_FILE_OPS_BYTES + 5 * MB);
    expect((await upload('big.bin', data)).status).toBe(200);
    expect(sha(readFileSync(docs('big.bin')))).toBe(sha(data));
    const chunks = sent.filter((request) => request.op === 'writeUploadChunk');
    expect(chunks.length).toBe(1 + Math.ceil(data.length / (4 * MB)));
    expect(staged(path.join(root, 'docs'))).toEqual([]);
  }, 60_000);

  it('removes the staging file when the sender goes away in the middle', async () => {
    const { port } = app.server.address() as { port: number };
    const boundary = 'azito-boundary';
    const field = (name: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
    const request = httpRequest({ port, host: '127.0.0.1', method: 'POST', path: '/api/servers/host/files/upload', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } });
    request.on('error', () => undefined);
    request.write(field('projectId', '1') + field('destination', path.join(root, 'docs')) + field('path', 'cut.bin') + field('size', String(10 * MB)) + field('conflict', 'fail')
      + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x"\r\n\r\n`);
    settings.update({ maxFileSize: 20 * MB });
    request.write(Buffer.alloc(5 * MB));
    const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 25)); };
    await until(() => staged(path.join(root, 'docs')).length === 1);
    expect(staged(path.join(root, 'docs'))).toHaveLength(1);
    request.destroy();
    await until(() => readdirSync(path.join(root, 'docs')).length === 0);
    expect(readdirSync(path.join(root, 'docs'))).toEqual([]);
  });

  it('removes the staging file when the host fails in the middle, and says why', async () => {
    const sent: FileOpRequest[] = [];
    ops = remote(sent, (request) => (request.op === 'commitUpload' ? new Error('boom') : undefined));
    expect((await upload('x.bin', Buffer.from('1'))).status).toBe(500);
    expect(readdirSync(path.join(root, 'docs'))).toEqual([]);
  });

  it('refuses a taken name by default, numbers it with keepBoth, also when two arrive at once', async () => {
    writeFileSync(docs('r.xlsx'), 'old');
    expect(await upload('r.xlsx', Buffer.from('new'))).toMatchObject({ status: 409, body: { code: 'exists' } });
    const both = await Promise.all([upload('r.xlsx', Buffer.from('one'), { conflict: 'keepBoth' }), upload('r.xlsx', Buffer.from('two'), { conflict: 'keepBoth' })]);
    expect(both.map((result) => result.body.file?.name).sort()).toEqual(['r (2).xlsx', 'r (3).xlsx']);
    const raced = await Promise.all([upload('n.txt', Buffer.from('a')), upload('n.txt', Buffer.from('b'))]);
    expect(raced.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(readFileSync(docs('r.xlsx'), 'utf8')).toBe('old');
    expect(staged(path.join(root, 'docs'))).toEqual([]);
  });

  it('overwrites only what was there when asked, keeping its permissions', async () => {
    writeFileSync(docs('s.sh'), 'old');
    chmodSync(docs('s.sh'), 0o750);
    const mode = statSync(docs('s.sh')).mode;
    const [conflict] = (await check(['s.sh'])).body.conflicts;
    expect(conflict.sha256).toBe(sha(Buffer.from('old')));
    const expectation = { conflict: 'overwrite', expectMtimeMs: String(conflict.mtimeMs), expectSha256: conflict.sha256! };
    expect((await upload('s.sh', Buffer.from('new'), expectation)).status).toBe(200);
    expect(readFileSync(docs('s.sh'), 'utf8')).toBe('new');
    expect(statSync(docs('s.sh')).mode).toBe(mode);
    expect(await upload('s.sh', Buffer.from('again'), expectation)).toMatchObject({ status: 409, body: { code: 'changed' } });
    expect(await upload('s.sh', Buffer.from('x'), { conflict: 'overwrite' })).toMatchObject({ status: 400 });
    expect(readFileSync(docs('s.sh'), 'utf8')).toBe('new');
    expect(staged(path.join(root, 'docs'))).toEqual([]);
  });

  it('writes nothing outside the working directory, into .git, or through a link', async () => {
    const outside = path.join(base, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'secret'), 'keep');
    symlinkSync(outside, docs('out'));
    symlinkSync(path.join(outside, 'secret'), docs('link.txt'));
    symlinkSync(path.join(outside, 'gone'), docs('dangling'));
    mkdirSync(path.join(root, '.git'));
    symlinkSync(path.join(root, '.git'), docs('gitlink'));

    expect(await upload('x', Buffer.from('1'), { destination: outside })).toMatchObject({ body: { code: 'outside' } });
    expect(await upload('out/x', Buffer.from('1'))).toMatchObject({ body: { code: 'outside' } });
    expect(await upload('../../x', Buffer.from('1'))).toMatchObject({ body: { code: 'invalid_name' } });
    expect(await upload('.git/config', Buffer.from('1'))).toMatchObject({ body: { code: 'git' } });
    expect(await upload('gitlink/config', Buffer.from('1'))).toMatchObject({ body: { code: 'git' } });
    expect((await upload('dangling/x', Buffer.from('1'))).status).toBeGreaterThanOrEqual(400);
    const [conflict] = (await check(['link.txt'])).body.conflicts;
    expect(conflict).toMatchObject({ kind: 'symlink' });
    expect(await upload('link.txt', Buffer.from('1'))).toMatchObject({ body: { code: 'exists' } });
    expect(await upload('link.txt', Buffer.from('1'), { conflict: 'overwrite', expectMtimeMs: '1', expectSha256: '0'.repeat(64) })).toMatchObject({ body: { code: 'symlink' } });
    expect(readdirSync(outside)).toEqual(['secret']);
    expect(readFileSync(path.join(outside, 'secret'), 'utf8')).toBe('keep');
    expect(readdirSync(path.join(root, '.git'))).toEqual([]);
  });

  it('says an agent is too old, and one without a recorded OS, before anything is written', async () => {
    ops = remote([], (request) => (request.op === 'writeUploadChunk' ? new AgentFileOpOutdatedError('host', request.op) : undefined));
    expect(await check(['a'])).toMatchObject({ status: 501, body: { code: 'agent_outdated' } });
    expect(await upload('a', Buffer.from('1'))).toMatchObject({ status: 501, body: { code: 'agent_outdated' } });

    const shell = new ShellFileOps({ exec: async () => { throw new Error('no shell route for uploads'); } });
    await expect(shell.writeUploadChunk('/w/.azito-upload-0000000000000000.part', 0, Buffer.alloc(0))).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(readdirSync(path.join(root, 'docs'))).toEqual([]);
  });
});

describe('POST /api/servers/:name/files/upload/check', () => {
  it('lists what is already there, what cannot be sent and the limit', async () => {
    mkdirSync(docs('sub'));
    writeFileSync(docs('sub/a.txt'), 'a');
    const { body } = await check(['sub/a.txt', 'sub/b.txt', '.git/HEAD', 'new/c.txt']);
    expect(body.conflicts.map((conflict) => conflict.path)).toEqual(['sub/a.txt']);
    expect(body.rejected).toEqual([{ path: '.git/HEAD', code: 'git' }]);
    expect(body.maxFileSize).toBe(100 * MB);
    expect(existsSync(docs('new'))).toBe(false);
    expect(records.list('host')).toEqual([]);
  });

  it('removes only the leftovers this hub recorded, never a file that merely has such a name', async () => {
    const mine = docs('.azito-upload-0123456789abcdef.part');
    const fresh = docs('.azito-upload-1123456789abcdef.part');
    const theirs = docs('.azito-upload-fedcba9876543210.part');
    const old = new Date(Date.now() - STALE_STAGING_MS - 60_000);
    for (const file of [mine, fresh, theirs]) writeFileSync(file, 'x');
    utimesSync(mine, old, old);
    utimesSync(theirs, old, old);
    records.add('host', mine);
    records.add('host', fresh);
    records.add('host', docs('.azito-upload-2123456789abcdef.part'));
    await check([]);
    expect([mine, fresh, theirs].map((file) => existsSync(file))).toEqual([false, true, true]);
    expect(records.list('host')).toEqual([fresh]);
    expect(await upload('.azito-upload-00000000000000aa.part', Buffer.from('1'))).toMatchObject({ body: { code: 'invalid_name' } });
    expect((await check(['.AZITO-UPLOAD-00000000000000AA.PART'])).body.rejected).toMatchObject([{ code: 'invalid_name' }]);
  });

  it('keeps the record of a staging file the host could not remove after putting its copy in place', async () => {
    ops = Object.assign(Object.create(local) as IFileOps, {
      commitUpload: async (staging: string, target: string, options: { size: number }) => { copyFileSync(staging, target); return { mtimeMs: 0, size: options.size }; },
      unlink: async () => { throw new Error('busy'); },
    });
    expect((await upload('kept.txt', Buffer.from('x'))).status).toBe(200);
    expect(records.list('host')).toEqual([docs(staged(root + '/docs')[0])]);
  });

  // `chmod` cannot take reading away on Windows.
  it.skipIf(process.platform === 'win32')('treats one unreadable file as that file’s matter', async () => {
    writeFileSync(docs('locked'), 'x');
    writeFileSync(docs('open'), 'y');
    chmodSync(docs('locked'), 0o000);
    const { status, body } = await check(['locked', 'open', 'new']);
    expect(status).toBe(200);
    expect(body.conflicts).toMatchObject([{ path: 'locked', unverifiable: 'permission' }, { path: 'open', sha256: sha(Buffer.from('y')) }]);
    chmodSync(docs('locked'), 0o600);
  });

  it('does not offer to overwrite a file too large to check, and the upload needs the hash', async () => {
    writeFileSync(docs('huge.bin'), '');
    truncateSync(docs('huge.bin'), 1024 * MB + 1);
    const [conflict] = (await check(['huge.bin'])).body.conflicts;
    expect(conflict).toMatchObject({ unverifiable: 'too_large' });
    expect(conflict.sha256).toBeUndefined();
    expect(await upload('huge.bin', Buffer.from('1'), { conflict: 'overwrite', expectMtimeMs: String(conflict.mtimeMs) })).toMatchObject({ status: 400 });
    expect(statSync(docs('huge.bin')).size).toBe(1024 * MB + 1);
  });

  it('says why a host could not be asked instead of calling it outside the folder', async () => {
    ops = remote([], () => new AgentUnreachableError('host', 'refused'));
    expect(await check(['a'])).toMatchObject({ status: 503, body: { code: 'unreachable' } });
    expect(await upload('a', Buffer.from('1'))).toMatchObject({ status: 503, body: { code: 'unreachable' } });
  });

  it('says a file is in the way of a folder', async () => {
    writeFileSync(docs('f'), 'x');
    const { rejected } = (await check(['f/a', 'f/b/c', 'ok'])).body;
    expect(rejected.sort((a, b) => a.path.localeCompare(b.path))).toEqual([{ path: 'f/a', code: 'not_directory' }, { path: 'f/b/c', code: 'not_directory' }]);
    expect(await upload('f/a', Buffer.from('1'))).toMatchObject({ body: { code: 'not_directory' } });
    expect(await upload('f/b/c', Buffer.from('1'))).toMatchObject({ body: { code: 'not_directory' } });
  });

  it('says so as well when the host answers "not found" below a file, as Windows does', async () => {
    writeFileSync(docs('f'), 'x');
    const notFound = async <T>(work: () => Promise<T>): Promise<T> => {
      try { return await work(); } catch (err) {
        throw err instanceof FileOpsError && err.code === 'NOT_A_DIRECTORY' ? new FileOpsError('NOT_FOUND', err.message) : err;
      }
    };
    ops = Object.assign(Object.create(local) as IFileOps, {
      realpath: (target: string) => notFound(() => local.realpath(target)),
      stat: (target: string) => notFound(() => local.stat(target)).catch(() => null),
      create: (...args: Parameters<IFileOps['create']>) => notFound(() => local.create(...args)),
    });
    expect((await check(['f/b/c'])).body.rejected).toEqual([{ path: 'f/b/c', code: 'not_directory' }]);
    expect(await upload('f/b/c', Buffer.from('1'))).toMatchObject({ body: { code: 'not_directory' } });
  });

  it('refuses a name that is too long before anything is sent, and numbers a longest one', async () => {
    expect((await check(['a'.repeat(256)])).body.rejected).toMatchObject([{ code: 'invalid_name' }]);
    const longest = `${'あ'.repeat(83)}.tx`;
    writeFileSync(docs(longest), 'x');
    const result = await upload(longest, Buffer.from('1'), { conflict: 'keepBoth' });
    expect(result.status).toBe(200);
    expect(result.body.file?.name).toMatch(/ \(2\)\.tx$/);
  });

  it('keeps what was sent when it may be the only copy, or when the commit was not answered', async () => {
    ops = remote([], (request) => (request.op === 'commitUpload' ? new FileOpsError('RESTORE_FAILED', 'old at A, new at B') : undefined));
    expect(await upload('a', Buffer.from('sent'))).toMatchObject({ status: 500, body: { code: 'restore_failed' } });
    ops = remote([], (request) => (request.op === 'commitUpload' ? new AgentUnreachableError('host', 'timeout') : undefined));
    expect(await upload('b', Buffer.from('sent'))).toMatchObject({ status: 504, body: { code: 'outcome_unknown' } });
    expect(staged(path.join(root, 'docs'))).toHaveLength(2);
    expect(records.list('host')).toEqual([]);
  });

  it('makes an empty folder of a sent tree', async () => {
    const response = await fetch(url('/directory'), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 1, destination: path.join(root, 'docs'), path: 'empty/inner' }),
    });
    expect(response.status).toBe(200);
    expect(statSync(docs('empty/inner')).isDirectory()).toBe(true);
  });
});

describe('upload settings', () => {
  it('accepts 1 MB to 1024 MB', async () => {
    const put = (maxFileSize: number) => app.inject({ method: 'PUT', url: '/api/files/upload-settings', payload: { maxFileSize } });
    expect((await put(1024 * MB)).statusCode).toBe(200);
    expect((await put(1024 * MB + 1)).statusCode).toBe(400);
    expect((await put(MB - 1)).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/files/upload-settings' })).json()).toEqual({ maxFileSize: 1024 * MB });
    expect((await app.inject({ method: 'PUT', url: '/api/files/upload-settings', headers: { 'x-task': '1' }, payload: { maxFileSize: MB } })).statusCode).toBe(403);
  });
});
