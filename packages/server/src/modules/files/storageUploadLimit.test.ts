import { createHash, randomBytes } from 'crypto';
import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import path from 'path';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MinioStorageClient, type StorageSettings } from './storage/MinioStorageClient';
import storageRoutes from './routes';
import { removeAbandonedStorageUploads } from './storage/receiveStorageUpload';

const MB = 1024 * 1024;
const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

/** An S3 store that records what a PUT brought. */
const puts: Array<{ length: string | undefined; encoding: string | undefined; hash: string; size: number }> = [];
const s3 = createServer((request, response) => {
  const parts: Buffer[] = [];
  request.on('data', (part: Buffer) => parts.push(part));
  request.on('end', () => {
    if (request.method === 'PUT') {
      const body = Buffer.concat(parts);
      puts.push({ length: request.headers['content-length'], encoding: request.headers['content-encoding'], hash: sha(body), size: body.length });
    }
    response.writeHead(200).end();
  });
});

let settings: StorageSettings;
const temporaries: string[] = [];
const saved: Array<Partial<StorageSettings>> = [];
const app = Fastify();

beforeAll(async () => {
  await new Promise<void>((resolve) => s3.listen(0, '127.0.0.1', resolve));
  settings = { endpoint: `http://127.0.0.1:${(s3.address() as AddressInfo).port}`, accessKey: 'k', secretKey: 's', bucket: 'b', region: 'us-east-1', maxFileSize: 60 * MB, useSsl: false };
  const client = new MinioStorageClient();
  const upload = client.upload.bind(client);
  client.upload = async (...args) => {
    const file = args[3];
    temporaries.push(file.path);
    expect(readFileSync(file.path).length).toBe(file.size);
    return upload(...args);
  };
  // The same default limit as the hub's: the configured storage limit has to work beyond it.
  await app.register(multipart, { limits: { fileSize: 52_428_800 } });
  await app.register(storageRoutes, {
    projectRepo: { findById: () => ({ id: 1 }) } as never,
    storageSettingsRepo: { get: () => settings, update: (next: Partial<StorageSettings>) => saved.push(next) } as never,
    storageClient: client,
    storageStatusService: {} as never,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
});
afterAll(async () => { await app.close(); s3.close(); });

async function send(data: Buffer): Promise<number> {
  const body = new FormData();
  body.append('file', new Blob([new Uint8Array(data)]), 'a.bin');
  const { port } = app.server.address() as AddressInfo;
  return (await fetch(`http://127.0.0.1:${port}/api/projects/1/storage/upload`, { method: 'POST', body })).status;
}

describe('storage upload', () => {
  it('streams a file of the configured limit from a temporary file, and removes the file', async () => {
    const data = randomBytes(60 * MB);
    expect(await send(data)).toBe(200);
    expect(puts.at(-1)).toEqual({ length: String(data.length), encoding: undefined, size: data.length, hash: sha(data) });
    expect(temporaries).toHaveLength(1);
    expect(temporaries[0].startsWith(path.join(tmpdir(), 'azito-storage-upload-'))).toBe(true);
    expect(existsSync(path.dirname(temporaries[0]))).toBe(false);
  }, 60_000);

  it('refuses one byte over the limit without sending it on', async () => {
    const before = puts.length;
    expect(await send(Buffer.alloc(60 * MB + 1))).toBe(413);
    expect(puts).toHaveLength(before);
  }, 60_000);

  it('lets a saved limit over the range stay when something else is changed', async () => {
    const before = settings;
    settings = { ...settings, maxFileSize: 1024 * MB };
    const put = (max_file_size: number) => app.inject({ method: 'PUT', url: '/api/storage/settings', payload: { max_file_size, bucket: 'other' } });
    expect((await put(1024 * MB)).statusCode).toBe(200);
    expect((await put(1025 * MB)).statusCode).toBe(400);
    settings = before;
    saved.length = 0;
  });

  it('removes what a hub that ended in the middle left, and nothing of a running one', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'azito-abandoned-'));
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    for (const name of [`azito-storage-upload-${gone}-a`, `azito-storage-upload-${process.pid}-b`, 'azito-storage-upload-c']) mkdirSync(path.join(root, name));
    await removeAbandonedStorageUploads(root);
    expect(readdirSync(root).sort()).toEqual([`azito-storage-upload-${process.pid}-b`, 'azito-storage-upload-c'].sort());
    rmSync(root, { recursive: true });
  });

  it('saves only a limit from 1 to 500 MB', async () => {
    const put = async (max_file_size: unknown) => (await app.inject({ method: 'PUT', url: '/api/storage/settings', payload: { max_file_size } })).statusCode;
    for (const refused of [501 * MB, MB - 1, 1.5 * MB + 0.5, '100', null]) expect(await put(refused)).toBe(400);
    expect(saved).toEqual([]);
    expect(await put(500 * MB)).toBe(200);
    expect(await put(MB)).toBe(200);
  });
});
