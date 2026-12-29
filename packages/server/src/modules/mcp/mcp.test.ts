// The conversation key and the three wiki tools, with the real parts: a database, a wiki repository, a runner process with a
// fake claude, the auth hook and the route. The key is taken from what that claude was started with.
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerAuthHook } from '../../app/authHook';
import { AuditLogService } from '../../shared/audit/AuditLogService';
import { SqliteAuditLogRepository } from '../../shared/audit/AuditLogRepository';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { SqliteServerRepository } from '../servers/SqliteServerRepository';
import { Conversations } from '../messages/Conversations';
import { MessageService } from '../messages/MessageService';
import { SqliteMessageRepository } from '../messages/SqliteMessageRepository';
import { createSessions, type Sessions } from '../sessions/createSessions';
import { createFixture, destroyFixture, fakeLog, newConversation, openDb, sessionsDeps, until, type Fixture } from '../sessions/testing/sessionHarness';
import { createWikiModule, type WikiModule } from '../wiki/createWikiModule';
import { wikiGitRunner } from '../wiki/WikiGit';
import { WikiFiles } from '../wiki/WikiFiles';
import { SESSION_PENDING_LIMIT } from '../wiki/WikiChangeService';
import type { WikiAccess } from '../wiki/wikiTypes';
import { createMcpModule, type McpModule } from './createMcpModule';
import mcpRoutes from './routes';
import { READ_CHUNK_CHARS } from './wikiTools';
import { SqliteStepsRunStore } from '../workflows/steps/SqliteStepsRunStore';
import { StepReports } from '../workflows/steps/runtime/StepReports';
import { SqliteStepSessionRepository } from '../workflows/steps/runtime/SqliteStepSessionRepository';

// Real runner processes: slow on a loaded machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const OPERATOR: WikiAccess = { role: 'operator' };
const UI_TOKEN = 'a'.repeat(64);
const PROJECTS = [{ id: 1, createdAt: '2026-01-01 00:00:00' }, { id: 2, createdAt: '2026-01-02 00:00:00' }];

let fixture: Fixture;
let db: ReturnType<typeof openDb>;
let wiki: WikiModule;
let sessions: Sessions;
let mcp: McpModule;
let messageConversations: Conversations;
let app: FastifyInstance;
let logged: string[];
/** Holds the next git command of the wiki until released, so that a write is in progress. */
let holdGit: Promise<void> | null;

beforeEach(async () => {
  fixture = createFixture();
  db = openDb(fixture);
  db.prepare("INSERT INTO projects (id, name) VALUES (2, 'q')").run();
  const hostEnv = resolveCurrentHostEnv();
  logged = [];
  holdGit = null;
  const warn = (message: string) => { logged.push(message); };
  wiki = createWikiModule({
    db,
    files: new WikiFiles(path.join(fixture.dataDir, 'wiki')),
    run: async (spec) => {
      if (holdGit && spec.args.includes('hash-object')) await holdGit;
      return wikiGitRunner(hostEnv)(spec);
    },
    platform: hostEnv.platform,
    env: process.env,
    projects: { findAll: () => PROJECTS, findById: (id) => PROJECTS.find((p) => p.id === id) ?? null },
    log: { warn },
    changed: () => {},
  });
  await wiki.init();
  const messageRepo = new SqliteMessageRepository(db);
  messageConversations = new Conversations(db, 'linux');
  const messages = new MessageService({
    repo: messageRepo,
    conversations: messageConversations,
    nudge: () => {},
    listSessions: () => sessions.service.list({ archived: false }),
  });
  mcp = createMcpModule({
    db, wiki, messages, steps: new StepReports(new SqliteStepSessionRepository(db), new SqliteStepsRunStore(db)), serverRepo: new SqliteServerRepository(db, null), hubAddress: () => ({ url: 'http://127.0.0.1:1', host: '127.0.0.1' }),
    holdsRunner: (id) => sessions.holdsRunner(id), warn,
    isOpening: () => false,
  });
  sessions = createSessions({ ...sessionsDeps(fixture, db), tools: mcp.tools, warn });
  await sessions.recover();
  app = Fastify({ logger: { level: 'trace', stream: { write: (line: string) => { logged.push(line); } } } });
  registerAuthHook(app, {
    verifyUiToken: (header) => header === `Bearer ${UI_TOKEN}`,
    taskTokenRepo: { verify: () => false },
    clients: { authenticate: () => null },
    sessionKeys: mcp.keys,
    connections: {} as never,
    isMediaToken: () => false,
    isDevtoolsPath: () => false,
    auditLogService: new AuditLogService(new SqliteAuditLogRepository(db)),
    scopedAuthEnabled: false,
  });
  app.get('/api/projects', async () => []);
  await app.register(mcpRoutes, { protocol: mcp.protocol, keys: mcp.keys });
});

