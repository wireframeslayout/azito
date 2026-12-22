import Fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mapAppError } from '../../app/mapAppError';
import { LocalFileOps, localFileOpsHost } from '../../shared/fs/LocalFileOps';
import type { IFileOps } from '../../shared/fs/fileOps';
import { TaskTempFiles, type TaskTempServer } from '../../shared/os/taskTempFiles';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { IWindowRepository, Window } from './Window';
import { ATTACHMENT_RETENTION_MS, MAX_ATTACHMENT_BYTES, WindowAttachmentService } from './WindowAttachmentService';
import { attachmentDisplayName, buildAttachmentPath } from './windowAttachmentPath';
import windowAttachmentRoutes from './windowAttachmentRoutes';

const BOUNDARY = 'azitoboundary';

function multipartBody(filename: string, content: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    content,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
}

describe('POST /api/windows/:id/attachments', () => {
  let app: FastifyInstance;
  let tmp: string;
  let windows: Record<number, Window>;
  let servers: Record<string, ServerConfig>;
  let ops: Record<string, IFileOps>;
  let tempServers: Record<string, TaskTempServer>;
  let tempFailure: Error | null;
  let clock: number;

  beforeEach(async () => {
    tmp = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'azito-attach-')));
    const hubDir = path.join(tmp, 'hub');
    mkdirSync(hubDir);
    const local = new LocalFileOps(localFileOpsHost({ platform: process.platform, homeDir: tmp }));
    windows = { 7: { id: 7, serverName: 'local' } as Window, 8: { id: 8, serverName: 'ag' } as Window, 9: { id: 9, serverName: 'gone' } as Window };
    servers = { local: { name: 'local', type: 'local' } as ServerConfig, ag: { name: 'ag', type: 'agent' } as ServerConfig };
    ops = { local, ag: local };
    tempServers = { local: { type: 'local' }, ag: { type: 'agent', platform: 'linux', tmpDir: path.join(tmp, 'agent-tmp') } };
    tempFailure = null;
    clock = Date.now();
    mkdirSync(path.join(tmp, 'agent-tmp'));

    const transportFactory = {
      taskTempServer: async (server: ServerConfig) => { if (tempFailure) throw tempFailure; return tempServers[server.name]; },
      getFileOps: (server: ServerConfig) => ops[server.name],
    } as unknown as TransportFactory;
    const service = new WindowAttachmentService(
      { findById: (id: number) => windows[id] } as unknown as IWindowRepository,
      { findByName: (name: string) => servers[name] ?? null } as never,
      transportFactory,
      new TaskTempFiles(hubDir, process.platform),
      () => clock,
    );
    app = Fastify();
    const defaultHandler = app.errorHandler;
    app.setErrorHandler((err, request, reply) => {
      const mapped = mapAppError(err);
      if (mapped) return reply.status(mapped.status).send(mapped.body);
      return defaultHandler.call(app, err, request, reply);
    });
    await app.register(multipart, { limits: { fileSize: 52_428_800 } });
    await app.register(windowAttachmentRoutes, { attachmentService: service });
  });
  afterEach(async () => { await app.close(); rmSync(tmp, { recursive: true, force: true }); });

  const upload = (id: number | string, filename: string, content: Buffer) => app.inject({
    method: 'POST', url: `/api/windows/${id}/attachments`,
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    payload: multipartBody(filename, content),
  });

  it('writes the file under the hub temp folder for a local server and answers its absolute path', async () => {
    const content = Buffer.from('hello attachment');
    const res = await upload(7, 'memo.txt', content);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { path: string; name: string; size: number };
    expect(body.name).toBe('memo.txt');
    expect(body.size).toBe(content.length);
    expect(path.dirname(body.path)).toBe(path.join(tmp, 'hub', 'azito-attachments', 'w7'));
    expect(path.basename(body.path)).toMatch(/^\d+_[0-9a-f]{8}_memo\.txt$/);
    expect(readFileSync(body.path)).toEqual(content);
  });

  it('writes under the temp folder the agent reports for an agent server, through that host\'s file operations', async () => {
    const res = await upload(8, 'a.png', Buffer.from([1, 2, 3]));
    expect(res.statusCode).toBe(200);
    expect((res.json() as { path: string }).path.startsWith(path.join(tmp, 'agent-tmp', 'azito-attachments', 'w8') + path.sep)).toBe(true);
  });

  it('answers 404 for a window that does not exist, or whose server is gone', async () => {
    expect((await upload(99, 'a.txt', Buffer.from('x'))).statusCode).toBe(404);
    expect((await upload(9, 'a.txt', Buffer.from('x'))).statusCode).toBe(404);
  });

  it('answers 400 for a bad window id and for a request with no file', async () => {
    expect((await upload('abc', 'a.txt', Buffer.from('x'))).statusCode).toBe(400);
    const res = await app.inject({ method: 'POST', url: '/api/windows/7/attachments', headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` }, payload: `--${BOUNDARY}--\r\n` });
    expect(res.statusCode).toBe(400);
  });

  it('answers 400 empty for an empty file', async () => {
    const res = await upload(7, 'empty.txt', Buffer.alloc(0));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'empty' });
  });

  it('answers 413 with the limit for a file over 25 MiB and writes nothing', async () => {
    const res = await upload(7, 'big.bin', Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 1));
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: 'too_large', maxBytes: MAX_ATTACHMENT_BYTES });
    expect(existsSync(path.join(tmp, 'hub', 'azito-attachments'))).toBe(false);
  });

  it('accepts a file of exactly the limit', async () => {
    const res = await upload(7, 'max.bin', Buffer.alloc(MAX_ATTACHMENT_BYTES, 1));
    expect(res.statusCode).toBe(200);
  });

  it('never lets a name with separators, `..` or control characters leave the window folder', async () => {
    const dir = path.join(tmp, 'hub', 'azito-attachments', 'w7');
    for (const name of ['../../evil.txt', '..\\..\\evil.txt', '/etc/passwd', 'a\x01b\x7f.txt', '.hidden']) {
      const res = await upload(7, name, Buffer.from('x'));
      expect(res.statusCode).toBe(200);
      const stored = (res.json() as { path: string }).path;
      expect(path.dirname(stored)).toBe(dir);
      expect(path.basename(stored)).not.toMatch(/[\\/\x00-\x1f\x7f]/);
    }
    expect(existsSync(path.join(tmp, 'hub', 'evil.txt'))).toBe(false);
    expect(readdirSync(path.join(tmp, 'hub', 'azito-attachments'))).toEqual(['w7']);
  });

  it('removes files older than 7 days from the window folder on upload, and keeps newer ones and other windows', async () => {
    const dir = path.join(tmp, 'hub', 'azito-attachments', 'w7');
    const other = path.join(tmp, 'hub', 'azito-attachments', 'w8');
    mkdirSync(dir, { recursive: true });
    mkdirSync(other, { recursive: true });
    const old = path.join(dir, 'old.txt');
    const fresh = path.join(dir, 'fresh.txt');
    const otherOld = path.join(other, 'old.txt');
    for (const p of [old, fresh, otherOld]) writeFileSync(p, 'x');
    const longAgo = new Date(clock - ATTACHMENT_RETENTION_MS - 60_000);
    utimesSync(old, longAgo, longAgo);
    utimesSync(otherOld, longAgo, longAgo);
    const res = await upload(7, 'new.txt', Buffer.from('n'));
    expect(res.statusCode).toBe(200);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(otherOld)).toBe(true);
    expect(existsSync((res.json() as { path: string }).path)).toBe(true);
  });

  it('still succeeds when the cleanup fails', async () => {
    const real = ops.local;
    ops.local = new Proxy(real, { get: (target, prop, receiver) => (prop === 'list' ? () => Promise.reject(new Error('boom')) : Reflect.get(target, prop, receiver)) });
    const res = await upload(7, 'ok.txt', Buffer.from('x'));
    expect(res.statusCode).toBe(200);
  });

  it('does not hide an unreachable agent: it is answered 503 and nothing is written', async () => {
    tempFailure = new AgentUnreachableError('ag', 'timeout');
    const res = await upload(8, 'a.txt', Buffer.from('x'));
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: 'agent_unreachable', server: 'ag' });
  });
});

describe('attachment names and paths by the host\'s own rules', () => {
  it('keeps the name of a POSIX host and shortens a long one while keeping the extension', () => {
    expect(attachmentDisplayName('日本語 a:b.png', 'linux')).toBe('日本語 a:b.png');
    const long = attachmentDisplayName('あ'.repeat(200) + '.png', 'linux');
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(150);
    expect(long.endsWith('.png')).toBe(true);
  });

  it('replaces what a Windows host refuses and trailing dots and spaces', () => {
    expect(attachmentDisplayName('a:b<c>"d|e?f*.txt', 'win32')).toBe('a_b_c__d_e_f_.txt');
    expect(attachmentDisplayName('report. . ', 'win32')).toBe('report');
    expect(attachmentDisplayName('..\\..\\x.txt', 'win32')).toBe('_.._x.txt');
  });

  it('builds a backslash path in the folder for win32 and a slash path for POSIX', () => {
    const win = buildAttachmentPath('win32', 'C:\\Users\\me\\AppData\\Local\\Temp\\azito-attachments\\w3', 'a.png', 1700000000000);
    expect(win).toMatch(/^C:\\Users\\me\\AppData\\Local\\Temp\\azito-attachments\\w3\\1700000000000_[0-9a-f]{8}_a\.png$/);
    const posix = buildAttachmentPath('linux', '/tmp/azito-attachments/w3', 'a.png', 1700000000000);
    expect(posix).toMatch(/^\/tmp\/azito-attachments\/w3\/1700000000000_[0-9a-f]{8}_a\.png$/);
  });

  it('refuses a name that would leave the folder', () => {
    expect(() => buildAttachmentPath('win32', 'C:\\t\\w3', '..\\..\\x', 1)).toThrow(/leave the attachment folder/);
    expect(() => buildAttachmentPath('linux', '/tmp/w3', '../../x', 1)).toThrow(/leave the attachment folder/);
  });
});
