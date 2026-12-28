import Fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mapAppError } from '../../app/mapAppError';
import { LocalFileOps, localFileOpsHost } from '../../shared/fs/LocalFileOps';
import type { IFileOps } from '../../shared/fs/fileOps';
import { OPERATOR_PRINCIPAL, type Principal } from '../../shared/auth/Principal';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import type { ServerConfig } from '../servers/Server';
import { AgentFileOpOutdatedError } from '../servers/transport/agentFileOpsProtocol';
import { AgentHostOutdatedError } from '../servers/transport/agentHostProtocol';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { IWindowRepository, Window } from './Window';
import { ATTACHMENT_RETENTION_MS, MAX_ATTACHMENT_BYTES, WindowAttachmentService } from './WindowAttachmentService';
import { attachmentDisplayName, attachmentRoot, buildAttachmentPath, isStoredAttachmentName, windowAttachmentDir } from './windowAttachmentPath';
import windowAttachmentRoutes from './windowAttachmentRoutes';

const BOUNDARY = 'azitoboundary';

function multipartBody(filename: string, content: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    content,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
}

const posixOnly = process.platform === 'win32' ? it.skip : it;
const DAY = 24 * 60 * 60 * 1000;

describe('POST /api/windows/:id/attachments', () => {
  let app: FastifyInstance;
  let tmp: string;
  let hubHome: string;
  let agentHome: string;
  let windows: Record<number, Window>;
  let servers: Record<string, ServerConfig>;
  let ops: Record<string, IFileOps>;
  let homeFailure: Error | null;
  let principal: Principal | undefined;

  const attachmentsOf = (home: string, id: number): string => path.join(home, '.azito', 'attachments', `g2-w${id}`);

  beforeEach(async () => {
    tmp = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'azito-attach-')));
    hubHome = path.join(tmp, 'hub-home');
    agentHome = path.join(tmp, 'agent-home');
    mkdirSync(hubHome);
    mkdirSync(agentHome);
    const local = new LocalFileOps(localFileOpsHost({ platform: process.platform, homeDir: hubHome }));
    windows = { 7: { id: 7, serverName: 'local' } as Window, 8: { id: 8, serverName: 'ag' } as Window, 9: { id: 9, serverName: 'gone' } as Window };
    servers = { local: { name: 'local', type: 'local' } as ServerConfig, ag: { name: 'ag', type: 'agent' } as ServerConfig };
    ops = { local, ag: local };
    homeFailure = null;
    principal = OPERATOR_PRINCIPAL;

    const transportFactory = {
      hostHomeDir: async (server: ServerConfig) => { if (homeFailure) throw homeFailure; return server.name === 'local' ? hubHome : agentHome; },
      getFileOps: (server: ServerConfig) => ops[server.name],
    } as unknown as TransportFactory;
    const service = new WindowAttachmentService(
      { findById: (id: number) => windows[id] } as unknown as IWindowRepository,
      { findByName: (name: string) => servers[name] ?? null } as never,
      transportFactory,
      { find: (id: number) => (id === 3 ? { serverName: 'local', archivedAt: null } : id === 4 ? { serverName: 'local', archivedAt: 'x' } : null) },
    );
    app = Fastify();
    const defaultHandler = app.errorHandler;
    app.setErrorHandler((err, request, reply) => {
      const mapped = mapAppError(err);
      if (mapped) return reply.status(mapped.status).send(mapped.body);
      return defaultHandler.call(app, err, request, reply);
    });
    app.addHook('onRequest', async (request) => { request.principal = principal; });
    await app.register(multipart, { limits: { fileSize: 52_428_800 } });
    await app.register(windowAttachmentRoutes, { attachmentService: service });
  });
  afterEach(async () => { await app.close(); rmSync(tmp, { recursive: true, force: true }); });

  const upload = (id: number | string, filename: string, content: Buffer) => app.inject({
    method: 'POST', url: `/api/windows/${id}/attachments`,
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    payload: multipartBody(filename, content),
  });

  posixOnly('answers the path under the home where ~/.azito is a link to somewhere else', async () => {
    const elsewhere = path.join(tmp, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, path.join(hubHome, '.azito'));
    const res = await upload(7, 'memo.txt', Buffer.from('hello'));
    expect(res.statusCode).toBe(200);
    const stored = (res.json() as { path: string }).path;
    expect(path.dirname(stored)).toBe(attachmentsOf(hubHome, 7));
    expect(realpathSync.native(stored)).toBe(path.join(elsewhere, 'attachments', 'g2-w7', path.basename(stored)));
    expect(readFileSync(stored, 'utf8')).toBe('hello');
  });

  it('writes the file under the hub user\'s ~/.azito/attachments for a local server and answers its absolute path', async () => {
    const content = Buffer.from('hello attachment');
    const res = await upload(7, 'memo.txt', content);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { path: string; name: string; size: number };
    expect(body.name).toBe('memo.txt');
    expect(body.size).toBe(content.length);
    expect(path.dirname(body.path)).toBe(attachmentsOf(hubHome, 7));
    expect(path.basename(body.path)).toMatch(/^\d+_[0-9a-f]{8}_memo\.txt$/);
    expect(readFileSync(body.path)).toEqual(content);
  });

  it('stores a file for a headless conversation in its own folder, and refuses one that is gone or archived', async () => {
    const uploadFor = (id: number) => app.inject({
      method: 'POST', url: `/api/sessions/${id}/attachments`,
      headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
      payload: multipartBody('memo.txt', Buffer.from('x')),
    });
    const res = await uploadFor(3);
    expect(res.statusCode).toBe(200);
    expect(path.dirname((res.json() as { path: string }).path)).toBe(path.join(hubHome, '.azito', 'attachments', 'g2-s3'));
    for (const id of [4, 99]) expect((await uploadFor(id)).statusCode).toBe(404);
  });

  it('writes under the home folder the agent reports for an agent server, through that host\'s file operations', async () => {
    const res = await upload(8, 'a.png', Buffer.from([1, 2, 3]));
    expect(res.statusCode).toBe(200);
    expect(path.dirname((res.json() as { path: string }).path)).toBe(attachmentsOf(agentHome, 8));
    expect(existsSync(path.join(hubHome, '.azito'))).toBe(false);
  });

  posixOnly('makes the folders and the file owner-only (0700 / 0600) whatever the umask', async () => {
    const previous = process.umask(0o000);
    try {
      const res = await upload(7, 'secret.txt', Buffer.from('x'));
      expect(res.statusCode).toBe(200);
      expect(statSync(path.join(hubHome, '.azito', 'attachments')).mode & 0o777).toBe(0o700);
      expect(statSync(attachmentsOf(hubHome, 7)).mode & 0o777).toBe(0o700);
      expect(statSync((res.json() as { path: string }).path).mode & 0o777).toBe(0o600);
    } finally {
      process.umask(previous);
    }
  });

  it('answers 501 agent_outdated for an agent that cannot report its home folder, and writes nothing', async () => {
    homeFailure = new AgentHostOutdatedError('ag');
    const res = await upload(8, 'a.txt', Buffer.from('x'));
    expect(res.statusCode).toBe(501);
    expect(res.json()).toEqual({ error: 'agent_outdated' });
    expect(readdirSync(agentHome)).toEqual([]);
  });

  it('answers 501 agent_outdated for an agent that has no owner-only create, and no folder is made', async () => {
    ops.ag = new Proxy(ops.ag, { get: (target, prop, receiver) => (prop === 'create' ? () => Promise.reject(new AgentFileOpOutdatedError('ag', 'createOwnerOnly')) : Reflect.get(target, prop, receiver)) });
    const res = await upload(8, 'a.txt', Buffer.from('x'));
    expect(res.statusCode).toBe(501);
    expect(res.json()).toEqual({ error: 'agent_outdated' });
    expect(readdirSync(agentHome)).toEqual([]);
  });

  it('does not hide an unreachable agent: it is answered 503 and nothing is written', async () => {
    homeFailure = new AgentUnreachableError('ag', 'timeout');
    const res = await upload(8, 'a.txt', Buffer.from('x'));
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: 'agent_unreachable', server: 'ag' });
    expect(readdirSync(agentHome)).toEqual([]);
  });

  it.each([
    ['a task principal', { class: 'task', id: 'task-1' } as unknown as Principal],
    ['no principal', undefined],
  ])('is operator-only (compat mode too): %s gets 403 and nothing is written', async (_label, who) => {
    principal = who;
    const res = await upload(7, 'a.txt', Buffer.from('x'));
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'operator_required', operation: 'windows.attachment' });
    expect(existsSync(path.join(hubHome, '.azito'))).toBe(false);
  });

  it('answers 404 for a window that does not exist, or whose server is gone', async () => {
    expect((await upload(99, 'a.txt', Buffer.from('x'))).statusCode).toBe(404);
    expect((await upload(9, 'a.txt', Buffer.from('x'))).statusCode).toBe(404);
  });

  it('looks the window up before it reads the body: an unknown window with an oversized file is 404, not 413', async () => {
    const res = await upload(99, 'big.bin', Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 1));
    expect(res.statusCode).toBe(404);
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
    expect(existsSync(path.join(hubHome, '.azito'))).toBe(false);
  });

  it('accepts a file of exactly the limit', async () => {
    const res = await upload(7, 'max.bin', Buffer.alloc(MAX_ATTACHMENT_BYTES, 1));
    expect(res.statusCode).toBe(200);
  });

  it('never lets a name with separators, `..` or control characters leave the window folder', async () => {
    const dir = attachmentsOf(hubHome, 7);
    for (const name of ['../../evil.txt', '..\\..\\evil.txt', '/etc/passwd', 'a\x01b\x7f.txt', '.hidden']) {
      const res = await upload(7, name, Buffer.from('x'));
      expect(res.statusCode).toBe(200);
      const stored = (res.json() as { path: string }).path;
      expect(path.dirname(stored)).toBe(dir);
      expect(path.basename(stored)).not.toMatch(/[\\/\x00-\x1f\x7f]/);
    }
    expect(existsSync(path.join(hubHome, '.azito', 'evil.txt'))).toBe(false);
    expect(readdirSync(path.join(hubHome, '.azito', 'attachments'))).toEqual(['g2-w7']);
  });

  it('stores a name with spaces (including a full-width one) as one word', async () => {
    const res = await upload(7, 'Screenshot 2026-12-22 at 10.00.00\u3000x.png', Buffer.from('x'));
    expect(res.statusCode).toBe(200);
    const stored = path.basename((res.json() as { path: string }).path);
    expect(stored).toMatch(/^\d+_[0-9a-f]{8}_Screenshot_2026-12-22_at_10\.00\.00_x\.png$/);
    expect(stored).not.toMatch(/\s/u);
  });

  describe('cleanup', () => {
    const seed = (dir: string, name: string, ageMs: number, now: number): string => {
      const file = path.join(dir, name);
      writeFileSync(file, 'x');
      const when = new Date(now - ageMs);
      utimesSync(file, when, when);
      return file;
    };

    it('removes attachments older than 7 days from the window folder, and keeps newer ones and other windows', async () => {
      const dir = attachmentsOf(hubHome, 7);
      const other = attachmentsOf(hubHome, 8);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      mkdirSync(other, { recursive: true, mode: 0o700 });
      const now = Date.now();
      const old = seed(dir, '1700000000000_aabbccdd_old.txt', ATTACHMENT_RETENTION_MS + 60_000, now);
      const fresh = seed(dir, '1700000000001_aabbccee_fresh.txt', DAY, now);
      const otherOld = seed(other, '1700000000000_aabbccdd_old.txt', ATTACHMENT_RETENTION_MS + 60_000, now);
      const res = await upload(7, 'new.txt', Buffer.from('n'));
      expect(res.statusCode).toBe(200);
      expect(existsSync(old)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
      expect(existsSync(otherOld)).toBe(true);
      expect(existsSync((res.json() as { path: string }).path)).toBe(true);
    });

    it('removes only files named the way a stored attachment is: other old files, folders and links stay', async () => {
      const dir = attachmentsOf(hubHome, 7);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const now = Date.now();
      const age = ATTACHMENT_RETENTION_MS + DAY;
      const stranger = seed(dir, 'notes.txt', age, now);
      const almost = seed(dir, '1700000000000_xyz_old.txt', age, now);
      const folder = path.join(dir, '1700000000000_aabbccdd_folder');
      mkdirSync(folder);
      writeFileSync(path.join(folder, 'inside.txt'), 'x');
      const outside = seed(tmp, 'outside.txt', age, now);
      if (process.platform !== 'win32') symlinkSync(outside, path.join(dir, '1700000000000_aabbccdd_link.txt'));
      const res = await upload(7, 'new.txt', Buffer.from('n'));
      expect(res.statusCode).toBe(200);
      expect(existsSync(stranger)).toBe(true);
      expect(existsSync(almost)).toBe(true);
      expect(existsSync(path.join(folder, 'inside.txt'))).toBe(true);
      expect(existsSync(outside)).toBe(true);
      if (process.platform !== 'win32') expect(existsSync(path.join(dir, '1700000000000_aabbccdd_link.txt'))).toBe(true);
    });

    it('judges age by the host\'s own clock: a host whose clock is a month behind keeps its fresh files and the one just written', async () => {
      const dir = attachmentsOf(hubHome, 7);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const now = Date.now();
      const real = ops.local;
      const behind = 30 * DAY;
      const shifted = async <T extends { mtimeMs?: number }>(value: T): Promise<T> => (value.mtimeMs === undefined ? value : { ...value, mtimeMs: value.mtimeMs - behind });
      ops.local = new Proxy(real, {
        get: (target, prop, receiver) => {
          if (prop === 'write') return async (...args: Parameters<IFileOps['write']>) => shifted(await target.write(...args));
          if (prop === 'list') return async (dir: string) => Promise.all((await target.list(dir)).map(shifted));
          return Reflect.get(target, prop, receiver);
        },
      });
      // Every time the host reports is a month behind the hub's clock; ages relative to each other are unchanged.
      const recent = seed(dir, '1700000000000_aabbccdd_recent.txt', 3 * DAY, now);
      const expired = seed(dir, '1700000000001_aabbccee_expired.txt', ATTACHMENT_RETENTION_MS + DAY, now);
      const res = await upload(7, 'new.txt', Buffer.from('n'));
      expect(res.statusCode).toBe(200);
      expect(existsSync(recent)).toBe(true);
      expect(existsSync(expired)).toBe(false);
      expect(existsSync((res.json() as { path: string }).path)).toBe(true);
    });

    it('still succeeds when the cleanup fails', async () => {
      const real = ops.local;
      ops.local = new Proxy(real, { get: (target, prop, receiver) => (prop === 'list' ? () => Promise.reject(new Error('boom')) : Reflect.get(target, prop, receiver)) });
      const res = await upload(7, 'ok.txt', Buffer.from('x'));
      expect(res.statusCode).toBe(200);
    });
  });

  describe('a folder that somebody made first', () => {
    posixOnly('refuses a window folder that is a symbolic link: nothing is written or removed through it', async () => {
      const elsewhere = path.join(tmp, 'elsewhere');
      mkdirSync(elsewhere);
      const victim = path.join(elsewhere, '1700000000000_aabbccdd_victim.txt');
      writeFileSync(victim, 'keep me');
      const old = new Date(Date.now() - ATTACHMENT_RETENTION_MS - DAY);
      utimesSync(victim, old, old);
      mkdirSync(path.join(hubHome, '.azito', 'attachments'), { recursive: true, mode: 0o700 });
      symlinkSync(elsewhere, attachmentsOf(hubHome, 7));

      const res = await upload(7, 'a.txt', Buffer.from('x'));
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'unsafe_folder', problem: 'link' });
      expect(readdirSync(elsewhere)).toEqual(['1700000000000_aabbccdd_victim.txt']);
      expect(readFileSync(victim, 'utf8')).toBe('keep me');
    });

    posixOnly('refuses an attachments folder that is a symbolic link', async () => {
      const elsewhere = path.join(tmp, 'elsewhere');
      mkdirSync(path.join(elsewhere, 'g2-w7'), { recursive: true });
      mkdirSync(path.join(hubHome, '.azito'));
      symlinkSync(elsewhere, path.join(hubHome, '.azito', 'attachments'));

      const res = await upload(7, 'a.txt', Buffer.from('x'));
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'unsafe_folder', problem: 'link' });
      expect(readdirSync(path.join(elsewhere, 'g2-w7'))).toEqual([]);
    });

    posixOnly('refuses a window folder that others can use (mode 0755)', async () => {
      const dir = attachmentsOf(hubHome, 7);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o755);
      const res = await upload(7, 'a.txt', Buffer.from('x'));
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'unsafe_folder', problem: 'open_permissions' });
      expect(JSON.stringify(res.json())).not.toContain(hubHome);
      expect(readdirSync(dir)).toEqual([]);
    });

    it('refuses a window folder that is a file of the same name, as not_directory, without the path in the answer', async () => {
      mkdirSync(path.join(hubHome, '.azito', 'attachments'), { recursive: true, mode: 0o700 });
      writeFileSync(attachmentsOf(hubHome, 7), 'a file');
      const res = await upload(7, 'a.txt', Buffer.from('x'));
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'unsafe_folder', problem: 'not_directory' });
      expect(JSON.stringify(res.json())).not.toContain(hubHome);
      expect(readFileSync(attachmentsOf(hubHome, 7), 'utf8')).toBe('a file');
    });

    it('refuses an attachments folder that is a file of the same name, as not_directory', async () => {
      mkdirSync(path.join(hubHome, '.azito'), { recursive: true });
      writeFileSync(path.join(hubHome, '.azito', 'attachments'), 'a file');
      const res = await upload(7, 'a.txt', Buffer.from('x'));
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'unsafe_folder', problem: 'not_directory' });
    });

    posixOnly('turns a folder the host would not let us make into permission_denied, without the host\'s own words in the answer', async () => {
      mkdirSync(path.join(hubHome, '.azito'), { recursive: true });
      chmodSync(path.join(hubHome, '.azito'), 0o500);
      try {
        const res = await upload(7, 'a.txt', Buffer.from('x'));
        // A superuser can make it anyway; for anyone else it is a refusal with a code, not a 500 with the host's text.
        if (res.statusCode !== 200) {
          expect(res.statusCode).toBe(409);
          expect(res.json()).toEqual({ error: 'unsafe_folder', problem: 'permission_denied' });
          expect(JSON.stringify(res.json())).not.toContain(hubHome);
        }
      } finally {
        chmodSync(path.join(hubHome, '.azito'), 0o700);
      }
    });
  });
});

