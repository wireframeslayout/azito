import http from 'node:http';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { startCdpRelay, type CdpRelay } from './cdpRelay';

const ALLOWED_ORIGIN = 'http://hub.example';

let upstreamHttp: http.Server;
let upstream: WebSocketServer;
let relay: CdpRelay;
let activity: Array<string | null>;
let upgrades: http.IncomingHttpHeaders[];
let clients: WebSocket[];
let upstreamPort: number;

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
}

beforeEach(async () => {
  activity = [];
  upgrades = [];
  clients = [];
  upstreamHttp = http.createServer((req, res) => res.end(JSON.stringify({ host: req.headers.host, url: req.url })));
  upstream = new WebSocketServer({
    server: upstreamHttp,
    perMessageDeflate: false,
    // Chromium refuses a page's socket unless its origin was allowed.
    verifyClient: (info: { req: http.IncomingMessage }) => {
      upgrades.push(info.req.headers);
      const { origin } = info.req.headers;
      return origin === undefined || origin === ALLOWED_ORIGIN;
    },
  });
  relay = await startCdpRelay({
    listenPort: 0,
    upstreamPort: (upstreamPort = await listen(upstreamHttp)),
    onActivity: (targetId) => activity.push(targetId),
    onFailure: () => {},
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const client of clients) client.terminate();
  await relay.close();
  for (const socket of upstream.clients) socket.terminate();
  upstreamHttp.closeAllConnections();
  await new Promise<void>((resolve) => upstreamHttp.close(() => resolve()));
});

async function connect(path = '/devtools/browser/abc', options: WebSocket.ClientOptions = {}) {
  // By path: a connection cut a moment ago may still be arriving at the upstream.
  const accepted = new Promise<WebSocket>((resolve) => upstream.on('connection', (socket, req) => {
    if (req.url === path) resolve(socket);
  }));
  const client = new WebSocket(`ws://127.0.0.1:${relay.port}${path}`, options);
  clients.push(client);
  await new Promise<void>((resolve, reject) => { client.once('open', () => resolve()); client.once('error', reject); });
  return { client, browser: await accepted };
}

/** Sends through the relay and waits for the other side to have it. */
async function pass(from: WebSocket, to: WebSocket, message: string): Promise<string> {
  const received = new Promise<string>((resolve) => to.once('message', (data) => resolve(data.toString())));
  from.send(message);
  return received;
}

const attached = (sessionId: string, targetId: string, extra: object = {}, parent?: string) => JSON.stringify({
  method: 'Target.attachedToTarget',
  params: { sessionId, targetInfo: { targetId, type: 'page', ...extra } },
  ...(parent ? { sessionId: parent } : {}),
});

describe('CDP relay', () => {
  it('counts a command and its answer for the page of its session', async () => {
    const { client, browser } = await connect();
    await pass(browser, client, attached('S1', 'page-1'));
    expect(activity).toEqual([]);

    const command = '{"id":1,"method":"Runtime.evaluate","sessionId":"S1"}';
    expect(await pass(client, browser, command)).toBe(command);
    const answer = '{"id":1,"result":{},"sessionId":"S1"}';
    expect(await pass(browser, client, answer)).toBe(answer);

    expect(activity).toEqual(['page-1', 'page-1']);
  });

  it('counts neither events, pings, nor a connection that only stays open', async () => {
    const { client, browser } = await connect();
    await pass(browser, client, attached('S1', 'page-1'));
    await pass(browser, client, '{"method":"Page.frameNavigated","params":{},"sessionId":"S1"}');
    const pong = new Promise((resolve) => client.once('pong', resolve));
    client.ping();
    await pong;
    await pass(browser, client, '{"id":9,"result":{},"sessionId":"S1"}');

    expect(activity).toEqual([]);
  });

  it('counts a frame for its page, a popup for its opener, and a browser command for no page', async () => {
    const { client, browser } = await connect();
    await pass(browser, client, attached('S1', 'page-1'));
    await pass(browser, client, attached('S2', 'frame-1', { type: 'iframe' }, 'S1'));
    await pass(browser, client, attached('S3', 'popup-1', { openerId: 'page-1' }));
    await pass(browser, client, attached('S4', 'popup-2', { openerId: 'popup-1' }));

    for (const sessionId of ['S2', 'S3', 'S4']) await pass(client, browser, `{"id":1,"method":"Page.enable","sessionId":"${sessionId}"}`);
    await pass(client, browser, '{"id":2,"method":"Browser.getVersion"}');

    expect(activity).toEqual(['page-1', 'page-1', 'page-1', null]);
  });

  it('counts a socket opened on one page for that page', async () => {
    const { client, browser } = await connect('/devtools/page/page-7');
    await pass(client, browser, '{"id":1,"method":"Page.enable"}');
    expect(activity).toEqual(['page-7']);
  });

  it('passes on what it cannot read, and counts nothing for it', async () => {
    const { client, browser } = await connect();
    expect(await pass(client, browser, 'not json')).toBe('not json');
    expect(activity).toEqual([]);
  });

  it('hands Host and Origin to the browser unchanged', async () => {
    await connect('/devtools/browser/abc', { origin: ALLOWED_ORIGIN });
    expect(upgrades[0]).toMatchObject({ host: `127.0.0.1:${relay.port}`, origin: ALLOWED_ORIGIN });
  });

  it('refuses what the browser refuses', async () => {
    await expect(connect('/devtools/browser/abc', { origin: 'http://evil.example' })).rejects.toThrow('401');
  });

  it('passes HTTP requests on with their Host', async () => {
    const res = await fetch(`http://127.0.0.1:${relay.port}/json/version`);
    expect(await res.json()).toEqual({ host: `127.0.0.1:${relay.port}`, url: '/json/version' });
  });

  it('listens on loopback only, and frees its port when closed', async () => {
    const { client } = await connect();
    const closed = new Promise((resolve) => client.once('close', resolve));
    await relay.close();
    await closed;

    const next = http.createServer();
    await new Promise<void>((resolve, reject) => { next.once('error', reject); next.listen(relay.port, '127.0.0.1', resolve); });
    await new Promise<void>((resolve) => next.close(() => resolve()));
  });

  it('delivers large messages in order to a reader that is slow', async () => {
    const { client, browser } = await connect();
    const sizes: number[] = [];
    client.pause();
    const done = new Promise<void>((resolve) => client.on('message', (data: Buffer) => { sizes.push(data.length); if (sizes.length === 6) resolve(); }));
    for (let i = 0; i < 6; i++) browser.send('x'.repeat(10 * 1024 * 1024 + i));
    setTimeout(() => client.resume(), 200);
    await done;

    expect(sizes).toEqual([0, 1, 2, 3, 4, 5].map((i) => 10 * 1024 * 1024 + i));
  });

  it('counts a page under a tab for the page', async () => {
    const { client, browser } = await connect();
    await pass(browser, client, attached('T', 'tab-1', { type: 'tab' }));
    await pass(browser, client, attached('S', 'page-1', {}, 'T'));
    await pass(browser, client, attached('F', 'frame-1', { type: 'iframe' }, 'S'));

    await pass(client, browser, '{"id":1,"method":"Page.enable","sessionId":"S"}');
    await pass(client, browser, '{"id":2,"method":"Page.enable","sessionId":"F"}');

    expect(activity).toEqual(['page-1', 'page-1']);
  });

  it('forgets the oldest commands left without an answer', async () => {
    const { client, browser } = await connect();
    let received = 0;
    const all = new Promise<void>((resolve) => browser.on('message', () => { if (++received === 1001) resolve(); }));
    for (let id = 1; id <= 1001; id++) client.send(`{"id":${id},"method":"Runtime.evaluate"}`);
    await all;
    activity.length = 0;

    await pass(browser, client, '{"id":1,"result":{}}');
    expect(activity).toEqual([]);
    await pass(browser, client, '{"id":2,"result":{}}');
    expect(activity).toEqual([null]);
  });
});

/** Sends bytes as they are and resolves with what came back once the relay has ended the connection. */
function raw(port: number, head: string): Promise<string> {
  return new Promise((resolve) => {
    let answer = '';
    const socket = net.connect(port, '127.0.0.1', () => socket.write(head));
    const done = () => { clearTimeout(timer); socket.destroy(); resolve(answer); };
    const timer = setTimeout(done, 1000);
    socket.on('data', (data) => { answer += data.toString(); if (answer.includes('\r\n\r\n')) done(); });
    socket.on('error', done);
    socket.on('close', done);
  });
}

const UPGRADE = 'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n';

async function stillServes(): Promise<void> {
  const { client, browser } = await connect();
  expect(await pass(client, browser, '{"id":1,"method":"Page.enable"}')).toContain('Page.enable');
}

describe('CDP relay, when something goes wrong', () => {
  it.each([
    ['target 1', 'GET /json/version#x'],
    ['target 2', 'GET *'],
    ['target 3', 'GET http://127.0.0.1/json/version'],
    ['target 4', 'OPTIONS *'],
  ])('refuses an odd upgrade (%s)', async (_name, line) => {
    expect(await raw(relay.port, `${line} HTTP/1.1\r\nHost: 127.0.0.1\r\n${UPGRADE}\r\n`)).toContain('400');
    await stillServes();
  });

  it('refuses the same targets without an upgrade', async () => {
    expect(await raw(relay.port, 'GET /json/version#x HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n')).toContain('400');
    await stillServes();
  });

  it('drops only the request that fails', async () => {
    vi.spyOn(http, 'request').mockImplementationOnce(() => { throw new Error('boom'); });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await raw(relay.port, 'GET /json/version HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n')).not.toContain('200');
    await stillServes();
  });

  it('drops only the connection a message fails on', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client, browser } = await connect();
    const closed = new Promise((resolve) => client.once('close', resolve));
    const send = WebSocket.prototype.send as (...args: unknown[]) => void;
    vi.spyOn(WebSocket.prototype, 'send').mockImplementation(function (this: WebSocket, ...args: unknown[]) {
      if (this !== client && this !== browser) throw new Error('boom');
      send.apply(this, args);
    } as WebSocket['send']);
    client.send('{"id":1,"method":"Page.enable"}');
    await closed;
    vi.restoreAllMocks();
    await stillServes();
  });

  it('keeps serving when either end is cut mid-way', async () => {
    const half = `GET /json/version HTTP/1.1\r\nHost: 127.0.0.1\r\n${UPGRADE}`;
    for (const head of [half, `${half}\r\n`, 'POST /json/new HTTP/1.1\r\nContent-Length: 9\r\n\r\nab']) {
      const socket = net.connect(relay.port, '127.0.0.1');
      await new Promise<void>((resolve) => socket.write(head, () => resolve()));
      socket.resetAndDestroy();
    }
    const { client, browser } = await connect('/devtools/browser/last');
    const closed = new Promise((resolve) => client.once('close', resolve));
    browser.terminate();
    await closed;
    await stillServes();
  });

  it('cuts both sides at once when an answer is over the limit', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const small = await startCdpRelay({ listenPort: 0, upstreamPort, maxPayloadBytes: 1024, onActivity: () => {}, onFailure: () => {} });
    try {
      const accepted = new Promise<WebSocket>((resolve) => upstream.once('connection', resolve));
      const client = new WebSocket(`ws://127.0.0.1:${small.port}/devtools/browser/abc`);
      clients.push(client);
      const closed = new Promise((resolve) => client.once('close', resolve));
      await new Promise((resolve) => client.once('open', resolve));
      const browser = await accepted;
      browser.send('x'.repeat(2048));
      // A browser busy sending does not answer a closing handshake.
      browser.pause();
      await closed;
      expect(console.warn).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('Max payload'));
    } finally {
      await small.close();
    }
  });
});
