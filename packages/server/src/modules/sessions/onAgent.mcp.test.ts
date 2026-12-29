// The hub's tools for a conversation on an agent server: the key is in a file only its owner reads (not in the environment or
// on a command line of claude there), it works only while the hub is connected to the runner that holds the conversation,
// and a hub the agent cannot reach means a conversation without the tools, saying so.
import fs from 'fs';
import http from 'http';
import path from 'path';
import { randomUUID } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionKeyFormat } from '../../shared/auth/resolvePrincipal';
import { createConversationTools } from '../mcp/conversationTools';
import { CURRENT_GENERATION } from '../../shared/db/generation/generations';
import { createSecretFileGuard } from '../../shared/os/secretFileGuard';
import { readHubId } from './host/hubId';
import { remoteCliTarget } from './remoteTools';
import { cliToolsFiles } from './terminal/cliTools';
import { SessionKeyService } from '../mcp/SessionKeyService';
import { SqliteSessionKeyRepository } from '../mcp/SqliteSessionKeyRepository';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import {
  createFixture, destroyFixture, fakeLog, networkOf, newConversation, runnerRecord, startHarness, until, type Fixture, type Harness,
} from './testing/sessionHarness';

vi.hoisted(() => { process.env.AZITO_SESSIONS_HOST = 'agent'; });
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let fixture: Fixture;
let hub: Harness;
let keys: SessionKeyService;
let server: http.Server | null = null;
const warnings: string[] = [];

afterEach(async () => {
  hub.close();
  server?.close();
  server = null;
  await destroyFixture(fixture);
});

/** Something that answers as a hub does where the agent looks. */
async function answeringHub(): Promise<{ url: string; host: string }> {
  server = http.createServer((request, response) => response.writeHead(request.url === '/api/health' ? 200 : 404).end('{}'));
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, host: '127.0.0.1' };
}

async function begin(endpoint: { url: string; host: string } | null): Promise<number> {
  fixture = createFixture();
  hub = await startHarness(fixture, {
    publicHubEndpoint: endpoint,
    tools: (db) => {
      const sessions = new SqliteSessionRepository(db);
      keys = new SessionKeyService({
        keys: new SqliteSessionKeyRepository(db), findSession: (id) => sessions.find(id) ?? null, serverExists: () => true,
        holdsRunner: (id) => hub.sessions.holdsRunner(id), isOpening: () => false, now: () => new Date(),
      });
      return createConversationTools(keys, () => { throw new Error('the local address is not for an agent'); });
    },
    warn: (message) => warnings.push(message),
  });
  return newConversation(hub.sessions, fixture);
}

const send = (session: number, text = 'hi') => hub.sessions.service.send(session, { id: randomUUID(), text, kind: 'typed' });
const turns = (session: number) => hub.sessions.service.detail(session).turns;
const done = (session: number) => until(() => turns(session).at(-1)!.state === 'completed', 'the turn');
const started = () => fakeLog(fixture).find((entry) => entry.start)!.start as string[];

