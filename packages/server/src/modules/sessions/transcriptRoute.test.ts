// The text of a conversation is read where the conversation is: its server and its configuration folder, from the ledger.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import transcriptRoutes from '../../agent/transcriptRoutes';
import { openDatabase } from '../../shared/db/Database';
import { evaluateRouteAuth } from '../../shared/auth/routeAuth';
import type { Principal } from '../../shared/auth/Principal';
import type { ServerConfig } from '../servers/Server';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import type { AgentTransport } from '../servers/transport/AgentTransport';
import { ClaudeTranscriptSource } from '../transcripts/sources/ClaudeTranscriptSource';
import { LocalTranscriptSource } from '../transcripts/sources/LocalTranscriptSource';
import { claudeReadersByFolder } from '../transcripts/sources/registry';
import { HostTranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import sessionRoutes from './routes';
import type { AdoptWindow } from './AdoptWindow';
import type { SessionHandoff } from './SessionHandoff';
import type { SessionForks } from './SessionForks';
import type { SessionService } from './SessionService';
import { SessionTranscript } from './SessionTranscript';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { SqliteTurnRepository } from './SqliteTurnRepository';

const PRINCIPALS: Record<string, Principal> = { operator: { class: 'operator' }, task7: { class: 'task', id: 7 } };

let root: string;
let db: ReturnType<typeof openDatabase>;
let sessions: SqliteSessionRepository;
let turns: SqliteTurnRepository;
let hub: FastifyInstance;
let agent: FastifyInstance;
let serverType: ServerConfig['type'] | null;
/** How the agent is reached: its real routes, a hub that cannot reach it, or one that is too old for the path asked. */
let reach: 'up' | 'down' | 'old';

const hubDir = () => path.join(root, 'hub');
const agentDir = () => path.join(root, 'agent');
const otherDir = () => path.join(root, 'other');

function line(uuid: string, text: string): string {
  return JSON.stringify({ type: 'user', uuid, timestamp: '2026-01-01T00:00:00Z', cwd: '/work', message: { role: 'user', content: text } }) + '\n';
}

function write(configDir: string, id: string, text: string, uuid: string = randomUUID()): string {
  const folder = path.join(configDir, 'projects', 'p');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${id}.jsonl`);
  fs.appendFileSync(file, line(uuid, text));
  return file;
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-transcript-'));
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  sessions = new SqliteSessionRepository(db);
  turns = new SqliteTurnRepository(db);
  serverType = 'local';
  reach = 'up';

  agent = Fastify();
  await agent.register(transcriptRoutes, {
    readers: [new ClaudeTranscriptSource(path.join(agentDir(), 'projects'))], platform: 'linux', claudeReaderIn: claudeReadersByFolder(),
  });
  const transport = {
    getJson: async (url: string) => {
      if (reach === 'down') throw new AgentUnreachableError('s', 'unreachable');
      if (reach === 'old') return { status: 404, body: { error: 'Not Found' } };
      const response = await agent.inject({ method: 'GET', url });
      return { status: response.statusCode, body: response.json() as unknown };
    },
  } as unknown as AgentTransport;
  const provider = new HostTranscriptSourceProvider(
    [new LocalTranscriptSource(new ClaudeTranscriptSource(path.join(hubDir(), 'projects')))],
    { getAgentTransport: () => transport },
  );
  const transcript = new SessionTranscript({
    sessions, turns, attachmentFolders: { ofSession: () => [] }, transcriptSourceProvider: provider,
    server: (name) => (serverType === null ? null : { name, type: serverType } as ServerConfig),
  });
  hub = Fastify();
  hub.addHook('onRequest', async (request, reply) => {
    request.principal = PRINCIPALS[(request.headers['x-who'] as string | undefined) ?? 'operator'];
    if (!evaluateRouteAuth(request.principal, request).allowed) return reply.status(403).send({ error: 'operator_required' });
  });
  await hub.register(sessionRoutes, { sessionService: {} as SessionService, handoff: {} as SessionHandoff, adoption: {} as AdoptWindow, forks: {} as SessionForks, transcript });
});

afterEach(async () => {
  await hub.close();
  await agent.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function conversation(configDir: string | null = null) {
  return sessions.create({
    taskId: null, projectId: 1, serverName: 's', harness: 'claude', harnessSessionId: randomUUID(), cwd: '/work', configDir, model: null, effort: null, permissionMode: 'bypassPermissions',
  });
}

async function read(id: number, query = '', headers: Record<string, string> = {}) {
  const response = await hub.inject({ method: 'GET', url: `/api/sessions/${id}/transcript${query}`, headers });
  return { status: response.statusCode, body: response.json() };
}

const texts = (body: { entries: { blocks: { text: string }[] }[] }) => body.entries.map((entry) => entry.blocks[0].text);
const EMPTY = { entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false };

describe.skipIf(process.platform === 'win32')('GET /api/sessions/:id/transcript', () => {
  it('reads an agent server\'s conversation there only, the end, what follows and what came before', async () => {
    serverType = 'agent';
    const session = conversation();
    write(hubDir(), session.harnessSessionId, 'from the hub');
    write(agentDir(), session.harnessSessionId, 'from the agent');
    const first = await read(session.id);
    expect([first.status, texts(first.body)]).toEqual([200, ['from the agent']]);
    write(agentDir(), session.harnessSessionId, 'more');
    expect(texts((await read(session.id, `?offset=${first.body.nextOffset}`)).body)).toEqual(['more']);
    expect(texts((await read(session.id, `?before=${first.body.nextOffset}`)).body)).toEqual(['from the agent']);
  });

  it.each(['local', 'agent'] as const)('reads a conversation kept in a named folder (%s server)', async (type) => {
    serverType = type;
    const session = conversation(otherDir());
    write(type === 'local' ? hubDir() : agentDir(), session.harnessSessionId, 'the default folder');
    write(otherDir(), session.harnessSessionId, 'the named folder');
    expect(texts((await read(session.id)).body)).toEqual(['the named folder']);
  });

  it('reads an earlier conversation from the folder it was in, and no other conversation', async () => {
    const session = conversation(otherDir());
    const before = session.harnessSessionId;
    const after = randomUUID();
    expect(sessions.changeConversation(session.id, before, after, null)).toBe(true);
    write(otherDir(), before, 'before /clear');
    write(hubDir(), after, 'after');
    expect(texts((await read(session.id)).body)).toEqual(['after']);
    expect(texts((await read(session.id, `?conversation=${before}`)).body)).toEqual(['before /clear']);
    const other = conversation();
    const refused = await read(session.id, `?conversation=${other.harnessSessionId}`);
    expect([refused.status, refused.body.code]).toEqual([404, 'conversation_not_found']);
  });

  it('shows a notice of another conversation as one', async () => {
    const session = conversation();
    const commandId = randomUUID();
    turns.record({ id: commandId, sessionId: session.id, generation: 0, kind: 'user', body: 'n', turnKind: 'notice' });
    write(hubDir(), session.harnessSessionId, 'n', commandId);
    expect((await read(session.id)).body.entries[0]).toMatchObject({ type: 'system', systemKind: 'peer_message' });
  });

  it.each(['local', 'agent'] as const)('is empty before the first message, and says so once the file was there (%s server)', async (type) => {
    serverType = type;
    const session = conversation();
    expect(await read(session.id)).toEqual({ status: 200, body: EMPTY });
    expect(await read(session.id, '?before=10')).toEqual({ status: 200, body: { entries: [], prevOffset: 0, hasOlder: false } });
    sessions.markSeen(session.id);
    for (const query of ['', '?offset=5', '?before=10']) {
      const gone = await read(session.id, query);
      expect([gone.status, gone.body.code]).toEqual([404, 'conversation_missing']);
    }
  });

  it('says so when a file that was read is gone, however it came to be written', async () => {
    const session = conversation();
    // Written by a CLI, or by a turn that was cut off: nothing marked it.
    const file = write(hubDir(), session.harnessSessionId, 'seen');
    expect((await read(session.id)).status).toBe(200);
    fs.rmSync(file);
    expect((await read(session.id)).body.code).toBe('conversation_missing');
  });

  it('reads a conversation left a second time from the folder it was in that time', async () => {
    const session = conversation();
    const first = session.harnessSessionId;
    const second = randomUUID();
    sessions.changeConversation(session.id, first, second);
    sessions.changeConversation(session.id, second, first, otherDir());
    sessions.changeConversation(session.id, first, randomUUID(), null);
    write(hubDir(), first, 'where it was at first');
    write(otherDir(), first, 'where it was last');
    expect(texts((await read(session.id, `?conversation=${first}`)).body)).toEqual(['where it was last']);
    expect(sessions.conversations(session.id).map((c) => c.harnessSessionId).sort()).toEqual([first, second].sort());
  });

  it('answers from the shorter file\'s end when the asked place is past it', async () => {
    const session = conversation();
    const file = write(hubDir(), session.harnessSessionId, 'short');
    const answer = await read(session.id, '?offset=100000');
    expect(answer.body).toMatchObject({ entries: [], nextOffset: fs.statSync(file).size });
  });

  it('says why the server\'s files cannot be read', async () => {
    serverType = 'agent';
    const session = conversation();
    reach = 'down';
    expect(await read(session.id)).toEqual({ status: 503, body: { error: 'agent_unreachable' } });
    reach = 'old';
    expect(await read(session.id)).toEqual({ status: 501, body: { error: 'agent_outdated' } });
    serverType = 'ssh' as ServerConfig['type'];
    expect((await read(session.id)).body.code).toBe('unsupported_server');
    serverType = null;
    expect((await read(session.id)).status).toBe(501);
  });

  it('says agent_outdated, not the default folder\'s text, for a named folder on an agent without the route', async () => {
    serverType = 'agent';
    const session = conversation(otherDir());
    write(agentDir(), session.harnessSessionId, 'the default folder');
    reach = 'old';
    expect(await read(session.id)).toEqual({ status: 501, body: { error: 'agent_outdated' } });
  });

  it('refuses a task token, a conversation that is not there, and both ways of paging at once', async () => {
    const session = conversation();
    expect((await read(session.id, '', { 'x-who': 'task7' })).status).toBe(403);
    expect((await read(session.id + 1)).body.code).toBe('session_not_found');
    expect((await read(session.id, '?offset=0&before=1')).status).toBe(400);
    expect((await read(session.id, '?conversation=nope')).status).toBe(400);
    expect((await read(session.id, '?offset=-1')).status).toBe(400);
  });
});
