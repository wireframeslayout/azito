// Who may read which attachment, decided from the hub's records at every read; and how the bytes are sent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import transcriptRoutes from '../../agent/transcriptRoutes';
import { openDatabase } from '../../shared/db/Database';
import { pathRulesOf } from '../../shared/os/hostEnv';
import type { ServerConfig } from '../servers/Server';
import type { AgentTransport } from '../servers/transport/AgentTransport';
import { registerMediaRoutes } from '../files/mediaRoutes';
import { MediaService, type MediaDependencies } from '../files/mediaService';
import { ClaudeTranscriptSource } from '../transcripts/sources/ClaudeTranscriptSource';
import { LocalTranscriptSource } from '../transcripts/sources/LocalTranscriptSource';
import { claudeReadersByFolder } from '../transcripts/sources/registry';
import { HostTranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import { AttachmentFolders } from './attachmentFolders';
import { ConversationMedia } from './ConversationMedia';
import { SqliteSessionRepository, type NewSession } from './SqliteSessionRepository';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8, 1)]);
const NAME = '1700000000000_0123abcd_a.png';

let home: string;
let db: ReturnType<typeof openDatabase>;
let sessions: SqliteSessionRepository;
let folders: AttachmentFolders;
let media: ConversationMedia;
let agent: FastifyInstance;
let serverType: ServerConfig['type'];
/** `old`: an agent with no route for media. */
let reach: 'up' | 'old';

const newSession = (): NewSession => ({
  projectId: 1, taskId: null, serverName: 's', cwd: '/work', harness: 'claude', harnessSessionId: randomUUID(), configDir: null,
  model: null, effort: null, permissionMode: 'bypassPermissions',
});

function attach(folder: string, content: Buffer | string = PNG): string {
  const dir = path.join(home, '.azito', 'attachments', folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, NAME), content);
  return `att:${folder}/${NAME}`;
}

beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-media-')));
  // What `os.homedir()` answers, on POSIX and on Windows.
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  sessions = new SqliteSessionRepository(db);
  folders = new AttachmentFolders(sessions);
  serverType = 'local';
  reach = 'up';
  const reader = new ClaudeTranscriptSource(path.join(home, '.claude', 'projects'));
  agent = Fastify();
  await agent.register(transcriptRoutes, { readers: [reader], platform: pathRulesOf(process.platform), claudeReaderIn: claudeReadersByFolder(), homeDir: home });
  const transport = {
    getBytes: async (url: string) => {
      if (reach === 'old') return { status: 404, bytes: Buffer.from('{"error":"Not Found"}') };
      const response = await agent.inject({ method: 'GET', url });
      return { status: response.statusCode, bytes: response.rawPayload };
    },
  } as unknown as AgentTransport;
  media = new ConversationMedia({
    sessions,
    windowRepo: { findById: (id) => (id === 7 ? { id: 7, serverName: 's' } as never : undefined) },
    serverRepo: { findByName: () => ({ name: 's', type: serverType } as ServerConfig) },
    attachmentFolders: folders,
    sourceProvider: new HostTranscriptSourceProvider([new LocalTranscriptSource(reader)], { getAgentTransport: () => transport }),
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await agent.close();
  db.close();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('AttachmentFolders', () => {
  it('takes in the windows a conversation was open in and what it was forked from, not the other way', () => {
    const source = sessions.create(newSession());
    db.prepare("INSERT INTO windows (id, owner_type, project_id, server_name, tmux_target, label) VALUES (7, 'project', 1, 's', 'a:0', 'w')").run();
    sessions.setWindow(source.id, 7);
    sessions.setOwner(source.id, 'chat', null);
    const fork = sessions.createFork(newSession(), {
      forkedFromSessionId: source.id, requestId: 'r', title: null, schedulesUnknown: false,
      source: { harnessSessionId: source.harnessSessionId, configDir: null, entryUuid: 'e', title: null, number: source.number },
    });

    const own = `g2-s${source.id}`;
    expect(folders.ofSession(source.id)).toEqual([own, 'g2-w7']);
    expect(folders.ofSession(fork.id)).toEqual([`g2-s${fork.id}`, own, 'g2-w7']);
    expect(folders.ofWindow(7)).toEqual(['g2-w7', own]);
    expect(folders.ofWindow(8)).toEqual(['g2-w8']);
  });
});

describe.each(['local', 'agent'] as const)('ConversationMedia on a %s server', (type) => {
  beforeEach(() => { serverType = type; });

  it('reads the attachments of the conversation and of no other', async () => {
    const mine = sessions.create(newSession());
    const other = sessions.create(newSession());
    const mediaId = attach(`g2-s${mine.id}`);
    await expect(media.read({ scope: 'session', id: mine.id, mediaId })).resolves.toEqual({ ok: true, data: PNG, name: 'a.png' });
    await expect(media.read({ scope: 'session', id: other.id, mediaId })).resolves.toEqual({ ok: false, status: 404, error: 'media_gone' });
    await expect(media.read({ scope: 'window', id: 7, mediaId })).resolves.toMatchObject({ ok: false, status: 404 });
    await expect(media.read({ scope: 'window', id: 7, mediaId: attach('g2-w7') })).resolves.toMatchObject({ ok: true });
  });

  it('reads an image of a record only for the conversation that holds it', async () => {
    const mine = sessions.create(newSession());
    const other = sessions.create(newSession());
    const dir = path.join(home, '.claude', 'projects', 'p');
    fs.mkdirSync(dir, { recursive: true });
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } };
    fs.writeFileSync(path.join(dir, `${mine.harnessSessionId}.jsonl`), `${JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: [image] } })}\n`);
    const mediaId = `img:${mine.harnessSessionId}:-:0:u1:0`;
    await expect(media.read({ scope: 'session', id: mine.id, mediaId })).resolves.toMatchObject({ ok: true, data: PNG });
    await expect(media.read({ scope: 'session', id: other.id, mediaId })).resolves.toMatchObject({ ok: false, status: 404 });
  });
});