describe('the hub\'s tools on an agent server', () => {
  it('are given by a file only the owner reads, and the key is nowhere else', async () => {
    const endpoint = await answeringHub();
    const session = await begin(endpoint);
    await send(session);
    await done(session);
    const args = started();
    const file = args[args.indexOf('--mcp-config') + 1];
    expect(fs.statSync(file).mode & 0o077).toBe(0);
    expect(fs.statSync(path.dirname(file)).mode & 0o077).toBe(0);
    const config = JSON.parse(fs.readFileSync(file, 'utf8')) as { mcpServers: { azito: { url: string; headers: { Authorization: string } } } };
    expect(config.mcpServers.azito.url).toBe(`${endpoint.url}/api/mcp`);
    const header = config.mcpServers.azito.headers.Authorization;
    const key = sessionKeyFormat.parseHeader(header)!;
    expect(keys.authenticate(key.subjectId, key.secret)).toMatchObject({ class: 'session', id: session });
    const { claudePid } = runnerRecord(fixture, session);
    expect(args.join(' ')).not.toContain(key.secret);
    expect(fs.readFileSync(`/proc/${claudePid}/environ`, 'utf8')).not.toContain(key.secret);
    expect(fs.readFileSync(`/proc/${claudePid}/cmdline`, 'utf8')).not.toContain(key.secret);
    expect(warnings.join('\n')).not.toContain(key.secret);
    for (const entry of fs.readdirSync(path.dirname(file), { recursive: true, encoding: 'utf8' })) {
      const other = path.join(path.dirname(file), entry);
      if (other !== file && fs.statSync(other).isFile()) expect(fs.readFileSync(other, 'utf8')).not.toContain(key.secret);
    }
  });

  it('are given to a CLI window there by a file the agent writes, for its owner only', async () => {
    const endpoint = await answeringHub();
    const session = await begin(endpoint);
    const tools = createConversationTools(keys, () => { throw new Error('the local address is not for an agent'); });
    const serverRepo = hub.serverRepo;
    const prepare = cliToolsFiles({
      tools, root: path.join(fixture.root, 'not-used'), dbGeneration: CURRENT_GENERATION, warn: (message) => warnings.push(message),
      guard: createSecretFileGuard(process.platform, process.env),
      host: () => ({ platform: 'linux', env: {} }),
      remote: () => remoteCliTarget({
        transportFactory: hub.transportFactory, server: serverRepo.findByName('local')!, at: endpoint,
        hubId: readHubId(fixture.dataDir), dbGeneration: CURRENT_GENERATION, sessionId: session,
      }),
    });
    const made = (await prepare(hub.sessions.service.detail(session).session as never))!;
    expect(made.configFile).toContain(`g2-${session}`);
    expect(fs.statSync(made.configFile).mode & 0o077).toBe(0);
    const config = JSON.parse(fs.readFileSync(made.configFile, 'utf8')) as { mcpServers: { azito: { url: string; headers: { Authorization: string } } } };
    expect(config.mcpServers.azito.url).toBe(`${endpoint.url}/api/mcp`);
    const key = sessionKeyFormat.parseHeader(config.mcpServers.azito.headers.Authorization)!;
    expect(JSON.stringify({ env: made.env, warnings })).not.toContain(key.secret);
    expect(fs.existsSync(path.join(fixture.root, 'not-used'))).toBe(false);
  });

  it('open only while the hub is connected to the runner', async () => {
    const session = await begin(await answeringHub());
    await send(session, `bg:${path.join(fixture.root, 'never')}`);
    await done(session);
    const args = started();
    const config = JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')) as { mcpServers: { azito: { headers: { Authorization: string } } } };
    const key = sessionKeyFormat.parseHeader(config.mcpServers.azito.headers.Authorization)!;
    const works = () => keys.authenticate(key.subjectId, key.secret) !== null;
    expect(works()).toBe(true);
    networkOf(fixture).cut();
    await until(() => !works(), 'the key to be refused', 45_000);
    networkOf(fixture).restore();
    await until(works, 'the key to work again', 60_000);
  });

  it('go on working when only the answer to the start was lost', async () => {
    const session = await begin(await answeringHub());
    const real = hub.transportFactory.getAgentTransport.bind(hub.transportFactory);
    let lost = false;
    hub.transportFactory.getAgentTransport = (target) => {
      const transport = real(target);
      return Object.assign(Object.create(transport) as typeof transport, {
        runnerCall: async (name: Parameters<typeof transport.runnerCall>[0], body: Parameters<typeof transport.runnerCall>[1]) => {
          const answer = await transport.runnerCall(name, body);
          if (name !== 'launch' || lost) return answer;
          lost = true;
          networkOf(fixture).cut();
          setTimeout(() => networkOf(fixture).restore(), 500);
          return transport.runnerCall(name, body); // fails as a lost link does
        },
      });
    };
    await send(session, `bg:${path.join(fixture.root, 'never')}`);
    await until(() => turns(session).at(-1)!.state === 'completed', 'the turn', 60_000);
    expect(lost).toBe(true);
    expect(fakeLog(fixture).filter((entry) => entry.start)).toHaveLength(1);
    const args = started();
    const config = JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')) as { mcpServers: { azito: { headers: { Authorization: string } } } };
    const key = sessionKeyFormat.parseHeader(config.mcpServers.azito.headers.Authorization)!;
    expect(keys.authenticate(key.subjectId, key.secret)).toMatchObject({ class: 'session', id: session });
  });

  it.each([
    ['hub_unreachable', { url: 'http://127.0.0.1:1', host: '127.0.0.1' }],
    ['hub_address_local', null],
  ])('are left out, and said to be (%s), when the agent cannot reach the hub', async (reason, endpoint) => {
    const session = await begin(endpoint);
    await send(session);
    await done(session);
    expect(started()).not.toContain('--mcp-config');
    expect(turns(session)[0].notices).toContainEqual({ kind: 'tools_unavailable', reason });
  });
});
