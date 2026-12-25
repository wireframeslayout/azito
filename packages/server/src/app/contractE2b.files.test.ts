// What the file and storage routes answered before they moved onto the contract (#774). The snapshot is from that code.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import storageRoutes, { fileBrowseRoutes, type FileBrowseRouteOptions, type StorageRouteOptions } from '../modules/files/routes';
import { fileUploadRoutes, type FileUploadRouteOptions } from '../modules/files/upload/fileUploadRoutes';
import { SqliteFileUploadSettingsRepository } from '../modules/files/upload/SqliteFileUploadSettingsRepository';
import { SqliteUploadStagingRepository } from '../modules/files/upload/SqliteUploadStagingRepository';
import { registerMediaRoutes } from '../modules/files/mediaRoutes';
import { StorageOperationError } from '../modules/files/storage/storageOperations';
import { LocalFileOps, localFileOpsHost } from '../shared/fs/LocalFileOps';
import { openDatabase, type SqliteDatabase } from '../shared/db/Database';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import { bodyVariants, recordResponses, type Call } from '../test/recordResponses';

let app: FastifyInstance;
let db: SqliteDatabase;
let root: string;
let work: string;

const server = { name: 'local', type: 'local' };
const settings = { endpoint: 'e', accessKey: 'a', secretKey: 's', bucket: 'b', region: 'r', maxFileSize: 10 * 1024 * 1024, useSsl: false };
const stored = { key: 'projects/1/a.txt', originalName: 'a.txt', size: 1, lastModified: 't' };
const operations = {
  listPage: async (prefix: string) => ({ prefix, folders: [{ name: 'f', prefix: 'f/' }], files: [{ key: 'projects/1/a.txt', displayName: 'a.txt', size: 1, lastModified: 't', etag: null }], nextCursor: 'n' }),
  createFolder: async (prefix: string) => { if (prefix === 'dup') throw new StorageOperationError(409, 'exists', 'Folder already exists'); },
  renameFolder: async () => {}, renameFile: async () => {}, moveObjects: async () => {}, deletePaths: async () => {},
  statPrefix: async () => ({ count: 1, totalSize: 2, truncated: false }),
};
const content = { read: async () => ({ content: 'c', etag: 'v', language: 'text', size: 1 }), write: async () => ({ etag: 'v2' }) };
const storageClient = {
  operations: () => operations, textContent: () => content,
  binaryContent: () => ({ read: async () => ({ data: Buffer.from('bytes'), etag: 'v' }), write: async () => ({ etag: 'v2' }) }),
  list: async () => [stored], ensureBucket: async () => {}, upload: async () => stored, delete: async () => {},
  getPresignedUrl: async () => 'http://127.0.0.1:1/x',
};