afterEach(async () => {
  await app.close();
  sessions.stop();
  await wiki.close();
  db.close();
  await destroyFixture(fixture);
});

const starts = () => fakeLog(fixture).filter((entry) => entry.start) as Array<{ start: string[]; key: string; pid: number }>;
const turnsDone = (id: number, count: number) => () => sessions.service.detail(id).turns.filter((t) => t.state === 'completed').length === count;

/** A conversation with a runner and a claude, and the key that claude was given. */
async function running(): Promise<{ id: number; key: string }> {
  const id = await newConversation(sessions, fixture);
  await sessions.service.send(id, { id: crypto.randomUUID(), text: 'hello', kind: 'typed' });
  await until(turnsDone(id, 1), 'the first turn');
  return { id, key: starts().at(-1)!.key };
}

function post(key: string, payload: unknown, headers: Record<string, string> = {}) {
  return app.inject({ method: 'POST', url: '/api/mcp', headers: { authorization: `Bearer ${key}`, ...headers }, payload: payload as object });
}

const rpc = (method: string, params?: object, id = 1) => ({ jsonrpc: '2.0', id, method, ...(params && { params }) });

async function tool(key: string, name: string, args: object): Promise<{ isError?: boolean; text: string }> {
  const answer = (await post(key, rpc('tools/call', { name, arguments: args }))).json() as { result: { content: Array<{ text: string }>; isError?: boolean } };
  return { isError: answer.result.isError, text: answer.result.content[0]!.text };
}

const statusOf = async (key: string) => (await post(key, rpc('ping'))).statusCode;

const newPage = (title: string, body: string, scope: 'project' | 'global' = 'project') =>
  ({ scope, title, kind: 'fact' as const, source: 'a test', body, conflict: 'none' as const, basis: 'a test' });

async function seed(projectId: number | null, pageId: string, title: string, body: string): Promise<void> {
  const scope = projectId === null ? { type: 'global' as const } : { type: 'project' as const, projectId };
  const { proposalId } = await wiki.changes.propose(OPERATOR, {
    scope, pageId, title, kind: 'procedure', source: 'a test', body, conflict: 'none', autoApply: false, provenance: { by: 'me', source: 'test' },
  });
  await wiki.changes.apply(OPERATOR, proposalId, { revision: 1 }, null);
}

describe('what a conversation\'s claude is given', () => {
  it('an MCP config without the key, the three tools allowed, and a key that works', async () => {
    const { key } = await running();
    const { start } = starts()[0]!;
    expect(key).toMatch(/^azt\.session\.\d+\.[0-9a-f]{64}$/);
    const config = fs.readFileSync(start[start.indexOf('--mcp-config') + 1]!, 'utf8');
    expect(JSON.parse(config)).toEqual({ mcpServers: { azito: { type: 'http', url: 'http://127.0.0.1:1/api/mcp', headers: { Authorization: 'Bearer ${AZITO_SESSION_TOKEN}' } } } });
    expect(start[start.indexOf('--allowedTools') + 1]).toBe('mcp__azito__wiki_search,mcp__azito__wiki_read,mcp__azito__wiki_propose,mcp__azito__message_peers,mcp__azito__message_send,mcp__azito__message_read,mcp__azito__message_reply');
    expect(start.join(' ')).not.toContain(key.split('.')[3]);
    expect((starts()[0] as unknown as { env: string[] }).env).toContain('NO_PROXY');
    expect(await statusOf(key)).toBe(200);
  });
});

