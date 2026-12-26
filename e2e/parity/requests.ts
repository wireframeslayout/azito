// What a page sends to the hub, in a form two builds can be compared in: method, address, body and the headers that carry
// meaning. What differs between runs (times, random ids, tokens, temporary folders) is replaced by its kind.
import type { Page, Request } from '@playwright/test';

export interface Sent {
  /** Anything but GET: what the operation changes. Compared in order. */
  writes: string[];
  /** GETs. Compared as a set: how often a screen asks depends on timing. */
  reads: string[];
}

const SHOWN_HEADERS = ['authorization', 'content-type', 'if-match', 'idempotency-key'];
/** Query values that are credentials or sizes of the moment. */
const QUERY_PLACEHOLDERS: Record<string, string> = { cols: '<n>', rows: '<n>', t: '<n>', since: '<n>', offset: '<n>', before: '<n>' };

const PATTERNS: Array<[RegExp, string]> = [
  [/\b\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)?/g, '<time>'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>'],
  // misao's ids of windows and panes.
  [/([wp]_)[0-9A-HJKMNP-TV-Z]{26}/g, '$1<ulid>'],
  [/\b\d{10,}\b/g, '<n>'],
  [/\b[0-9a-f]{16,}\b/gi, '<hex>'],
  [/\/tmp\/[^\s"'?&]+/g, '<tmp>'],
  [/%2Ftmp%2F[^\s"'&]+/gi, '<tmp>'],
  [/azito-e2e-[A-Za-z0-9-]+/g, '<tmp>'],
  [/127\.0\.0\.1:\d{4,5}/g, '<hub>'],
  // A file's time of change, and the id a browser panel gives itself.
  [/"baseMtime":(<n>|\d+)(\.\d+)?/g, '"baseMtime":<n>'],
  [/"groups":\["[a-z0-9]{8}-[a-z0-9]{6,7}"\]/g, '"groups":["<group>"]'],
];

export const normalize = (value: string): string => PATTERNS.reduce((text, [pattern, name]) => text.replace(pattern, name), value);

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sorted(item)]));
  }
  return value;
}

function address(url: URL): string {
  const query = [...url.searchParams]
    // A socket's credential: the token itself before v0.14.0, a one-time ticket since.
    .map(([key, value]) => (key === 'token' || key === 'ticket' ? 'credential=<credential>' : `${key}=${QUERY_PLACEHOLDERS[key] ?? value}`))
    .sort().join('&');
  return normalize(query ? `${url.pathname}?${query}` : url.pathname);
}

function bodyOf(request: Request): string {
  const type = request.headers()['content-type'] ?? '';
  if (type.startsWith('multipart/')) {
    // The parts' names and file names; the boundary is random and the content is the check's own.
    const names = [...(request.postDataBuffer()?.toString('latin1') ?? '').matchAll(/(?:file)?name="([^"]*)"/g)].map((m) => m[1]);
    return `multipart(${names.join(',')})`;
  }
  const data = request.postData();
  if (data === null) return '';
  try {
    return normalize(JSON.stringify(sorted(JSON.parse(data))));
  } catch {
    return normalize(data);
  }
}

function headersOf(request: Request): string {
  const headers = request.headers();
  return SHOWN_HEADERS.filter((name) => headers[name] !== undefined)
    .map((name) => `${name}=${name === 'authorization' ? headers[name]!.split(' ')[0] : headers[name]!.split(';')[0]}`)
    .join(' ');
}

/** Records from now until `stop`. Requests for the page's own files are not the hub's API and are left out. */
export function record(page: Page): { sent: Sent; stop(): void } {
  const sent: Sent = { writes: [], reads: [] };
  const onRequest = (request: Request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api')) return;
    const method = request.method();
    if (method === 'GET' || method === 'HEAD') sent.reads.push(`${method} ${address(url)} [${headersOf(request)}]`);
    else sent.writes.push(`${method} ${address(url)} [${headersOf(request)}] ${bodyOf(request)}`.trimEnd());
  };
  const onSocket = (socket: { url(): string; on(event: 'framesent', listener: (frame: { payload: string | Buffer }) => void): void }) => {
    const url = new URL(socket.url());
    sent.reads.push(`WS ${address(url)}`);
    socket.on('framesent', ({ payload }) => {
      const text = String(payload);
      // Sizes, keep-alives and what a terminal answers by itself when a program asks about it say nothing of an operation.
      if (!/"type":"(resize|ping|pong|heartbeat)"/.test(text) && !/^\u001b(\[[>?]|\]1[012];|\[\d+;\d+R)/.test(text)) sent.writes.push(`WS-SEND ${address(url)} ${normalize(text).slice(0, 300)}`);
    });
  };
  page.on('request', onRequest);
  page.on('websocket', onSocket);
  return {
    sent,
    stop: () => {
      page.off('request', onRequest);
      page.off('websocket', onSocket);
    },
  };
}

/** `METHOD /api/x/:id` as a pattern over a recorded line. */
export const routePattern = (route: string): RegExp => {
  const [method, path] = route.split(' ') as [string, string];
  return new RegExp(`^${method} ${path.replace(/\*/g, '.*').replace(/:\w+/g, '[^/? ]+')}(\\?\\S*)? \\[`);
};

/** Answers every changing request of the page (except the socket ticket, which the screen needs for real) and the stubs. */
export async function intercept(page: Page, stubs: Record<string, unknown>): Promise<void> {
  const answers = Object.entries(stubs).map(([route, body]) => ({ pattern: routePattern(route), body }));
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const line = `${request.method()} ${url.pathname}${url.search} [`;
    const stub = answers.find((answer) => answer.pattern.test(line));
    // `{ from: '/servers/local/…' }`: the hub's own answer for that path stands in (the server itself cannot be reached).
    if (stub && typeof stub.body === 'object' && stub.body !== null && 'from' in stub.body) {
      const real = await route.fetch({ url: `${url.origin}/api${(stub.body as { from: string }).from}` });
      return route.fulfill({ response: real });
    }
    // A function: the hub's own answer, changed.
    if (stub && typeof stub.body === 'function') {
      // A screen still polling when it is closed: the answer is gone with it, and there is nothing to answer.
      const json = await route.fetch().then((real) => real.json()).catch((err: unknown) => {
        if (!/disposed|closed/.test(String(err))) throw err;
        return undefined;
      });
      if (json === undefined) return;
      return route.fulfill({ status: 200, json: (stub.body as (body: unknown) => unknown)(json) });
    }
    if (stub) return route.fulfill({ status: 200, json: stub.body });
    if (request.method() === 'GET' || url.pathname === '/api/ws-ticket') return route.fallback();
    return route.fulfill({ status: 200, json: { ok: true, id: 9999 } });
  });
}
