// A hub started as it is, with folders of its own: which of the browser's paths answer.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const TOKEN = 'c'.repeat(64);
const SERVER_ROOT = path.resolve(__dirname, '../..');

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

// The hub's start on Windows runs PowerShell for its folders: what is served is the same code on every OS.
describe.skipIf(process.platform === 'win32')('the paths of the hub', () => {
  let dir: string;
  let hub: ChildProcess;
  let base: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azhub-'));
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    // Nothing of this machine's own: no settings, no tmux server, no misao daemon.
    hub = spawn(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, path.join(SERVER_ROOT, 'src/main.ts')], {
      cwd: SERVER_ROOT,
      stdio: 'ignore',
      env: { PATH: process.env.PATH, HOME: dir, LANG: 'C.UTF-8', PORT: String(port), AZITO_UI_TOKEN: TOKEN, AZITO_DATA_DIR: path.join(dir, 'data'), TMUX_TMPDIR: dir, MISAO_SOCKET: path.join(dir, 'no.sock') },
    });
    await vi.waitFor(async () => expect((await fetch(`${base}/api/health`)).ok).toBe(true), { timeout: 60_000, interval: 300 });
  }, 90_000);

  afterAll(async () => {
    if (hub && hub.exitCode === null) {
      const exited = new Promise<void>((resolve) => hub.once('exit', () => resolve()));
      hub.kill('SIGKILL');
      await exited;
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('has no DevTools files and no DevTools URL to give', async () => {
    const operator = { headers: { authorization: `Bearer ${TOKEN}` } };
    expect((await fetch(`${base}/devtools-fe/@0123abc/devtools_app.html`)).status).toBe(404);
    expect((await fetch(`${base}/devtools-fe/@0123abc/devtools_app.html`, { headers: { accept: 'text/html' } })).status).toBe(404);
    expect((await fetch(`${base}/api/browser/devtools?server=local`, operator)).status).toBe(404);
  });
});
