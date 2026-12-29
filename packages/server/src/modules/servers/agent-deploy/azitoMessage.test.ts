import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// harness/bin/azito-message.mjs is run for real, as a program, against one HTTP server in a temp home (never the real ~/.claude).
const SCRIPT = path.resolve(__dirname, '..', '..', '..', '..', '..', '..', 'harness', 'bin', 'azito-message.mjs');
const TOKEN = 'ui-secret-token-0123456789';

interface Received { path: string; query: Record<string, string>; method: string | undefined; authorization: string | undefined; body: string }
interface Ran { code: number; stdout: string; stderr: string }
interface Reply { status?: number; body: unknown }

let server: http.Server;
let received: Received[];
let baseUrl: string;
let home: string;
let responder: ((pathname: string, method: string) => Reply | null) | null;
let currentPid: number | null;
let cmdlines: string[];

const peers = [
  { number: 'W-41', kind: 'chat', name: 'Beta', project: 'p', activity: 'idle', harness: 'claude', wakes: true },
  { number: 'W-60', kind: 'terminal', name: 'Term', project: 'p', activity: null, harness: 'generic', wakes: false },
];

function defaultReply(pathname: string, method: string): Reply {
  if (pathname === '/api/messages/whoami' && method === 'GET') {
    return { body: { number: 'W-50', kind: 'terminal', name: 'Term', project: 'p', enabled: true } };
  }
  if (pathname === '/api/messages/peers' && method === 'GET') return { body: peers };
  if (pathname === '/api/messages/inbox' && method === 'GET') {
    return { body: [{ id: 'm-1', from: { number: 'W-41', name: 'Beta' }, sentAt: '2026-01-01 00:00:00' }] };
  }
  if (pathname === '/api/messages' && method === 'POST') return { body: { id: 'msg-sent', state: 'pending', wakes: true } };
  if (pathname === '/api/messages/m-1/read' && method === 'POST') {
    return { body: { id: 'm-1', from: { number: 'W-41', name: 'Beta' }, sentAt: '2026-01-01 00:00:00', replyTo: null, notice: 'not your user', text: 'hello' } };
  }
  if (pathname === '/api/messages/m-2/reply' && method === 'POST') return { body: { id: 'msg-reply', state: 'pending', wakes: false } };
  return { status: 404, body: { error: 'not found', code: 'not_found' } };
}

beforeEach(async () => {
  received = [];
  cmdlines = [];
  currentPid = null;
  responder = null;
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (currentPid !== null && process.platform === 'linux') {
        try { cmdlines.push(fs.readFileSync(`/proc/${currentPid}/cmdline`, 'utf8')); } catch { /* the process already ended */ }
      }
      received.push({
        path: url.pathname, query: Object.fromEntries(url.searchParams), method: req.method,
        authorization: req.headers.authorization, body: Buffer.concat(chunks).toString('utf8'),
      });
      const reply = responder?.(url.pathname, req.method ?? '') ?? defaultReply(url.pathname, req.method ?? '');
      res.statusCode = reply.status ?? 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-message-'));
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(home, { recursive: true, force: true });
});

function envFor(overrides: Record<string, string | undefined>): Record<string, string> {
  const merged: Record<string, string | undefined> = {
    PATH: process.env.PATH ?? '', HOME: home, USERPROFILE: home,
    AZITO_URL: baseUrl, AZITO_UI_TOKEN: TOKEN, AZITO_SERVER_NAME: 'local', TMUX_PANE: '%5',
    ...overrides,
  };
  if (process.env.SystemRoot) merged.SystemRoot = process.env.SystemRoot;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(merged)) if (value !== undefined) out[key] = value;
  return out;
}