describe('the protocol', () => {
  it('answers the handshake with instructions that list the pages, and the three tools', async () => {
    await seed(1, 'deploy', 'How to deploy', 'Run the script.');
    await seed(2, 'other', 'The other project', 'Not for project 1.');
    const { key } = await running();
    const hello = (await post(key, rpc('initialize', { protocolVersion: '2025-11-25' }))).json().result;
    expect(hello).toMatchObject({ protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'azito' } });
    expect(hello.instructions).toContain('How to deploy');
    expect(hello.instructions).not.toContain('The other project');
    expect(hello.instructions).toContain('message_read');
    expect(hello.instructions).toContain('not from your user');
    expect(Buffer.byteLength(hello.instructions, 'utf8')).toBeLessThanOrEqual(4096);
    expect((await post(key, rpc('initialize', { protocolVersion: '2024-11-05' }))).json().result.protocolVersion).toBe('2025-11-25');
    expect((await post(key, { jsonrpc: '2.0', method: 'notifications/initialized' })).statusCode).toBe(202);
    const tools = (await post(key, rpc('tools/list'))).json().result.tools as Array<{ name: string; inputSchema: { type: string }; _meta: object }>;
    expect(tools.map((t) => [t.name, t.inputSchema.type, t._meta])).toEqual(['wiki_search', 'wiki_read', 'wiki_propose', 'message_peers', 'message_send', 'message_read', 'message_reply'].map((name) => [name, 'object', { 'anthropic/alwaysLoad': true }]));
  });

  it('refuses a version it does not speak with 400, so that a client falls back to the handshake', async () => {
    const { key } = await running();
    const discover = await post(key, rpc('server/discover'), { 'mcp-protocol-version': '2026-07-28' });
    expect(discover.statusCode).toBe(400);
    expect(discover.json()).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32600 } });
  });

  it('answers what it does not know as JSON-RPC says', async () => {
    const { key } = await running();
    expect((await post(key, rpc('resources/list'))).json().error.code).toBe(-32601);
    expect((await post(key, rpc('tools/call', { name: 'wiki_apply', arguments: {} }))).json().error.code).toBe(-32602);
    expect((await post(key, [rpc('ping')])).statusCode).toBe(400);
    expect((await post(key, { method: 'ping', id: 1 })).statusCode).toBe(400);
    expect(await tool(key, 'wiki_search', { query: '' })).toMatchObject({ isError: true, text: expect.stringContaining('invalid_input: query') });
    const get = await app.inject({ method: 'GET', url: '/api/mcp', headers: { authorization: `Bearer ${key}` } });
    expect([get.statusCode, get.headers.allow]).toEqual([405, 'POST']);
  });
});