beforeAll(async () => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'contract-files-')));
  work = path.join(root, 'work');
  fs.mkdirSync(path.join(work, 'dir'), { recursive: true });
  fs.writeFileSync(path.join(work, 'a.txt'), 'hello needle\n');
  fs.writeFileSync(path.join(work, 'p.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  db = openDatabase(path.join(root, 'data.db'), { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
  const ops = new LocalFileOps(localFileOpsHost({ platform: process.platform, homeDir: root }));
  const serverRepo = { findByName: (name: string) => (name === 'local' ? server : null), findAll: () => [server] };
  const projectServerRepo = { find: (id: number) => (id === 1 ? { workingDirectory: work } : null) };
  const projectRepo = { findById: (id: number) => (id === 1 ? { id } : null) };
  const transportFactory = { getFileOps: () => ops };
  app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = { class: request.headers['x-who'] === 'task' ? 'task' : 'operator' }; });
  await app.register(multipart);
  await app.register(storageRoutes, {
    projectRepo, storageClient,
    storageSettingsRepo: { get: () => settings, update: () => {} },
    storageStatusService: { getStatus: async () => ({ state: 'ready' }), createBucket: async () => {} },
    uploadCondition: () => false,
  } as unknown as StorageRouteOptions);
  await app.register(fileBrowseRoutes, {
    serverRepo, projectServerRepo, transportFactory,
    searchService: { search: async () => ({ nameMatches: ['a.txt'], contentHits: [{ path: 'a.txt', line: 1, column: 7, text: 'hello needle', matchStart: 6, matchEnd: 12 }], engine: 'rg', truncated: false, elapsedMs: 3 }) },
  } as unknown as FileBrowseRouteOptions);
  await app.register(fileUploadRoutes, {
    serverRepo, projectServerRepo, transportFactory,
    uploadSettingsRepo: new SqliteFileUploadSettingsRepository(db), stagingRepo: new SqliteUploadStagingRepository(db),
  } as unknown as FileUploadRouteOptions);
  registerMediaRoutes(app, { issue: async () => '/api/media/tok', parse: () => null } as never);
});
afterAll(async () => {
  await app.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const form = (fields: Record<string, string>, file?: string) => {
  const parts = Object.entries(fields).map(([k, v]) => `--b\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`);
  const part = file === undefined ? '' : `--b\r\nContent-Disposition: form-data; name="file"; filename="u.txt"\r\nContent-Type: text/plain\r\n\r\n${file}\r\n`;
  return `${parts.join('')}${part}--b--\r\n`;
};
const MULTIPART = { 'content-type': 'multipart/form-data; boundary=b' };

function calls(): Call[] {
  const at = (name: string) => encodeURIComponent(path.join(work, name));
  const files = '/api/servers/local/files';
  const storage = '/api/projects/1/storage';
  return [
    ['GET', `/api/servers/local/directories?path=${encodeURIComponent(work)}`],
    ['GET', '/api/servers/none/directories'],
    ['POST', '/api/servers/local/directories', { path: path.join(work, 'made') }],
    ['POST', '/api/servers/local/directories', { path: 'rel' }],
    ['POST', '/api/servers/local/directories'],
    ['GET', `${files}?path=${encodeURIComponent(work)}&showHidden=true`],
    ['GET', `${files}`],
    ['GET', `${files}?path=${at('a.txt')}`],
    ['GET', `${files}/content?path=${at('a.txt')}`],
    ['GET', `${files}/content?path=${at('p.png')}`],
    ['GET', `${files}/content?path=${at('none')}`],
    ['GET', `${files}/binary?path=${at('p.png')}&projectId=1`],
    ['GET', `${files}/binary?path=${at('p.png')}`],
    ['GET', `${files}/binary?path=${encodeURIComponent(root)}&projectId=1`],
    ['GET', `${files}/download?path=${at('a.txt')}`],
    ['GET', `${files}/download`],
    ['PUT', `${files}/content`, { projectId: 1, path: path.join(work, 'a.txt'), content: 'needle', force: true }],
    ['PUT', `${files}/content`, { projectId: 1, path: path.join(work, 'a.txt'), content: 'x', baseMtime: 1, baseHash: '0'.repeat(64) }],
    ['PUT', `${files}/content`, { projectId: 1, path: path.join(work, 'a.txt'), content: 'x' }],
    ['PUT', `${files}/content`, { projectId: 1, path: path.join(root, 'out'), content: 'x', force: true }],
    ['PUT', `${files}/content`, {}],
    ['PUT', `${files}/content`],
    ['PUT', `${files}/binary`, { projectId: 1, path: path.join(work, 'b.bin'), content: 'aGk=', force: true }],
    ['PUT', `${files}/binary`, { projectId: 1, path: path.join(work, 'b.bin'), content: '***', force: true }],
    ['POST', files, { projectId: 1, path: path.join(work, 'n.txt'), type: 'file' }],
    ['POST', files, { projectId: 1, path: path.join(work, 'n.txt'), type: 'file' }],
    ['POST', files, { projectId: 1, path: path.join(work, 'n'), type: 'link' }],
    ['PATCH', files, { projectId: 1, path: path.join(work, 'n.txt'), newName: 'm.txt' }],
    ['PATCH', files, { projectId: 1, path: path.join(work, 'm.txt'), newName: '../x' }],
    ['DELETE', files, { projectId: 1, path: path.join(work, 'm.txt') }],
    ['DELETE', files, { projectId: 1, path: work }],
    ['DELETE', files, {}],
    ['GET', `${files}/search?q=needle&project_id=1&case=true`],
    ['GET', `${files}/search?q=needle`],
    ['POST', `${files}/upload/check`, { projectId: '1', destination: work, paths: ['a.txt', 'z', '../x'] }],
    ['POST', `${files}/upload/check`, {}],
    ['POST', `${files}/upload/directory`, { projectId: 1, destination: work, path: 'up' }],
    ['POST', `${files}/upload`, form({ projectId: '1', destination: work, path: 'u.txt', size: '2', conflict: 'fail' }, 'hi'), MULTIPART],
    ['POST', `${files}/upload`, form({ projectId: '1', destination: work, path: 'u.txt', size: '2', conflict: 'fail' }, 'hi'), MULTIPART],
    ['POST', `${files}/upload`, form({ path: 'u.txt' }, 'hi'), MULTIPART],
    ['POST', `${files}/upload`, form({ path: 'u.txt' }), MULTIPART],
    ['GET', '/api/files/upload-settings'],
    ['PUT', '/api/files/upload-settings', { maxFileSize: 2 * 1024 * 1024 }],
    ['PUT', '/api/files/upload-settings', { maxFileSize: 1 }],
    ['GET', `${storage}/status`],
    ['GET', '/api/projects/9/storage/status'],
    ['POST', `${storage}/bucket`],
    ['GET', storage],
    ['POST', `${storage}/upload`, form({ prefix: 'f' }, 'hi'), MULTIPART],
    ['POST', `${storage}/upload`, form({ prefix: 'f' }), MULTIPART],
    ['DELETE', `${storage}/1_a.txt`],
    ['GET', `${storage}/1_a.txt/url`],
    ['GET', `${storage}/1_a.txt/raw?download=true`],
    ['GET', '/api/storage/settings'],
    ['PUT', '/api/storage/settings', { endpoint: 'e2', max_file_size: 20 * 1024 * 1024, use_ssl: true }],
    ['PUT', '/api/storage/settings', { max_file_size: 1 }],
    ['GET', `${storage}/object?key=projects/1/a`],
    ['PUT', `${storage}/object`, { key: 'projects/1/a', content: 'aGk=', force: true }],
    ['PUT', `${storage}/object`, { key: 'projects/1/a', content: 'aGk=' }],
    ['GET', `${storage}/content?key=projects/1/a`],
    ['GET', `${storage}/content?key=projects/2/a`],
    ['PUT', `${storage}/content`, { key: 'projects/1/a', content: 'x', baseEtag: 'v' }],
    ['GET', `${storage}/entries?prefix=&limit=5`],
    ['GET', `${storage}/entries?limit=0`],
    ['POST', `${storage}/folders`, { prefix: 'new' }],
    ['POST', `${storage}/folders`, { prefix: 'dup' }],
    ['PATCH', `${storage}/entries`, { prefix: 'new', newName: 'n2' }],
    ['PATCH', `${storage}/entries`, { key: 'projects/1/a', displayName: 'b', extra: 1 }],
    ['POST', `${storage}/move`, { keys: ['projects/1/a'], prefixes: [], destPrefix: 'd' }],
    ['POST', `${storage}/delete`, { keys: [], prefixes: [] }],
    ['POST', `${storage}/delete`, { keys: ['projects/1/a'], prefixes: [] }],
    ['GET', `${storage}/stat?prefix=f`],
    ['GET', `${storage}/stat`],
    ['GET', `${storage}/media-url?key=projects/1/a`],
    ['GET', `${storage}/media-url`],
    ['GET', `${files}/media-url?path=x&projectId=1`],
  ];
}

describe('file and storage routes', () => {
  it('answer as recorded', async () => {
    expect(await recordResponses(app, calls(), { [root]: '<root>' })).toMatchSnapshot();
  });

  // `upload-settings` guards with a preHandler: a refused caller with a broken body hears about the body first.
  it('treats unusual bodies the same, for the operator and for a refused caller', async () => {
    const calls = [
      ...bodyVariants('PUT', '/api/servers/local/files/content'),
      ...bodyVariants('DELETE', '/api/servers/local/files'),
      ...bodyVariants('POST', '/api/servers/local/files/upload'),
      ...bodyVariants('PUT', '/api/storage/settings'),
      ...bodyVariants('POST', '/api/projects/1/storage/move'),
      ...bodyVariants('PUT', '/api/files/upload-settings'),
      ...bodyVariants('PUT', '/api/files/upload-settings', { 'x-who': 'task' }),
    ];
    expect(await recordResponses(app, calls, { [root]: '<root>' })).toMatchSnapshot();
  });

  // The file is gone: the conflict carries `currentMtime: null`, for a text and a binary save alike.
  it.each(['content', 'binary'])('answers a conflict with a null time when the file to save is gone (%s)', async (kind) => {
    const body = { projectId: 1, path: path.join(work, 'gone.txt'), content: 'aGk=', baseMtime: 1, baseHash: '0'.repeat(64) };
    const res = await app.inject({ method: 'PUT', url: `/api/servers/local/files/${kind}`, payload: body });
    expect([res.statusCode, res.json()]).toEqual([409, { error: 'conflict', currentMtime: null }]);
  });

  it('downloads with the name and the length in the headers', async () => {
    fs.writeFileSync(path.join(work, 'a b.txt'), 'hi');
    const res = await app.inject({ method: 'GET', url: `/api/servers/local/files/download?path=${encodeURIComponent(path.join(work, 'a b.txt'))}` });
    expect([res.statusCode, res.headers['content-disposition'], res.headers['content-length'], res.body])
      .toEqual([200, `attachment; filename="a b.txt"; filename*=UTF-8''a%20b.txt`, '2', 'hi']);
  });

  it('downloads a file with a Japanese name', async () => {
    fs.writeFileSync(path.join(work, '日本 語.txt'), 'hi');
    const res = await app.inject({ method: 'GET', url: `/api/servers/local/files/download?path=${encodeURIComponent(path.join(work, '日本 語.txt'))}` });
    expect([res.statusCode, res.headers['content-disposition'], res.body])
      .toEqual([200, `attachment; filename="__ _.txt"; filename*=UTF-8''${encodeURIComponent('日本 語.txt')}`, 'hi']);
  });

  it.each([
    ['', undefined],
    ['?download=true', `attachment; filename="${encodeURIComponent('日本 語.txt')}"; filename*=UTF-8''${encodeURIComponent('日本 語.txt')}`],
  ])('sends the bytes of a stored file%s', async (query, disposition) => {
    vi.stubGlobal('fetch', async () => new Response('stored bytes', { headers: { 'content-type': 'image/png' } }));
    const res = await app.inject({ method: 'GET', url: `/api/projects/1/storage/${encodeURIComponent('1700000000000_日本 語.txt')}/raw${query}` });
    vi.unstubAllGlobals();
    expect([res.statusCode, res.headers['content-type'], res.headers['cache-control'], res.headers['content-disposition'], res.body])
      .toEqual([200, 'image/png', 'public, max-age=3600', disposition, 'stored bytes']);
  });
});