describe('attachment folders by the host\'s own rules', () => {
  it('is <home>/.azito/attachments/w<id> on a POSIX host', () => {
    expect(attachmentRoot('linux', '/home/me')).toBe('/home/me/.azito/attachments');
    expect(windowAttachmentDir('darwin', attachmentRoot('darwin', '/Users/me'), 12)).toBe('/Users/me/.azito/attachments/g2-w12');
  });

  it('is built with backslashes from a Windows home', () => {
    expect(attachmentRoot('win32', 'C:\\Users\\me')).toBe('C:\\Users\\me\\.azito\\attachments');
    expect(windowAttachmentDir('win32', attachmentRoot('win32', 'C:\\Users\\me'), 12)).toBe('C:\\Users\\me\\.azito\\attachments\\g2-w12');
  });

  it('knows a stored attachment name from any other', () => {
    expect(isStoredAttachmentName('1700000000000_aabbccdd_a.png')).toBe(true);
    for (const other of ['a.png', '1700000000000_aabbcc_a.png', '1700000000000_aabbccdd_', 'x_aabbccdd_a.png']) expect(isStoredAttachmentName(other)).toBe(false);
  });
});

describe('attachment names and paths by the host\'s own rules', () => {
  it('keeps the name of a POSIX host and shortens a long one while keeping the extension', () => {
    expect(attachmentDisplayName('日本語a:b.png', 'linux')).toBe('日本語a:b.png');
    const long = attachmentDisplayName('あ'.repeat(200) + '.png', 'linux');
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(150);
    expect(long.endsWith('.png')).toBe(true);
  });

  it('replaces whitespace, full-width included, so the path is one word', () => {
    expect(attachmentDisplayName('Screen Shot\u3000at 10.png', 'linux')).toBe('Screen_Shot_at_10.png');
    expect(attachmentDisplayName('a b.txt', 'win32')).toBe('a_b.txt');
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