describe('the tools', () => {
  it('search and read this project\'s pages and the global ones, not another project\'s', async () => {
    await seed(1, 'deploy', 'How to deploy', 'Run the release script.');
    await seed(null, 'style', 'Writing style', 'The release notes are short.');
    await seed(2, 'other', 'Release of the other project', 'Its release script differs.');
    const { key } = await running();
    const found = JSON.parse((await tool(key, 'wiki_search', { query: 'release' })).text) as Array<{ pageId: string; scope: string }>;
    expect(found.map((hit) => `${hit.scope}:${hit.pageId}`).sort()).toEqual(['global:style', 'project:deploy']);
    expect(JSON.parse((await tool(key, 'wiki_read', { scope: 'project', pageId: 'deploy' })).text)).toMatchObject({ title: 'How to deploy', body: expect.stringContaining('release script'), version: expect.any(String) });
    // `project` is always the conversation's own.
    expect(await tool(key, 'wiki_read', { scope: 'project', pageId: 'other', projectId: 2 })).toMatchObject({ isError: true, text: expect.stringContaining('page_not_found') });
  });

  it('read a long page in parts that lose nothing', async () => {
    const body = `${'あ'.repeat(READ_CHUNK_CHARS - 1)}𠮷${'い'.repeat(200)}`;
    await seed(1, 'long', 'Long', body);
    const { key } = await running();
    const first = JSON.parse((await tool(key, 'wiki_read', { scope: 'project', pageId: 'long' })).text) as { body: string; nextOffset: number };
    const second = JSON.parse((await tool(key, 'wiki_read', { scope: 'project', pageId: 'long', offset: first.nextOffset })).text) as { body: string; nextOffset?: number };
    expect(first.body + second.body).toContain(body);
    expect(first.body.length).toBeLessThanOrEqual(READ_CHUNK_CHARS);
    expect(second.nextOffset).toBeUndefined();
  });

  it('propose under the conversation\'s own name, for a person to decide', async () => {
    const { id, key } = await running();
    const answer = JSON.parse((await tool(key, 'wiki_propose', { ...newPage('A caution', 'Mind the gap.'), provenance: { sessionId: '999', external: false } })).text) as { proposalId: number; autoApplied: boolean };
    expect(answer.autoApplied).toBe(false);
    const proposal = await wiki.queries.getProposal(OPERATOR, answer.proposalId);
    expect(proposal.provenance).toEqual({ by: 'claude', source: 'a test', sessionId: String(id), external: true });
    expect(proposal.status).toBe('pending');
  });

  it(`take at most ${SESSION_PENDING_LIMIT} waiting proposals of one conversation`, async () => {
    const { key } = await running();
    const answers = await Promise.all(Array.from({ length: SESSION_PENDING_LIMIT + 3 }, (_, i) => tool(key, 'wiki_propose', newPage(`Page ${i}`, `Body ${i}`))));
    expect(answers.filter((a) => !a.isError)).toHaveLength(SESSION_PENDING_LIMIT);
    expect(answers.filter((a) => a.text.startsWith('too_many_pending'))).toHaveLength(3);
    const [first] = await wiki.queries.listProposals(OPERATOR, { status: 'pending' });
    await wiki.changes.reject(OPERATOR, first!.id, null, null);
    expect((await tool(key, 'wiki_propose', newPage('One more', 'Body'))).isError).toBeUndefined();
  });
});

describe('who the endpoint lets in', () => {
  it('nobody without a conversation\'s key, and no browser page with one', async () => {
    const { key } = await running();
    expect((await app.inject({ method: 'POST', url: '/api/mcp', payload: rpc('ping') })).statusCode).toBe(401);
    expect(await statusOf(UI_TOKEN)).toBe(403);
    expect(await statusOf(`${key.slice(0, -1)}${key.endsWith('0') ? '1' : '0'}`)).toBe(401);
    expect((await post(key, rpc('ping'), { origin: 'http://localhost:5173' })).statusCode).toBe(403);
  });

  it('a key that opens nothing else, in compat mode too', async () => {
    const { key } = await running();
    expect((await app.inject({ method: 'GET', url: '/api/projects', headers: { authorization: `Bearer ${key}` } })).statusCode).toBe(403);
  });
});

