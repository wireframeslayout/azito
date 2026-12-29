// The list of conversation files is the newest of every folder, up to a limit: what it cuts off is not known to be older.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import transcriptRoutes from '../../agent/transcriptRoutes';
import type { AgentTransport } from '../servers/transport/AgentTransport';
import { ClaudeTranscriptSource } from '../transcripts/sources/ClaudeTranscriptSource';
import { LocalTranscriptSource } from '../transcripts/sources/LocalTranscriptSource';
import { claudeReadersByFolder } from '../transcripts/sources/registry';
import { HostTranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import { unreportedConversation, type UnreportedDeps } from './unreportedConversation';
import type { Session } from './Session';

const session = { id: 1, harness: 'claude', cwd: '/work', cliOpened: true, cliSessionId: 'a', cliConfigDir: '/c', configDir: null, windowId: null, seenConversations: [] } as unknown as Session;

function unreported(files: number, mtimeMs: number): Promise<boolean> {
  const source = {
    agentType: 'claude',
    getSessionMtimeMs: async () => 1000,
    getSessionCreatedMs: async () => mtimeMs,
    listSessions: async () => Array.from({ length: files }, (_, i) => ({ sessionId: `other-${i}`, cwd: '/elsewhere', mtimeMs })),
  };
  const deps = {
    sessions: { knownConversationIds: () => ['a'] },
    windows: { findAll: () => [], findById: () => null },
    transcriptSourceProvider: { forConversation: () => source },
    claudeFolder: async () => ({ folder: '/c' }),
    warn: () => {},
  } as unknown as UnreportedDeps;
  return unreportedConversation(deps)({ name: 'local' } as never, session);
}

describe('unreportedConversation', () => {
  it('cannot tell when the list is full of files newer than the recorded one', async () => {
    await expect(unreported(100, 2000)).resolves.toBe(true);
  });

  it('tells when the list was not cut, or reaches back past the recorded one', async () => {
    await expect(unreported(99, 2000)).resolves.toBe(false);
    await expect(unreported(100, 500)).resolves.toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('unreportedConversation, over the files of a folder', () => {
  const recorded = '11111111-1111-1111-1111-111111111111';
  const moved = '22222222-2222-2222-2222-222222222222';
  const idOf = (n: number) => `33333333-3333-3333-3333-${String(n).padStart(12, '0')}`;
  const before = () => new Date(Date.now() - 60_000);
  let root: string;
  let agent: FastifyInstance;
  let asked: string[];

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'unreported-'));
    asked = [];
    agent = Fastify();
    await agent.register(transcriptRoutes, {
      readers: [new ClaudeTranscriptSource(path.join(root, 'default', 'projects'))], platform: 'linux', claudeReaderIn: claudeReadersByFolder(),
    });
  });
  afterEach(async () => {
    await agent.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function write(folder: string, id: string, at: Date, cwd = '/work', project = 'p'): void {
    const dir = path.join(root, folder, 'projects', project);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.jsonl`);
    fs.writeFileSync(file, `${JSON.stringify({ type: 'user', cwd, timestamp: at.toISOString(), message: { role: 'user', content: 'x' } })}\n`);
    fs.utimesSync(file, at, at);
  }

  /** `folder`: `named` (the CLI said another configuration folder) or `default` (the server's own). */
  function look({ folder = 'named', server = 'agent', old = false }: { folder?: 'named' | 'default'; server?: 'agent' | 'local'; old?: boolean } = {}): Promise<boolean> {
    const transport = {
      getJson: async (url: string) => {
        asked.push(url);
        if (old) return { status: 404, body: { error: 'Not Found' } };
        const response = await agent.inject({ method: 'GET', url });
        return { status: response.statusCode, body: response.json() as unknown };
      },
    } as unknown as AgentTransport;
    const local = new LocalTranscriptSource(new ClaudeTranscriptSource(path.join(root, 'default', 'projects')));
    const deps = {
      sessions: { knownConversationIds: () => [recorded] },
      windows: { findAll: () => [], findById: () => null },
      transcriptSourceProvider: new HostTranscriptSourceProvider([local], { getAgentTransport: () => transport }),
      claudeFolder: async () => ({ folder: path.join(root, 'default') }),
      warn: () => {},
    } as unknown as UnreportedDeps;
    const cli = { ...session, cliSessionId: recorded, cliConfigDir: path.join(root, folder) };
    return unreportedConversation(deps)({ name: 's', type: server } as never, cli);
  }

  it('is told by the files of that folder', async () => {
    write('named', recorded, before());
    await expect(look()).resolves.toBe(false);
    // Begun in the CLI after the recorded one was last written (its birth time is now).
    write('named', moved, new Date());
    await expect(look()).resolves.toBe(true);
  });

  it.each([
    [99, 'named', false], [100, 'named', true], [250, 'named', true],
    [99, 'default', false], [100, 'default', true], [250, 'default', true],
  ] as const)('with %i newer conversations elsewhere (%s folder) cannot be told once the agent cuts its list', async (count, folder, told) => {
    write(folder, recorded, before());
    for (let n = 0; n < count; n += 1) write(folder, idOf(n), new Date(), '/elsewhere');
    await expect(look({ folder })).resolves.toBe(told);
  });

  it.each([
    ['default', 'agent'], ['named', 'agent'], ['default', 'local'],
  ] as const)('finds a newer conversation in a project folder that is a link (%s folder, %s server)', async (folder, server) => {
    write(folder, recorded, before());
    write('kept', moved, new Date());
    fs.symlinkSync(path.join(root, 'kept', 'projects', 'p'), path.join(root, folder, 'projects', 'linked'));
    await expect(look({ folder, server })).resolves.toBe(true);
  });

  it.each(['named', 'default'] as const)('is not stopped by a file that is not a conversation\'s (%s folder)', async (folder) => {
    write(folder, recorded, before());
    write(folder, 'notes', new Date(), '/elsewhere');
    await expect(look({ folder })).resolves.toBe(false);
  });

  it('asks the agent for the list once, not once more for each candidate', async () => {
    // The recorded one was written after all of them were begun: each is looked at, and none is newer.
    write('named', recorded, new Date(Date.now() + 60_000));
    for (let n = 0; n < 5; n += 1) write('named', idOf(n), new Date(Date.now() + 120_000));
    await expect(look()).resolves.toBe(false);
    expect(asked.map((url) => url.split('?')[0].split('/').at(-1))).toEqual(['meta-in', 'sessions-in']);
  });

  it('cannot be told by an agent without the routes', async () => {
    await expect(look({ old: true })).resolves.toBe(true);
  });
});
