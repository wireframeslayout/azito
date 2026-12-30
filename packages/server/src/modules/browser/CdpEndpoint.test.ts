import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CdpEndpoint, removeDevToolsPortFile } from './CdpEndpoint';

let dir: string;
const servers: http.Server[] = [];
const endpoints: CdpEndpoint[] = [];

async function occupy(): Promise<number> {
  const server = http.createServer();
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as { port: number }).port;
}

async function release(): Promise<void> {
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
}

function endpoint(listenPort: number): CdpEndpoint {
  const created = new CdpEndpoint(dir, listenPort, () => {});
  endpoints.push(created);
  return created;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'azito-cdp-'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  for (const created of endpoints.splice(0)) await created.close();
  await release();
  await rm(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('CdpEndpoint', () => {
  it('reads a port written after a moment, with either line ending', async () => {
    const cdp = endpoint(0);
    const started = cdp.ensure();
    setTimeout(() => void writeFile(path.join(dir, 'DevToolsActivePort'), '45678\r\n/devtools/browser/abc'), 100);
    await started;
    expect(cdp.problem).toBeNull();
  });

  it('says why when Chromium wrote no port, and tries again at the next ensure', async () => {
    const cdp = endpoint(0);
    await cdp.ensure();
    expect(cdp.problem).toContain('did not write its port');

    await writeFile(path.join(dir, 'DevToolsActivePort'), '45678\n/devtools/browser/abc');
    await cdp.ensure();
    expect(cdp.problem).toBeNull();
  });

  it('says why when the port is taken, and takes it once it is free', async () => {
    await writeFile(path.join(dir, 'DevToolsActivePort'), '45678\n/devtools/browser/abc');
    const port = await occupy();
    const cdp = endpoint(port);
    await cdp.ensure();
    expect(cdp.problem).toContain(`Port ${port} is in use`);

    await release();
    await cdp.ensure();
    expect(cdp.problem).toBeNull();
  });

  it('removes the port file an earlier Chromium left', async () => {
    await writeFile(path.join(dir, 'DevToolsActivePort'), '1\n');
    await removeDevToolsPortFile(dir);
    await removeDevToolsPortFile(dir);
    const cdp = endpoint(0);
    await cdp.ensure();
    expect(cdp.problem).toContain('did not write its port');
  });
});
