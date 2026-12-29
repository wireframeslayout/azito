import { afterEach, describe, expect, it } from 'vitest';
import net from 'net';
import { serveGenerationChoice } from './choiceServer';

const summary = { counts: { tasks: 1 }, lastWrittenAt: null };

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

describe('the hub while it waits for a choice', () => {
  let pending: Promise<number> | undefined;
  afterEach(async () => { await pending; });

  it('answers health, tells only the token holder, refuses the rest and ends with the choice', async () => {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    pending = serveGenerationChoice({
      sides: [{ generation: 2, file: '/x/data.g2.db', summary }, { generation: 1, file: '/x/data.db', summary }],
      host: '127.0.0.1', port, uiToken: 'ui', version: 'v0.14.0', publicDir: '/nonexistent',
    });
    const auth = { Authorization: 'Bearer ui', 'Content-Type': 'application/json' };
    await expect.poll(async () => (await fetch(`${url}/api/health`).catch(() => null))?.status).toBe(200);
    expect((await (await fetch(`${url}/api/health`)).json() as { version: string }).version).toBe('v0.14.0');
    expect((await fetch(`${url}/api/health`)).headers.get('x-azito-version')).toBe('v0.14.0');
    expect((await fetch(`${url}/api/system/db`)).status).toBe(401);
    expect((await fetch(`${url}/api/system/db`, { headers: { Authorization: 'Bearer task-token' } })).status).toBe(401);
    const seen = await (await fetch(`${url}/api/system/db`, { headers: auth })).text();
    expect(seen).toContain('"sides"');
    expect(seen).not.toContain('/x/data');
    for (const path of ['/api/tasks', '/api/webhooks/agent-done', '/api/hooks/tmux', '/api/system/update']) {
      expect((await fetch(`${url}${path}`, { method: 'POST', headers: auth, body: '{}' })).status).toBe(503);
    }
    expect((await fetch(`${url}/api/system/db/choice`, { method: 'POST', headers: auth, body: '{"generation":3}' })).status).toBe(400);
    expect((await fetch(`${url}/api/system/db/choice`, { method: 'POST', headers: auth, body: '{"generation":1}' })).status).toBe(202);
    await expect(pending).resolves.toBe(1);
  });
});