describe('when a key stops working', () => {
  it('a new start gets a new key and the old one is refused; an archived conversation has none', async () => {
    const { id, key } = await running();
    await sessions.service.update(id, { model: 'another' });
    expect(await statusOf(key)).toBe(401);
    await sessions.service.send(id, { id: crypto.randomUUID(), text: 'again', kind: 'typed' });
    await until(turnsDone(id, 2), 'the second turn');
    const next = starts().at(-1)!.key;
    expect(next).not.toBe(key);
    expect([await statusOf(key), await statusOf(next)]).toEqual([401, 200]);
    await sessions.service.archive(id, false);
    expect(await statusOf(next)).toBe(401);
  });

  it('the runner was killed: refused at once, before the hub has noted anything', async () => {
    const { key } = await running();
    const { pid } = starts()[0]!;
    const record = JSON.parse(fs.readFileSync(path.join(fixture.dataDir, 'sessions', 'g2-1', '1', 'runner-1.json'), 'utf8')) as { pid: number };
    process.kill(record.pid, 'SIGKILL');
    try {
      process.kill(pid, 'SIGKILL');
    } catch (err) {
      // claude may have ended with its runner, whose pipe it reads.
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
    }
    await until(() => !sessions.holdsRunner(1), 'the lock to be let go');
    expect(await statusOf(key)).toBe(401);
  });

  it('a new claude for a /clear after an "allow for this conversation" has its own key, and the same three tools', async () => {
    const { id } = await running();
    await sessions.service.update(id, { permissionMode: 'default' });
    const send = async (text: string) => { await sessions.service.send(id, { id: crypto.randomUUID(), text, kind: 'typed' }); };
    const finished = (count: number) => until(turnsDone(id, count), `turn ${count}`);
    await send('permit:touch');
    await until(() => sessions.service.detail(id).requests.at(-1)?.state === 'open', 'the request');
    const before = starts().at(-1)!.key;
    await sessions.service.answer(id, sessions.service.detail(id).requests.at(-1)!.id, { action: 'allow', scope: 'session' }, null);
    await finished(2);
    await send('/clear');
    await finished(3);
    const count = starts().length;
    await send('hello again');
    await finished(4);
    expect(starts().length).toBe(count + 1);
    const { key, start } = starts().at(-1)!;
    expect(key).not.toBe(before);
    expect([await statusOf(before), await statusOf(key)]).toEqual([401, 200]);
    expect(start[start.indexOf('--allowedTools') + 1]).toBe('mcp__azito__wiki_search,mcp__azito__wiki_read,mcp__azito__wiki_propose,mcp__azito__message_peers,mcp__azito__message_send,mcp__azito__message_read,mcp__azito__message_reply');
    const grants = db.prepare('SELECT permission_grants FROM sessions WHERE id = ?').pluck().get(id) as string;
    expect(grants).not.toContain('mcp__azito');
  });

  it('revoked while the body of a request is arriving: the request is not carried out', async () => {
    const { key } = await running();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const body = JSON.stringify(rpc('tools/call', { name: 'wiki_propose', arguments: newPage('Late', 'Too late.') }));
    const request = http.request({
      host: '127.0.0.1', port: (app.server.address() as AddressInfo).port, method: 'POST', path: '/api/mcp',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    });
    const status = new Promise<number>((resolve, reject) => {
      request.on('response', (res) => { res.resume(); resolve(res.statusCode!); });
      request.on('error', reject);
    });
    request.write(body.slice(0, 10));
    await new Promise((resolve) => setTimeout(resolve, 300));
    mcp.keys.revoke(1, 'archived');
    request.end(body.slice(10));
    expect(await status).toBe(401);
    expect(await wiki.queries.listProposals(OPERATOR, {})).toEqual([]);
  });

  it('revoked while a proposal waits for the wiki: it is not written down', async () => {
    const { key } = await running();
    let release = () => {};
    holdGit = new Promise((resolve) => { release = resolve; });
    const first = seed(1, 'busy', 'Busy', 'The wiki is being written.');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const waiting = tool(key, 'wiki_propose', newPage('Late', 'Too late.'));
    await new Promise((resolve) => setTimeout(resolve, 300));
    mcp.keys.revoke(1, 'archived');
    release();
    await first;
    expect(await waiting).toMatchObject({ isError: true, text: expect.stringContaining('key_revoked') });
    expect((await wiki.queries.listProposals(OPERATOR, {})).map((p) => p.title)).toEqual(['Busy']);
  });

  it('of a server that was removed: not good again when one of the same name is registered', async () => {
    const { key } = await running();
    const row = db.prepare("SELECT * FROM servers WHERE name = 'local'").get() as Record<string, unknown>;
    new SqliteServerRepository(db, null).delete('local');
    const columns = Object.keys(row);
    db.prepare(`INSERT INTO servers (${columns.join(', ')}) VALUES (${columns.map((c) => `@${c}`).join(', ')})`).run(row);
    expect(await statusOf(key)).toBe(401);
  });

  it('expired: refused until the hub is connected to the runner again; a revoked one stays refused', async () => {
    const { key } = await running();
    const expire = () => db.prepare("UPDATE session_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE session_id = 1").run();
    sessions.stop();
    expire();
    expect(await statusOf(key)).toBe(401);
    // A hub that was down for longer than a key lasts.
    sessions = createSessions({ ...sessionsDeps(fixture, db), tools: mcp.tools });
    await sessions.recover();
    await sessions.service.send(1, { id: crypto.randomUUID(), text: 'still there', kind: 'typed' });
    await until(turnsDone(1, 2), 'the next turn');
    expect(starts()).toHaveLength(1);
    expect(await statusOf(key)).toBe(200);
    mcp.keys.revoke(1, 'archived');
    expire();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await statusOf(key)).toBe(401);
  });

  it.each([
    ['another owner', 'UPDATE sessions SET generation = generation + 1 WHERE id = ?'],
    ['another runner', 'UPDATE sessions SET runner_instance = runner_instance + 1 WHERE id = ?'],
    ['a stopped conversation', "UPDATE sessions SET problem = 'conversation_conflict' WHERE id = ?"],
    ['a server that is gone', "UPDATE sessions SET server_name = 'gone' WHERE id = ?"],
    ['a revoked key', "UPDATE session_tokens SET revoked_at = '2000-01-01T00:00:00.000Z' WHERE session_id = ?"],
    ['a removed project', 'DELETE FROM projects WHERE id = ?'],
  ])('%s', async (_name, sql) => {
    const { id, key } = await running();
    expect(await statusOf(key)).toBe(200);
    db.prepare(sql).run(id);
    expect(await statusOf(key)).toBe(401);
  });
});

