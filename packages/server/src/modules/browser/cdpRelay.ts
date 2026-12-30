/**
 * The CDP endpoint agents connect to (`127.0.0.1:9222`), in front of Chromium's own port. Agents
 * talk to Chromium directly, so this is the only place their commands can be seen: a command and
 * its answer count as use, events the browser sends and an idle connection do not.
 *
 * It adds no access of its own: it listens on loopback only and hands `Host` and `Origin` to
 * Chromium unchanged, so Chromium's own checks still decide.
 */
import http from 'node:http';
import { pipeline, type Duplex } from 'node:stream';
import WebSocket, { WebSocketServer, type RawData } from 'ws';

/** The page target a command went to; null when it went to the browser as a whole. */
export type CdpActivityListener = (targetId: string | null) => void;

export interface CdpRelayOptions {
  listenPort: number;
  upstreamPort: number;
  onActivity: CdpActivityListener;
  /** The relay stopped listening on its own. */
  onFailure: (err: Error) => void;
  /** A smaller limit than `MAX_PAYLOAD_BYTES`, for tests. */
  maxPayloadBytes?: number;
}

export interface CdpRelay {
  readonly port: number;
  close(): Promise<void>;
}

const HOST = '127.0.0.1';
// Screenshots and traces are answered as one message.
const MAX_PAYLOAD_BYTES = 256 * 1024 * 1024;
// Above this much unsent data, the side that sends is not read until the other one has caught up.
const HIGH_WATER_BYTES = 8 * 1024 * 1024;
// Commands of one connection still waiting for their answer; some are never answered.
const MAX_PENDING = 1000;

/** Which page each command of one connection went to. */
class ActivityTracker {
  private sessions = new Map<string, string>();
  private openers = new Map<string, string>();
  private pending = new Map<string, string | null>();

  constructor(private directTarget: string | null, private onActivity: CdpActivityListener) {}

  fromClient(data: RawData): void {
    const message = parseMessage(data);
    if (typeof message?.id !== 'number') return;
    const sessionId = typeof message.sessionId === 'string' ? message.sessionId : '';
    const target = sessionId ? this.sessions.get(sessionId) ?? null : this.directTarget;
    this.pending.set(`${sessionId}:${message.id}`, target);
    if (this.pending.size > MAX_PENDING) this.pending.delete(this.pending.keys().next().value!);
    this.onActivity(target);
  }

  // Answers can be tens of megabytes: only their first and last bytes are read.
  fromBrowser(data: RawData): void {
    const buffer = data as Buffer;
    const head = buffer.subarray(0, 64).toString();
    const id = /^\{"id":(\d+)/.exec(head)?.[1];
    if (id !== undefined) {
      const sessionId = /"sessionId":"([0-9A-Za-z_-]+)"\}$/.exec(buffer.subarray(-100).toString())?.[1] ?? '';
      const key = `${sessionId}:${id}`;
      const target = this.pending.get(key);
      if (target === undefined) return;
      this.pending.delete(key);
      this.onActivity(target);
    } else if (head.startsWith('{"method":"Target.attachedToTarget"')) {
      this.noteAttached(parseMessage(data));
    }
  }

  // A frame or worker belongs to the page it was attached under. A page is its own, even when attached
  // under something else (a tab); a popup belongs to the page that opened it.
  private noteAttached(message: CdpMessage | null): void {
    const sessionId = message?.params?.sessionId;
    const info = message?.params?.targetInfo;
    if (!sessionId || !info?.targetId) return;
    const parent = message.sessionId ? this.sessions.get(message.sessionId) : undefined;
    const opener = info.openerId ? this.openers.get(info.openerId) ?? info.openerId : undefined;
    if (opener) this.openers.set(info.targetId, opener);
    const own = opener ?? info.targetId;
    this.sessions.set(sessionId, info.type === 'page' ? own : parent ?? own);
  }
}

interface CdpMessage {
  id?: unknown;
  sessionId?: string;
  params?: { sessionId?: string; targetInfo?: { targetId?: string; type?: string; openerId?: string } };
}

// A message that cannot be read is still passed on; it only counts for nothing.
function parseMessage(data: RawData): CdpMessage | null {
  try {
    return JSON.parse(data.toString()) as CdpMessage;
  } catch {
    return null;
  }
}

function reportError(err: unknown): void {
  console.warn('[browser] CDP relay connection failed:', err instanceof Error ? err.message : err);
}

// Nothing that goes wrong for one connection may reach the process: it ends that connection only.
function guarded(drop: () => void, run: () => void): void {
  try {
    run();
  } catch (err) {
    reportError(err);
    drop();
  }
}

function forward(from: WebSocket, to: WebSocket, data: RawData, isBinary: boolean): void {
  if (to.readyState !== WebSocket.OPEN) return;
  to.send(data, { binary: isBinary }, () => {
    if (from.isPaused && to.bufferedAmount <= HIGH_WATER_BYTES) from.resume();
  });
  if (to.bufferedAmount > HIGH_WATER_BYTES) from.pause();
}

