import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fs from 'fs';
import os from 'os';
import path from 'path';
import transcriptRoutes from './transcriptRoutes';
import { agentAuthHook } from './authHook';
import { createTokenVerifier } from '../modules/servers/auth/tokenAuth';
import { ClaudeTranscriptSource } from '../modules/transcripts/sources/ClaudeTranscriptSource';
import { CodexTranscriptSource } from '../modules/transcripts/sources/CodexTranscriptSource';
import { claudeReadersByFolder } from '../modules/transcripts/sources/registry';

const TOKEN = 'agent-test-token';
const AUTH = { authorization: `Bearer ${TOKEN}` };
const SID = '11111111-1111-1111-1111-111111111111';

function userLine(uuid: string, text: string): string {
  return JSON.stringify({ type: 'user', uuid, timestamp: '2026-01-01T00:00:00Z', cwd: '/work/proj', message: { role: 'user', content: text } }) + '\n';
}

describe('agent transcript routes', () => {
  let root: string;
  let secretFile: string;
  let sessionFile: string;
  let app: FastifyInstance;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-transcripts-'));
    const projects = path.join(root, 'claude', 'projects');
    fs.mkdirSync(path.join(projects, 'proj-a'), { recursive: true });
    sessionFile = path.join(projects, 'proj-a', `${SID}.jsonl`);
    fs.writeFileSync(sessionFile, userLine('u1', 'hello from the agent host'));
    // A file outside the agent session directories that must stay unreachable.
    secretFile = path.join(root, 'secret.jsonl');
    fs.writeFileSync(secretFile, userLine('s1', 'top secret'));

    app = Fastify();
    app.addHook('onRequest', agentAuthHook(createTokenVerifier(TOKEN)));
    await app.register(transcriptRoutes, {
      readers: [new ClaudeTranscriptSource(projects), new CodexTranscriptSource(path.join(root, 'codex', 'sessions'))],
      platform: 'linux',
      claudeReaderIn: claudeReadersByFolder(),
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  describe('a conversation in a named configuration folder', () => {
    const other = () => path.join(root, 'other-claude');
    const url = (leaf: 'entries-in' | 'exists-in' | 'meta-in', configDir = other(), id = SID, extra = '') => (
      `/api/transcripts/claude/sessions/${id}/${leaf}?configDir=${encodeURIComponent(configDir)}${extra}`
    );
    const get = (target: string, headers: Record<string, string> = AUTH) => app.inject({ method: 'GET', url: target, headers });
    const write = (text: string) => {
      fs.mkdirSync(path.join(other(), 'projects', 'p'), { recursive: true });
      fs.writeFileSync(path.join(other(), 'projects', 'p', `${SID}.jsonl`), userLine('o1', text));
    };

    it.skipIf(process.platform === 'win32')('is read from that folder, forwards and backwards', async () => {
      write('from the other folder');
      expect((await get(url('exists-in'))).json()).toEqual({ exists: true });
      const read = (await get(url('entries-in'))).json();
      expect(read.entries[0].blocks).toEqual([{ kind: 'text', text: 'from the other folder' }]);
      expect((await get(url('entries-in', other(), SID, `&offset=${read.nextOffset}`))).json().entries).toEqual([]);
      expect((await get(url('entries-in', other(), SID, `&before=${read.nextOffset}`))).json().entries).toHaveLength(1);
    });

    it.skipIf(process.platform === 'win32')('answers session_not_found for no folder and no file', async () => {
      for (const leaf of ['entries-in', 'exists-in'] as const) {
        const noFolder = await get(url(leaf, path.join(root, 'nowhere')));
        expect([noFolder.statusCode, noFolder.json()]).toEqual([404, { error: 'session_not_found' }]);
        fs.mkdirSync(other(), { recursive: true });
        const noFile = await get(url(leaf));
        expect([noFile.statusCode, noFile.json()]).toEqual([404, { error: 'session_not_found' }]);
      }
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says that the files may not be read, which is not "not there"', async () => {
      write('x');
      const projects = path.join(other(), 'projects');
      const file = path.join(projects, 'p', `${SID}.jsonl`);
      for (const [target, mode, leaf] of [[projects, 0o000, 'exists-in'], [projects, 0o000, 'entries-in'], [file, 0o000, 'entries-in']] as const) {
        const before = fs.statSync(target).mode;
        fs.chmodSync(target, mode);
        try {
          const response = await get(url(leaf));
          expect([response.statusCode, response.json()]).toEqual([403, { error: 'transcript_unreadable' }]);
        } finally { fs.chmodSync(target, before); }
      }
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('is not kept from being read by another project folder that may not be read', async () => {
      write('readable');
      // Listed before and after the conversation's own.
      for (const name of ['a-closed', 'z-closed']) fs.mkdirSync(path.join(other(), 'projects', name), { mode: 0o000 });
      try {
        expect((await get(url('exists-in'))).statusCode).toBe(200);
        expect((await get(url('entries-in'))).json().entries).toHaveLength(1);
        expect((await get(url('meta-in'))).json()).toMatchObject({ cwd: '/work/proj' });
        // Nowhere else to be found: whether it is in the closed one cannot be told.
        const unknown = await get(url('entries-in', other(), '22222222-2222-2222-2222-222222222222'));
        expect([unknown.statusCode, unknown.json()]).toEqual([403, { error: 'transcript_unreadable' }]);
      } finally {
        for (const name of ['a-closed', 'z-closed']) fs.chmodSync(path.join(other(), 'projects', name), 0o700);
      }
    });

    it.skipIf(process.platform === 'win32')('reads a conversation whose project folder is a link, as it says it is there', async () => {
      const kept = path.join(root, 'kept');
      fs.mkdirSync(kept);
      fs.writeFileSync(path.join(kept, `${SID}.jsonl`), userLine('k1', 'behind a link'));
      fs.mkdirSync(path.join(other(), 'projects'), { recursive: true });
      fs.symlinkSync(kept, path.join(other(), 'projects', 'linked'));
      expect((await get(url('exists-in'))).statusCode).toBe(200);
      expect((await get(url('entries-in'))).json().entries[0].blocks).toEqual([{ kind: 'text', text: 'behind a link' }]);
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('lists the folder, and does not call one that may not be read empty', async () => {
      const list = (configDir = other()) => get(`/api/transcripts/claude/sessions-in?configDir=${encodeURIComponent(configDir)}&limit=10`);
      expect((await list()).json()).toEqual({ sessions: [] });
      write('listed');
      expect((await list()).json().sessions).toMatchObject([{ sessionId: SID, cwd: '/work/proj' }]);
      fs.chmodSync(path.join(other(), 'projects'), 0o000);
      try {
        expect((await list()).statusCode).toBe(403);
      } finally { fs.chmodSync(path.join(other(), 'projects'), 0o700); }
      expect((await list('relative')).statusCode).toBe(400);
    });

    it('refuses a folder that is not an absolute path, an id that is not one, and a caller without the token', async () => {
      for (const dir of ['relative/dir', '~/claude', '']) expect((await get(url('entries-in', dir))).statusCode).toBe(400);
      expect((await get(url('entries-in', other(), SID, '&configDir=%2Ftwice'))).statusCode).toBe(400);
      expect((await get(url('entries-in', other(), 'not-an-id'))).statusCode).toBe(400);
      expect((await get(url('entries-in'), {})).statusCode).toBe(401);
    });
  });

  describe('exists (#542)', () => {
    const url = (id: string, agent = 'claude') => `/api/transcripts/${agent}/sessions/${id}/exists`;

    it('answers 200 for a conversation in any project folder, and session_not_found for one that is nowhere', async () => {
      expect((await app.inject({ method: 'GET', url: url(SID), headers: AUTH })).json()).toEqual({ exists: true });
      const missing = await app.inject({ method: 'GET', url: url('22222222-2222-2222-2222-222222222222'), headers: AUTH });
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toEqual({ error: 'session_not_found' });
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('answers 500 with the reason when the logs cannot be read', async () => {
      const projects = path.join(root, 'claude', 'projects');
      fs.chmodSync(projects, 0o000);
      try {
        const res = await app.inject({ method: 'GET', url: url(SID), headers: AUTH });
        expect(res.statusCode).toBe(500);
        expect(res.json()).toMatchObject({ error: 'exists_failed', message: expect.stringContaining('EACCES') });
      } finally {
        fs.chmodSync(projects, 0o700);
      }
    });

    it('answers 400 for an id that is not a UUID', async () => {
      const res = await app.inject({ method: 'GET', url: url('not-a-uuid'), headers: AUTH });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_session_id' });
    });

    it('is not answered for an agent type whose reader cannot tell (codex), and needs the token', async () => {
      expect((await app.inject({ method: 'GET', url: url(SID, 'codex'), headers: AUTH })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: url(SID) })).statusCode).toBe(401);
    });
  });

  describe('authentication', () => {
    const urls = [
      '/api/transcripts/claude/sessions',
      `/api/transcripts/claude/sessions/${SID}/meta`,
      `/api/transcripts/claude/sessions/${SID}/entries`,
      `/api/transcripts/claude/sessions/${SID}/tail`,
    ];

    it.each(urls)('rejects %s without a token', async (url) => {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(401);
      expect(res.body).not.toContain('hello from the agent host');
    });

    it.each(urls)('rejects %s with a wrong token', async (url) => {
      const res = await app.inject({ method: 'GET', url, headers: { authorization: 'Bearer nope' } });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('path restriction', () => {
    it.each([
      encodeURIComponent('../../secret'),
      encodeURIComponent('proj-a/../../../secret'),
      encodeURIComponent('/etc/passwd'),
      '..%2F..%2Fsecret',
      'not-a-uuid',
    ])('does not read anything for session id %s', async (id) => {
      for (const leaf of ['meta', 'entries', 'tail']) {
        const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/sessions/${id}/${leaf}`, headers: AUTH });
        expect(res.statusCode).toBe(404);
        expect(res.body).not.toContain('top secret');
      }
    });

    it('has no endpoint that takes a file path', async () => {
      const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/sessions/x/entries?path=${encodeURIComponent(secretFile)}`, headers: AUTH });
      expect(res.statusCode).toBe(404);
      expect(res.body).not.toContain('top secret');
    });

    it('rejects an unknown agent type', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/transcripts/..%2F..%2Fetc/sessions', headers: AUTH });
      expect(res.statusCode).toBe(404);
    });
  });

  describe('reading', () => {
    it('lists sessions with their creation time', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/transcripts/claude/sessions', headers: AUTH });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { sessions: { sessionId: string; cwd: string | null; createdMs: number | null }[] };
      expect(body.sessions).toHaveLength(1);
      expect(body.sessions[0]).toMatchObject({ sessionId: SID, cwd: '/work/proj' });
      expect(typeof body.sessions[0].createdMs).toBe('number');
    });

    it('returns cwd, mtime and creation time of one session in a single response', async () => {
      const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/sessions/${SID}/meta`, headers: AUTH });
      expect(res.statusCode).toBe(200);
      const meta = res.json() as { cwd: string | null; mtimeMs: number | null; createdMs: number | null };
      expect(meta.cwd).toBe('/work/proj');
      expect(meta.mtimeMs).toBeGreaterThan(0);
    });

    it('answers 404 session_not_found for a well-formed id that does not exist (distinct from a missing route)', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/transcripts/claude/sessions/22222222-2222-2222-2222-222222222222/meta', headers: AUTH });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'session_not_found' });
    });

    it('reads only the appended part when an offset is given', async () => {
      const first = await app.inject({ method: 'GET', url: `/api/transcripts/claude/sessions/${SID}/entries`, headers: AUTH });
      const firstBody = first.json() as { entries: { uuid: string }[]; nextOffset: number };
      expect(firstBody.entries.map((e) => e.uuid)).toEqual(['u1']);

      fs.appendFileSync(sessionFile, userLine('u2', 'appended later'));
      const diff = await app.inject({ method: 'GET', url: `/api/transcripts/claude/sessions/${SID}/entries?offset=${firstBody.nextOffset}`, headers: AUTH });
      const diffBody = diff.json() as { entries: { uuid: string }[] };
      expect(diffBody.entries.map((e) => e.uuid)).toEqual(['u2']);
    });

    it('rejects offset together with before, and invalid numbers', async () => {
      const both = await app.inject({ method: 'GET', url: `/api/transcripts/claude/sessions/${SID}/entries?offset=1&before=1`, headers: AUTH });
      expect(both.statusCode).toBe(400);
      const bad = await app.inject({ method: 'GET', url: `/api/transcripts/claude/sessions/${SID}/entries?offset=-1`, headers: AUTH });
      expect(bad.statusCode).toBe(400);
    });

    it('reports the tail state of a session', async () => {
      const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/sessions/${SID}/tail`, headers: AUTH });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ state: 'in_progress' });
    });

    it('reports the state of the question the hub holds (held), and refuses an ID that is not a tool_use ID', async () => {
      const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/sessions/${SID}/tail?held=toolu_A`, headers: AUTH });
      expect(res.statusCode).toBe(200);
      expect(res.json().askUserQuestions).toMatchObject({ held: 'unknown', truncated: false });
      const bad = await app.inject({ method: 'GET', url: `/api/transcripts/claude/sessions/${SID}/tail?held=${encodeURIComponent('a b/../c')}`, headers: AUTH });
      expect(bad.statusCode).toBe(400);
    });
  });
});

describe('agent-side directory resolution', () => {
  const saved = { claude: process.env.CLAUDE_CONFIG_DIR, codex: process.env.CODEX_HOME };
  let home: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-home-'));
  });

  afterEach(() => {
    if (saved.claude === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved.claude;
    if (saved.codex === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved.codex;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("resolves the session directories from the agent process's own environment (CLAUDE_CONFIG_DIR)", async () => {
    const projects = path.join(home, 'cfg', 'projects', 'p');
    fs.mkdirSync(projects, { recursive: true });
    fs.writeFileSync(path.join(projects, `${SID}.jsonl`), userLine('u1', 'from CLAUDE_CONFIG_DIR'));
    process.env.CLAUDE_CONFIG_DIR = path.join(home, 'cfg');

    const app = Fastify();
    await app.register(transcriptRoutes, { readers: [new ClaudeTranscriptSource()], platform: 'linux', claudeReaderIn: claudeReadersByFolder() });
    const res = await app.inject({ method: 'GET', url: '/api/transcripts/claude/sessions' });
    expect((res.json() as { sessions: { sessionId: string }[] }).sessions.map((s) => s.sessionId)).toEqual([SID]);
    await app.close();
  });
});

describe('agent read budgets', () => {
  const SID_BIG = '33333333-3333-3333-3333-333333333333';
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-budget-'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function uuid(n: number): string {
    return `${String(n).padStart(8, '0')}-0000-0000-0000-000000000000`;
  }

  function sumRequestedBytes(spy: { mock: { calls: unknown[][] } }): number {
    return spy.mock.calls.reduce((sum, call) => sum + (call[3] as number), 0);
  }

  async function appWith(reader: ClaudeTranscriptSource | CodexTranscriptSource): Promise<FastifyInstance> {
    const app = Fastify();
    await app.register(transcriptRoutes, { readers: [reader], platform: 'linux', claudeReaderIn: claudeReadersByFolder() });
    return app;
  }

  it('reads at most four windows for a before-read even when the previous line is far larger than the window', async () => {
    const projects = path.join(root, 'projects');
    fs.mkdirSync(path.join(projects, 'p'), { recursive: true });
    const small = userLine('s1', 'small');
    const huge = userLine('huge', 'x'.repeat(40 * 1024));
    fs.writeFileSync(path.join(projects, 'p', `${SID_BIG}.jsonl`), small + huge + userLine('tail', 'tail'));
    const before = Buffer.byteLength(small) + Buffer.byteLength(huge);
    const WINDOW = 1024;
    const reader = new ClaudeTranscriptSource(projects, { incrementalReadMaxBytes: WINDOW });
    const app = await appWith(reader);

    const spy = vi.spyOn(fs, 'readSync');
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/sessions/${SID_BIG}/entries?before=${before}` });
    const viaAgent = sumRequestedBytes(spy);
    expect(res.statusCode).toBe(200);
    // The windows are skipped as unreadable but paging can continue (hasOlder), instead of expanding up to 8 windows.
    expect(res.json()).toMatchObject({ entries: [], hasOlder: true });
    expect(viaAgent).toBeLessThanOrEqual(4 * WINDOW);

    spy.mockClear();
    reader.readSessionBefore(SID_BIG, before);
    expect(sumRequestedBytes(spy)).toBeGreaterThan(viaAgent);
    await app.close();
  });

  it('reads at most two windows (the newline probe and the read itself) for an ordinary before-read', async () => {
    const projects = path.join(root, 'projects');
    fs.mkdirSync(path.join(projects, 'p'), { recursive: true });
    const lines = Array.from({ length: 100 }, (_, i) => userLine(`l${i}`, 'y'.repeat(300))).join('');
    fs.writeFileSync(path.join(projects, 'p', `${SID_BIG}.jsonl`), lines);
    const WINDOW = 4096;
    const app = await appWith(new ClaudeTranscriptSource(projects, { incrementalReadMaxBytes: WINDOW }));

    const spy = vi.spyOn(fs, 'readSync');
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/sessions/${SID_BIG}/entries?before=${Buffer.byteLength(lines)}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().entries.length).toBeGreaterThan(0);
    expect(sumRequestedBytes(spy)).toBeLessThanOrEqual(2 * WINDOW);
    await app.close();
  });

  it('returns the reader\'s default number of sessions when no limit is given, and never more than the cap', async () => {
    const projects = path.join(root, 'projects');
    fs.mkdirSync(path.join(projects, 'p'), { recursive: true });
    for (let i = 1; i <= 130; i++) fs.writeFileSync(path.join(projects, 'p', `${uuid(i)}.jsonl`), userLine(`u${i}`, 'hi'));
    const app = await appWith(new ClaudeTranscriptSource(projects));

    const def = await app.inject({ method: 'GET', url: '/api/transcripts/claude/sessions' });
    expect((def.json() as { sessions: unknown[] }).sessions).toHaveLength(50);
    const big = await app.inject({ method: 'GET', url: '/api/transcripts/claude/sessions?limit=500' });
    expect((big.json() as { sessions: unknown[] }).sessions).toHaveLength(100);
    await app.close();
  });

  it('metadata=1 lists without building previews and reads far less of each file than the preview listing', async () => {
    const sessions = path.join(root, 'sessions', '2026', '01', '01');
    fs.mkdirSync(sessions, { recursive: true });
    const meta = JSON.stringify({ type: 'session_meta', payload: { id: SID, cwd: '/work/proj' } }) + '\n';
    // The first user message (the preview) only appears after a large amount of other records.
    const filler = JSON.stringify({ type: 'turn_context', payload: { pad: 'y'.repeat(200 * 1024) } }) + '\n';
    const user = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'late preview' }] } }) + '\n';
    fs.writeFileSync(path.join(sessions, `rollout-2026-01-01T00-00-00-${SID}.jsonl`), meta + filler + user);
    const app = await appWith(new CodexTranscriptSource(path.join(root, 'sessions')));

    const spy = vi.spyOn(fs, 'readSync');
    const full = await app.inject({ method: 'GET', url: '/api/transcripts/codex/sessions' });
    const fullBytes = sumRequestedBytes(spy);
    spy.mockClear();
    const light = await app.inject({ method: 'GET', url: '/api/transcripts/codex/sessions?metadata=1' });
    const lightBytes = sumRequestedBytes(spy);

    const lightSession = (light.json() as { sessions: { cwd: string | null; preview: string }[] }).sessions[0];
    expect(lightSession).toMatchObject({ cwd: '/work/proj', preview: '' });
    expect((full.json() as { sessions: { preview: string }[] }).sessions[0].preview).toBe('late preview');
    expect(lightBytes).toBeLessThan(fullBytes);
    await app.close();
  });
});
