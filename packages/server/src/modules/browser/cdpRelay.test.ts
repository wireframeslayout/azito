import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { startCdpRelay, type CdpRelay } from './cdpRelay';

const ALLOWED_ORIGIN = 'http://hub.example';

let upstreamHttp: http.Server;
let upstream: WebSocketServer;
let relay: CdpRelay;
let activity: Array<string | null>;
let upgrades: http.IncomingHttpHeaders[];
let clients: WebSocket[];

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
    upstreamPort: await listen(upstreamHttp),
    onActivity: (targetId) => activity.push(targetId),
    onFailure: () => {},
  });
});

afterEach(async () => {
  for (const client of clients) client.terminate();
  await relay.close();
  for (const socket of upstream.clients) socket.terminate();
  upstreamHttp.closeAllConnections();
  await new Promise<void>((resolve) => upstreamHttp.close(() => resolve()));
});

async function connect(path = '/devtools/browser/abc', options: WebSocket.ClientOptions = {}) {
  const accepted = new Promise<WebSocket>((resolve) => upstream.once('connection', resolve));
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
});
