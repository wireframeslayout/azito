import * as net from 'net';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRunnerRelay } from './runnerRelay';
import type { AgentRunners } from './agentRunners';

let app: FastifyInstance;
let runner: net.Server;
let dir: string;
afterEach(async () => {
  await app.close();
  runner.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the runner relay', () => {
  it('lets a hub that stopped answering go: the runner sees it leave and the place is free again', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-'));
    const endpoint = path.join(dir, 'r.sock');
    let left = 0;
    runner = net.createServer((socket) => { socket.on('close', () => { left += 1; }); socket.on('error', () => undefined); });
    await new Promise<void>((resolve) => runner.listen(endpoint, resolve));
    const relay = createRunnerRelay({ endpointOf: () => endpoint } as unknown as AgentRunners, { heartbeatMs: 50, maxRelays: 1 });
    app = Fastify({ forceCloseConnections: true });
    await app.register(websocket);
    await app.register(async (scope) => {
      scope.get('/ws', { websocket: true }, (socket, request) => relay(socket, new URL(request.url, 'http://x').searchParams));
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const url = `ws://127.0.0.1:${(app.server.address() as net.AddressInfo).port}/ws?hubId=00000000-0000-4000-8000-000000000000&dbGeneration=2&sessionId=1&sessionGeneration=1&instance=1`;
    // Never answers a ping, as a hub behind a network that went away.
    const silent = new WebSocket(url, { autoPong: false });
    await new Promise((resolve) => silent.once('open', resolve));
    await vi.waitFor(() => expect(left).toBe(1), { timeout: 5000 });
    const next = new WebSocket(url);
    await new Promise((resolve) => next.once('open', resolve));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(next.readyState).toBe(WebSocket.OPEN);
    next.terminate();
    silent.terminate();
  });
});
