// The conversation key and the three wiki tools, with the real parts: a database, a wiki repository, a runner process with a
// fake claude, the auth hook and the route. The key is taken from what that claude was started with.
import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerAuthHook } from '../../app/authHook';
import { AuditLogService } from '../../shared/audit/AuditLogService';
import { SqliteAuditLogRepository } from '../../shared/audit/AuditLogRepository';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { SqliteServerRepository } from '../servers/SqliteServerRepository';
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
let app: FastifyInstance;
let logged: string[];

beforeEach(async () => {
  fixture = createFixture();
  db = openDb(fixture);
  db.prepare("INSERT INTO projects (id, name) VALUES (2, 'q')").run();
  const hostEnv = resolveCurrentHostEnv();
  logged = [];
  const warn = (message: string) => { logged.push(message); };
  wiki = createWikiModule({
    db,
    files: new WikiFiles(path.join(fixture.dataDir, 'wiki')),
    run: wikiGitRunner(hostEnv),
    platform: hostEnv.platform,
    env: process.env,
    projects: { findAll: () => PROJECTS, findById: (id) => PROJECTS.find((p) => p.id === id) ?? null },
    log: { warn },
  });
  await wiki.init();
  mcp = createMcpModule({
    db, wiki, serverRepo: new SqliteServerRepository(db, null), hubUrl: 'http://127.0.0.1:1',
    holdsRunner: (id) => sessions.holdsRunner(id), warn,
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
  await app.register(mcpRoutes, { protocol: mcp.protocol });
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
  await sessions.service.send(id, { id: crypto.randomUUID(), text: 'hello' });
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
  await wiki.changes.apply(OPERATOR, proposalId, { revision: 1 });
}

describe('what a conversation\'s claude is given', () => {
  it('an MCP config without the key, the three tools allowed, and a key that works', async () => {
    const { key } = await running();
    const { start } = starts()[0]!;
    expect(key).toMatch(/^azt\.session\.\d+\.[0-9a-f]{64}$/);
    const config = fs.readFileSync(start[start.indexOf('--mcp-config') + 1]!, 'utf8');
    expect(JSON.parse(config)).toEqual({ mcpServers: { azito: { type: 'http', url: 'http://127.0.0.1:1/api/mcp', headers: { Authorization: 'Bearer ${AZITO_SESSION_TOKEN}' } } } });
    expect(start[start.indexOf('--allowedTools') + 1]).toBe('mcp__azito__wiki_search,mcp__azito__wiki_read,mcp__azito__wiki_propose');
    expect(start.join(' ')).not.toContain(key.split('.')[3]);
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
    expect((await post(key, rpc('initialize', { protocolVersion: '2024-11-05' }))).json().result.protocolVersion).toBe('2025-11-25');
    expect((await post(key, { jsonrpc: '2.0', method: 'notifications/initialized' })).statusCode).toBe(202);
    const tools = (await post(key, rpc('tools/list'))).json().result.tools as Array<{ name: string; inputSchema: { type: string }; _meta: object }>;
    expect(tools.map((t) => [t.name, t.inputSchema.type, t._meta])).toEqual(['wiki_search', 'wiki_read', 'wiki_propose'].map((name) => [name, 'object', { 'anthropic/alwaysLoad': true }]));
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
    await wiki.changes.reject(OPERATOR, first!.id);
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
    await sessions.service.send(id, { id: crypto.randomUUID(), text: 'again' });
    await until(turnsDone(id, 2), 'the second turn');
    const next = starts().at(-1)!.key;
    expect(next).not.toBe(key);
    expect([await statusOf(key), await statusOf(next)]).toEqual([401, 200]);
    await sessions.service.archive(id);
    expect(await statusOf(next)).toBe(401);
  });

  it('the runner was killed: refused at once, before the hub has noted anything', async () => {
    const { key } = await running();
    const { pid } = starts()[0]!;
    const record = JSON.parse(fs.readFileSync(path.join(fixture.dataDir, 'sessions', 'g2-1', '1', 'runner-1.json'), 'utf8')) as { pid: number };
    process.kill(record.pid, 'SIGKILL');
    process.kill(pid, 'SIGKILL');
    await until(() => !sessions.holdsRunner(1), 'the lock to be let go');
    expect(await statusOf(key)).toBe(401);
  });

  it.each([
    ['another owner', 'UPDATE sessions SET generation = generation + 1 WHERE id = ?'],
    ['another runner', 'UPDATE sessions SET runner_instance = runner_instance + 1 WHERE id = ?'],
    ['a stopped conversation', "UPDATE sessions SET problem = 'conversation_conflict' WHERE id = ?"],
    ['a server that is gone', "UPDATE sessions SET server_name = 'gone' WHERE id = ?"],
    ['an expired key', "UPDATE session_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE session_id = ?"],
    ['a revoked key', "UPDATE session_tokens SET revoked_at = '2000-01-01T00:00:00.000Z' WHERE session_id = ?"],
    ['a removed project', 'DELETE FROM projects WHERE id = ?'],
  ])('%s', async (_name, sql) => {
    const { id, key } = await running();
    expect(await statusOf(key)).toBe(200);
    db.prepare(sql).run(id);
    expect(await statusOf(key)).toBe(401);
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