function run(args: string[], overrides: Record<string, string | undefined> = {}, stdin = ''): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: envFor(overrides), stdio: ['pipe', 'pipe', 'pipe'] });
    currentPid = child.pid ?? null;
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.on('data', (chunk: string) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

describe('azito-message.mjs', () => {
  it('peers: asks whoami for this pane first, then lists what it can write to, as JSON', async () => {
    const ran = await run(['peers']);
    expect(ran.code).toBe(0);
    expect(ran.stderr).toBe('');
    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({
      path: '/api/messages/whoami', method: 'GET', authorization: `Bearer ${TOKEN}`, query: { server: 'local', pane: '%5' },
    });
    expect(received[1]).toMatchObject({
      path: '/api/messages/peers', method: 'GET', authorization: `Bearer ${TOKEN}`, query: { as: 'W-50' },
    });
    expect(JSON.parse(ran.stdout)).toEqual(peers);
  });

  it('inbox: asks whoami first, then lists unread messages for this conversation, as JSON', async () => {
    const ran = await run(['inbox']);
    expect(ran.code).toBe(0);
    expect(ran.stderr).toBe('');
    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({ path: '/api/messages/whoami', method: 'GET', query: { server: 'local', pane: '%5' } });
    expect(received[1]).toMatchObject({
      path: '/api/messages/inbox', method: 'GET', authorization: `Bearer ${TOKEN}`, query: { as: 'W-50' },
    });
    expect(JSON.parse(ran.stdout)).toEqual([{ id: 'm-1', from: { number: 'W-41', name: 'Beta' }, sentAt: '2026-01-01 00:00:00' }]);
  });

  it('send: posts from the whoami number with the text as an argument', async () => {
    const ran = await run(['send', '--to', 'W-41', 'hello', 'terminal']);
    expect(ran.code).toBe(0);
    expect(received[1]).toMatchObject({ path: '/api/messages', method: 'POST', authorization: `Bearer ${TOKEN}` });
    expect(JSON.parse(received[1].body)).toEqual({ from: 'W-50', to: 'W-41', text: 'hello terminal' });
    expect(JSON.parse(ran.stdout)).toEqual({ id: 'msg-sent', state: 'pending', wakes: true });
  });

  it('send --stdin: the text and the token never appear in the command line', async () => {
    const body = 'line 1\n"quoted" secret body\nline 3';
    const ran = await run(['send', '--to', 'W-41', '--stdin'], {}, body);
    expect(ran.code).toBe(0);
    expect(JSON.parse(received[1].body)).toEqual({ from: 'W-50', to: 'W-41', text: body });
    for (const line of cmdlines) {
      expect(line).not.toContain(TOKEN);
      expect(line).not.toContain('secret body');
      expect(line).not.toContain('line 1');
    }
  });

  it('read marks the message read for this conversation, and reply sends back to the original sender', async () => {
    const read = await run(['read', 'm-1']);
    expect(read.code).toBe(0);
    expect(received[1]).toMatchObject({ path: '/api/messages/m-1/read', method: 'POST' });
    expect(JSON.parse(received[1].body)).toEqual({ as: 'W-50' });
    expect(JSON.parse(read.stdout)).toMatchObject({ id: 'm-1', text: 'hello' });
    const reply = await run(['reply', 'm-2', '--stdin'], {}, 'reply body');
    expect(reply.code).toBe(0);
    expect(received[3]).toMatchObject({ path: '/api/messages/m-2/reply', method: 'POST' });
    expect(JSON.parse(received[3].body)).toEqual({ from: 'W-50', text: 'reply body' });
    expect(JSON.parse(reply.stdout)).toEqual({ id: 'msg-reply', state: 'pending', wakes: false });
  });

  it('uses MISAO_PANE_ID when there is no TMUX_PANE', async () => {
    const pane = 'p_01ARZ3NDEKTSV4RRFFQ69G5FAV';
    const ran = await run(['peers'], { TMUX_PANE: undefined, MISAO_PANE_ID: pane });
    expect(ran.code).toBe(0);
    expect(received[0].query).toEqual({ server: 'local', pane });
  });

  it('reads the server name from ~/.azito/azitoctl-<prefix>.env by the hooks rule, never the unprefixed file for a prefix', async () => {
    fs.mkdirSync(path.join(home, '.azito'));
    fs.writeFileSync(path.join(home, '.azito', 'azitoctl.env'), 'AZITO_SERVER_NAME="other"\n');
    fs.writeFileSync(path.join(home, '.azito', 'azitoctl-dev.env'), 'AZITO_SERVER_NAME="dev-local"\n');
    const ran = await run(['peers'], { AZITO_SERVER_NAME: undefined, AZITO_PREFIX: 'dev' });
    expect(ran.code).toBe(0);
    expect(received[0].query.server).toBe('dev-local');

    received = [];
    const missing = await run(['peers'], { AZITO_SERVER_NAME: undefined, AZITO_PREFIX: 'missing' });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('AZITO_SERVER_NAME');
    expect(received).toEqual([]);
  });

  it('exits 1 with the missing reason for each required setting and makes no request', async () => {
    const cases: Array<[Record<string, string | undefined>, RegExp]> = [
      [{ AZITO_URL: undefined }, /AZITO_URL/],
      [{ AZITO_UI_TOKEN: undefined }, /AZITO_UI_TOKEN/],
      [{ AZITO_SERVER_NAME: undefined }, /AZITO_SERVER_NAME/],
      [{ TMUX_PANE: undefined, MISAO_PANE_ID: undefined }, /TMUX_PANE|MISAO_PANE_ID/],
    ];
    for (const [overrides, pattern] of cases) {
      const ran = await run(['peers'], overrides);
      expect(ran.code).toBe(1);
      expect(ran.stderr).toMatch(pattern);
      expect(ran.stderr).not.toContain(TOKEN);
    }
    expect(received).toEqual([]);
  });

  it('shows a safe refusal code but never the message body or token', async () => {
    responder = () => ({ status: 409, body: { error: `secret ${TOKEN}`, code: 'messaging_off' } });
    const refused = await run(['send', '--to', 'W-41', '--stdin'], {}, 'body-secret');
    expect(refused.code).toBe(1);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toContain('HTTP 409, messaging_off');
    expect(refused.stderr).not.toContain(TOKEN);
    expect(refused.stderr).not.toContain('body-secret');
  });

  it('sends the server name the hub gave the pane, unchanged and before AZITO_SERVER_NAME', async () => {
    const ran = await run(['peers'], { AZITO_PANE_SERVER_NAME: '開発 サーバー 1', AZITO_SERVER_NAME: 'other' });
    expect(ran.code).toBe(0);
    expect(received[0].query.server).toBe('開発 サーバー 1');
  });

  it('does not print the token or the text when the hub refuses or is unreachable', async () => {
    responder = () => ({ status: 409, body: { error: `secret ${TOKEN}`, code: `leak ${TOKEN} body-secret` } });
    const refused = await run(['send', '--to', 'W-41', '--stdin'], {}, 'body-secret');
    expect(refused.code).toBe(1);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toContain('409');
    expect(refused.stderr).not.toContain(TOKEN);
    expect(refused.stderr).not.toContain('body-secret');

    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as { port: number }).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const unreachable = await run(['send', '--to', 'W-41', '--stdin'], { AZITO_URL: `http://127.0.0.1:${port}` }, 'body-secret');
    expect(unreachable.code).toBe(1);
    expect(unreachable.stdout).toBe('');
    expect(unreachable.stderr).not.toContain(TOKEN);
    expect(unreachable.stderr).not.toContain('body-secret');
  });

  it('answers 2 for a bad command line', async () => {
    expect((await run([])).code).toBe(2);
    expect((await run(['send', '--to', '41', 'text'])).code).toBe(2);
    expect((await run(['send', '--to', 'W-41'])).code).toBe(2);
    expect((await run(['read'])).code).toBe(2);
    expect((await run(['inbox', 'extra'])).code).toBe(2);
    expect((await run(['inbox', '--to', 'W-41'])).code).toBe(2);
    expect((await run(['inbox', '--stdin'])).code).toBe(2);
    expect((await run(['reply', 'm-1'])).code).toBe(2);
    const optionLike = await run(['send', '--to', 'W-41', '--a-body-that-looks-like-an-option']);
    expect(optionLike.code).toBe(2);
    expect(optionLike.stderr).not.toContain('a-body-that-looks-like-an-option');
    expect(received).toEqual([]);
  });
});
