import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AddressInfo } from 'node:net';
import type { HubApi } from './clientCommand';
import { runPairCommand } from './pairCommand';

describe('azito pair', () => {
  let app: FastifyInstance;
  let hub: HubApi;
  let bodies: unknown[];
  let lines: string[];

  beforeEach(async () => {
    bodies = [];
    lines = [];
    app = Fastify();
    app.get('/api/health', async () => ({ status: 'ok', scopedAuthEnabled: false }));
    app.post('/api/pairing-codes', async (request) => {
      bodies.push(request.body);
      return { id: 1, code: 'ABCD-EFGH', scope: 'operator', ttlSeconds: 300 };
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    hub = { url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, uiToken: 'ui' };
  });

  afterEach(async () => {
    await app.close();
  });

  const run = (args: string[], publicUrl?: string) => runPairCommand(args, () => ({ ...hub, publicUrl }), (line) => lines.push(line));

  it('prints the code and an address that carries it in the fragment', async () => {
    await run([], 'https://hub.example.ts.net/');
    expect(bodies).toEqual([{ scope: 'operator' }]);
    expect(lines).toContain('ABCD-EFGH');
    expect(lines).toContain('https://hub.example.ts.net/#pair=ABCD-EFGH');
  });

  it('issues a read code and says when the address only opens here', async () => {
    await run(['--scope', 'read']);
    expect(bodies).toEqual([{ scope: 'read' }]);
    expect(lines.at(-1)).toContain('only opens on this machine');
  });

  it('refuses unknown arguments without calling the hub', async () => {
    for (const args of [['--scope'], ['--scope', 'admin'], ['phone']]) await expect(run(args)).rejects.toThrow('Usage');
    expect(bodies).toEqual([]);
  });
});
