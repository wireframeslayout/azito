// The list of conversation files is the newest of every folder, up to a limit: what it cuts off is not known to be older.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import transcriptRoutes from '../../agent/transcriptRoutes';
import type { AgentTransport } from '../servers/transport/AgentTransport';
import { ClaudeTranscriptSource } from '../transcripts/sources/ClaudeTranscriptSource';
import { claudeReadersByFolder } from '../transcripts/sources/registry';
import { HostTranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import { unreportedConversation, type UnreportedDeps } from './unreportedConversation';
import type { Session } from './Session';

const session = { id: 1, cwd: '/work', cliOpened: true, cliSessionId: 'a', cliConfigDir: '/c', configDir: null, windowId: null, seenConversations: [] } as unknown as Session;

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
    await expect(unreported(200, 2000)).resolves.toBe(true);
  });

  it('tells when the list was not cut, or reaches back past the recorded one', async () => {
    await expect(unreported(199, 2000)).resolves.toBe(false);
    await expect(unreported(200, 500)).resolves.toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('unreportedConversation of an agent server, in a named folder', () => {
  const recorded = '11111111-1111-1111-1111-111111111111';
  const moved = '22222222-2222-2222-2222-222222222222';
  let root: string;
  let agent: FastifyInstance;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'unreported-'));
    agent = Fastify();
    await agent.register(transcriptRoutes, {
      readers: [new ClaudeTranscriptSource(path.join(root, 'default', 'projects'))], platform: 'linux', claudeReaderIn: claudeReadersByFolder(),
    });
  });
  afterEach(async () => {
    await agent.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function write(id: string, at: Date): void {
    const folder = path.join(root, 'named', 'projects', 'p');
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `${id}.jsonl`);
    fs.writeFileSync(file, `${JSON.stringify({ type: 'user', cwd: '/work', timestamp: at.toISOString(), message: { role: 'user', content: 'x' } })}\n`);
    fs.utimesSync(file, at, at);
  }

  function look(old = false): Promise<boolean> {
    const transport = {
      getJson: async (url: string) => {
        if (old) return { status: 404, body: { error: 'Not Found' } };
        const response = await agent.inject({ method: 'GET', url });
        return { status: response.statusCode, body: response.json() as unknown };
      },
    } as unknown as AgentTransport;
    const deps = {
      sessions: { knownConversationIds: () => [recorded] },
      windows: { findAll: () => [], findById: () => null },
      transcriptSourceProvider: new HostTranscriptSourceProvider([], { getAgentTransport: () => transport }),
      claudeFolder: async () => ({ folder: path.join(root, 'default') }),
      warn: () => {},
    } as unknown as UnreportedDeps;
    const cli = { ...session, cliSessionId: recorded, cliConfigDir: path.join(root, 'named') };
    return unreportedConversation(deps)({ name: 's', type: 'agent' } as never, cli);
  }

  it('is told by the files of that folder', async () => {
    write(recorded, new Date(Date.now() - 60_000));
    await expect(look()).resolves.toBe(false);
    // Begun in the CLI after the recorded one was last written (its birth time is now).
    write(moved, new Date());
    await expect(look()).resolves.toBe(true);
  });

  it('cannot be told by an agent without the routes', async () => {
    await expect(look(true)).resolves.toBe(true);
  });
});

