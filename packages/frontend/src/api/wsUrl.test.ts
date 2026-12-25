// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../i18n';
import { setUiToken } from './token';
import { buildWsUrl, openSocket } from './wsUrl';

const TOKEN = 'a'.repeat(64);
let issued: number;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  setUiToken(TOKEN);
  issued = 0;
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ ticket: `ticket-${++issued}` }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it.each(['events', 'task-logs', 'browser'])('puts a ticket, never the token, into the %s URL', async (mode) => {
  const url = await buildWsUrl({ mode, server: 'local' });
  expect(url).not.toContain(TOKEN);
  expect(new URL(url).searchParams.get('token')).toBeNull();
  expect(new URL(url).searchParams.get('ticket')).toBe('ticket-1');
  expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)).toEqual({ mode });
});

it('asks for a new ticket for every connection', async () => {
  await buildWsUrl({ mode: 'events' });
  expect(await buildWsUrl({ mode: 'events' })).toContain('ticket-2');
});

it('makes no socket when given up before the ticket arrives', async () => {
  const sockets = vi.fn();
  vi.stubGlobal('WebSocket', sockets);
  const onFailure = vi.fn();
  openSocket({ mode: 'events' }, { onSocket: vi.fn(), onFailure })();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(sockets).not.toHaveBeenCalled();
  expect(onFailure).not.toHaveBeenCalled();
});