describe('the message tools', () => {
  it('list peers by W-number, send, read and reply between two conversations', async () => {
    const first = await running();
    const second = await running();
    db.prepare('UPDATE sessions SET messaging_enabled = 1 WHERE id IN (?, ?)').run(first.id, second.id);
    db.prepare("INSERT OR IGNORE INTO servers (name, type) VALUES ('local', 'local')").run();
    db.prepare(`
      INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label, window_type, worker_type, messaging_enabled)
      VALUES (900, 'project', 1, 'local', 'm:900', 'Generic Term', 'agent', 'generic', 1)
    `).run();
    const numberOf = (id: number) => (db.prepare('SELECT number FROM sessions WHERE id = ?').get(id) as { number: number }).number;
    const secondNumber = `W-${numberOf(second.id)}`;
    const peers = JSON.parse((await tool(first.key, 'message_peers', {})).text) as Array<{ number: string; name: string; project: string; harness: string; wakes: boolean }>;
    expect(peers).toContainEqual(expect.objectContaining({ number: secondNumber, harness: 'claude', wakes: true }));
    expect(peers).toContainEqual(expect.objectContaining({ number: 'W-900', kind: 'terminal', name: 'Generic Term', harness: 'generic', wakes: false }));
    const sent = JSON.parse((await tool(first.key, 'message_send', { to: secondNumber, text: 'hello from the first' })).text) as { id: string; state: string; wakes: boolean };
    expect(sent).toMatchObject({ state: 'pending', wakes: true });
    const toGeneric = JSON.parse((await tool(first.key, 'message_send', { to: 'W-900', text: 'read it later' })).text) as { id: string; state: string; wakes: boolean };
    expect(toGeneric).toMatchObject({ state: 'pending', wakes: false });
    const read = JSON.parse((await tool(second.key, 'message_read', { id: sent.id })).text) as { text: string; from: { number: string }; notice: string };
    expect(read.text).toBe('hello from the first');
    expect(read.from.number).toBe(`W-${numberOf(first.id)}`);
    expect(read.notice).toContain('not from your user');
    const replyId = crypto.randomUUID();
    const replied = JSON.parse((await tool(second.key, 'message_reply', { id: sent.id, text: 'back again', newId: replyId })).text) as { id: string; state: string; wakes: boolean };
    expect(replied).toEqual({ id: replyId, state: 'pending', wakes: true });
    const row = db.prepare('SELECT reply_to, thread_id FROM conversation_messages WHERE id = ?').get(replyId) as { reply_to: string; thread_id: string };
    expect(row).toEqual({ reply_to: sent.id, thread_id: sent.id });
    expect(await tool(first.key, 'message_send', { to: 'W-99999', text: 'nowhere' })).toMatchObject({ isError: true, text: expect.stringContaining('conversation_not_found') });
    expect(await tool(first.key, 'message_send', { to: '587', text: 'bad number' })).toMatchObject({ isError: true, text: expect.stringContaining('invalid_input') });
    expect(logged.join('\n')).not.toContain('hello from the first');
  });
});

