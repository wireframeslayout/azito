import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import storageRoutes from './routes';

const MB = 1024 * 1024;
const upload = vi.fn(async () => ({ key: 'k' }));
const app = Fastify();

beforeAll(async () => {
  // The same default limit as the hub's: the configured storage limit has to work beyond it.
  await app.register(multipart, { limits: { fileSize: 52_428_800 } });
  await app.register(storageRoutes, {
    projectRepo: { findById: () => ({ id: 1 }) } as never,
    storageSettingsRepo: { get: () => ({ maxFileSize: 60 * MB }) } as never,
    storageClient: { ensureBucket: async () => {}, upload } as never,
    storageStatusService: {} as never,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
});
afterAll(() => app.close());

async function send(size: number): Promise<number> {
  const body = new FormData();
  body.append('file', new Blob([new Uint8Array(size)]), 'a.bin');
  const { port } = app.server.address() as { port: number };
  return (await fetch(`http://127.0.0.1:${port}/api/projects/1/storage/upload`, { method: 'POST', body })).status;
}

describe('storage upload size limit', () => {
  it('takes a file of the configured limit although it is over the plugin default, and refuses one byte more', async () => {
    expect(await send(60 * MB)).toBe(200);
    expect(await send(60 * MB + 1)).toBe(413);
    expect(upload).toHaveBeenCalledTimes(1);
  }, 60_000);
});