function join(client: WebSocket, browser: WebSocket, tracker: ActivityTracker): void {
  // Without a closing handshake: the other end may be busy sending what will not be read.
  const drop = () => {
    client.terminate();
    browser.terminate();
  };
  client.on('message', (data, isBinary) => guarded(drop, () => {
    tracker.fromClient(data);
    forward(client, browser, data, isBinary);
  }));
  browser.on('message', (data, isBinary) => guarded(drop, () => {
    tracker.fromBrowser(data);
    forward(browser, client, data, isBinary);
  }));
  for (const [side, other] of [[client, browser], [browser, client]]) {
    side.on('close', () => guarded(drop, () => {
      // A paused socket would never read the answer to its close frame.
      other.resume();
      other.close();
    }));
    side.on('error', drop);
  }
  client.on('error', reportError);
}

// Only a plain path can be asked of the browser.
function isPath(url: string | undefined): boolean {
  return url !== undefined && url.startsWith('/') && !url.includes('#');
}

function refuseUpgrade(socket: Duplex, status: number): void {
  socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? ''}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function proxyRequest(req: http.IncomingMessage, res: http.ServerResponse, upstreamPort: number): void {
  if (!isPath(req.url)) {
    res.writeHead(400).end();
    return;
  }
  const upstream = http.request(
    { host: HOST, port: upstreamPort, method: req.method, path: req.url, headers: req.headers },
    (answer) => guarded(() => res.destroy(), () => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      pipeline(answer, res, (err) => { if (err) reportError(err); });
    }),
  );
  upstream.on('error', (err) => {
    reportError(err);
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end();
  });
  // A client that goes away takes its request to the browser with it.
  res.on('close', () => upstream.destroy());
  req.on('error', reportError);
  req.pipe(upstream);
}

interface Relaying {
  upstreamPort: number;
  maxPayload: number;
  accepting: WebSocketServer;
  upstreams: Set<WebSocket>;
  onActivity: CdpActivityListener;
}

// Chromium is asked first, so that what it refuses is refused to the client too.
function relayUpgrade(relaying: Relaying, req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
  if (!isPath(req.url)) {
    refuseUpgrade(socket, 400);
    return;
  }
  const { host, origin } = req.headers;
  const upstream = new WebSocket(`ws://${HOST}:${relaying.upstreamPort}${req.url}`, {
    headers: { ...(host ? { host } : {}), ...(origin !== undefined ? { origin } : {}) },
    perMessageDeflate: false,
    maxPayload: relaying.maxPayload,
  });
  relaying.upstreams.add(upstream);
  upstream.on('close', () => relaying.upstreams.delete(upstream));
  // A client that goes away before the two sockets are joined leaves nothing to close the other.
  let joined = false;
  socket.once('close', () => { if (!joined) upstream.terminate(); });
  upstream.on('unexpected-response', (_request, answer) => guarded(() => socket.destroy(), () => {
    refuseUpgrade(socket, answer.statusCode ?? 502);
    upstream.terminate();
  }));
  const failed = () => guarded(() => socket.destroy(), () => refuseUpgrade(socket, 502));
  upstream.on('error', failed);
  upstream.once('open', () => guarded(() => { socket.destroy(); upstream.terminate(); }, () => {
    upstream.off('error', failed);
    upstream.on('error', reportError);
    relaying.accepting.handleUpgrade(req, socket, head, (client) => {
      joined = true;
      const directTarget = /^\/devtools\/page\/([^/?]+)/.exec(req.url ?? '')?.[1] ?? null;
      join(client, upstream, new ActivityTracker(directTarget, relaying.onActivity));
    });
  }));
}

export function startCdpRelay(opts: CdpRelayOptions): Promise<CdpRelay> {
  const sockets = new Set<Duplex>();
  const upstreams = new Set<WebSocket>();
  const maxPayload = opts.maxPayloadBytes ?? MAX_PAYLOAD_BYTES;
  const accepting = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload });
  const relaying: Relaying = { upstreamPort: opts.upstreamPort, maxPayload, accepting, upstreams, onActivity: opts.onActivity };
  const server = http.createServer((req, res) => guarded(() => res.destroy(), () => proxyRequest(req, res, opts.upstreamPort)));

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  server.on('upgrade', (req, socket, head) => {
    // Before anything that can fail: an error without a listener would end the process.
    socket.on('error', () => socket.destroy());
    guarded(() => socket.destroy(), () => relayUpgrade(relaying, req, socket, head));
  });

  const close = async (): Promise<void> => {
    for (const upstream of upstreams) upstream.terminate();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.listenPort, HOST, () => {
      server.off('error', reject);
      server.on('error', (err) => {
        void close();
        opts.onFailure(err);
      });
      const address = server.address();
      resolve({ port: typeof address === 'object' && address ? address.port : opts.listenPort, close });
    });
  });
}