describe('where the key is not', () => {
  it('in no file of the data folder, no row, no log line and no audit entry', async () => {
    const { key } = await running();
    const secret = key.split('.')[3]!;
    await statusOf(key);
    await app.inject({ method: 'GET', url: '/api/projects', headers: { authorization: `Bearer ${key}` } }); // audited as refused
    const audit = db.prepare('SELECT * FROM audit_log').all();
    expect(JSON.stringify(audit)).toContain('"session"');
    // A proposal that carries the key is refused, and the answer does not repeat it.
    const refused = await tool(key, 'wiki_propose', newPage('Leak', `the key is ${key}`));
    expect(refused.isError).toBe(true);
    expect(refused.text).not.toContain(secret);
    expect(logged.join('\n')).toContain('/api/mcp');
    expect(logged.join('\n')).not.toContain(secret);
    expect(JSON.stringify(audit)).not.toContain(secret);
    db.pragma('wal_checkpoint(TRUNCATE)');
    const files = fs.readdirSync(fixture.dataDir, { recursive: true, encoding: 'utf8' })
      .map((entry) => path.join(fixture.dataDir, entry))
      .filter((file) => fs.statSync(file).isFile());
    expect(files.length).toBeGreaterThan(3);
    expect(files.filter((file) => fs.readFileSync(file).includes(secret))).toEqual([]);
  });
});

describe('step_report', () => {
  const listed = async (key: string): Promise<string[]> => (
    (await post(key, rpc('tools/list'))).json() as { result: { tools: Array<{ name: string }> } }
  ).result.tools.map((each) => each.name);

  /** A step of a `steps` run that this conversation carries out now. */
  function giveStep(sessionId: number): void {
    const taskId = Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run().lastInsertRowid);
    const runId = Number(db.prepare("INSERT INTO runs (task_id, number, status, engine) VALUES (?, 1, 'running', 'steps')").run(taskId).lastInsertRowid);
    db.prepare("INSERT INTO run_steps (run_id, step_id, attempt, lane, state, session_id, command_id, report_code) VALUES (?, 'a', 1, 0, 'running', ?, ?, 'k')")
      .run(runId, sessionId, (db.prepare('SELECT command_id AS id FROM session_turns WHERE session_id = ?').get(sessionId) as { id: string }).id);
  }

  it('is shown to, and taken from, only a conversation with a step running', async () => {
    const { id, key } = await running();
    expect(await listed(key)).not.toContain('step_report');
    expect(await tool(key, 'step_report', { code: 'k', outcome: 'done', summary: 's' })).toMatchObject({ isError: true, text: expect.stringContaining('step_not_running') });

    giveStep(id);
    expect(await listed(key)).toContain('step_report');
    expect((await tool(key, 'step_report', { code: 'k', outcome: 'done', summary: 'x'.repeat(4001) })).text).toContain('summary is 4001 characters');
    expect((await tool(key, 'step_report', { code: 'k', outcome: 'done', summary: 'did it' })).isError).toBeUndefined();
    expect(db.prepare('SELECT report_turn = command_id AS taken FROM run_steps').get()).toEqual({ taken: 1 });
  });
});