describe('ConversationMedia of a conversation kept in a named folder of an agent', () => {
  it('reads its images from that folder', async () => {
    serverType = 'agent';
    const configDir = path.join(home, 'named');
    const session = sessions.create({ ...newSession(), configDir });
    const dir = path.join(configDir, 'projects', 'p');
    fs.mkdirSync(dir, { recursive: true });
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } };
    fs.writeFileSync(path.join(dir, `${session.harnessSessionId}.jsonl`), `${JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: [image] } })}\n`);
    await expect(media.read({ scope: 'session', id: session.id, mediaId: `img:${session.harnessSessionId}:-:0:u1:0` })).resolves.toMatchObject({ ok: true, data: PNG });
  });
});

describe('ConversationMedia and an agent that is too old', () => {
  it('says so', async () => {
    serverType = 'agent';
    reach = 'old';
    const session = sessions.create(newSession());
    await expect(media.read({ scope: 'session', id: session.id, mediaId: attach(`g2-s${session.id}`) }))
      .resolves.toEqual({ ok: false, status: 501, error: 'agent_outdated' });
  });
});

describe('the media URL of a conversation', () => {
  it('sends only the four image types as themselves, and nothing that may run', async () => {
    const session = sessions.create(newSession());
    const hub = Fastify();
    const service = new MediaService({ conversationMedia: media, key: Buffer.alloc(32, 1) } as unknown as MediaDependencies);
    hub.addHook('onRequest', async (request) => { request.principal = { class: 'operator' }; });
    registerMediaRoutes(hub, service);
    const fetched = async (mediaId: string) => {
      const issued = await hub.inject({ method: 'GET', url: `/api/sessions/${session.id}/media-url?mediaId=${encodeURIComponent(mediaId)}` });
      const { url } = issued.json() as { url: string };
      expect(url.startsWith('/api/media/')).toBe(true);
      return hub.inject({ method: 'GET', url });
    };

    const png = await fetched(attach(`g2-s${session.id}`));
    expect(png.headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'content-security-policy': 'sandbox' });
    expect(png.headers['content-disposition']).toBeUndefined();
    expect(png.rawPayload).toEqual(PNG);

    const svg = await fetched(attach(`g2-s${session.id}`, '<svg onload="x()"/>'));
    expect(svg.headers['content-type']).toBe('application/octet-stream');
    expect(svg.headers['content-disposition']).toMatch(/^attachment;/);
    expect(svg.headers['content-security-policy']).toBe('sandbox');

    const bad = await hub.inject({ method: 'GET', url: `/api/sessions/${session.id}/media-url?mediaId=nothing` });
    expect(bad.statusCode).toBe(404);
    await hub.close();
  });
});
