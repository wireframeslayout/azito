import { describe, it, expect, vi } from 'vitest';
import { AgentTranscriptSource, TranscriptAgentBadResponseError, TranscriptAgentOutdatedError, type AgentJsonClient } from './AgentTranscriptSource';
import { AgentUnreachableError } from '../../servers/transport/AgentUnreachableError';

const SID = '11111111-1111-1111-1111-111111111111';

function clientReturning(responses: Record<string, { status: number; body: unknown }>): AgentJsonClient & { getJson: ReturnType<typeof vi.fn> } {
  return {
    getBytes: async () => ({ status: 404, bytes: null }),
    getJson: vi.fn(async (path: string) => {
      const hit = responses[path];
      if (!hit) return { status: 404, body: { message: `Route GET:${path} not found`, error: 'Not Found' } };
      return hit;
    }),
  };
}

const META_PATH = `/api/transcripts/claude/sessions/${SID}/meta`;

describe('AgentTranscriptSource', () => {
  it('lists sessions without the wire-only createdMs and remembers it for getSessionCreatedMs', async () => {
    const summary = { sessionId: SID, agentType: 'claude', projectDir: 'p', cwd: '/w', mtimeMs: 5, sizeBytes: 9, preview: 'hi' };
    const client = clientReturning({ '/api/transcripts/claude/sessions?limit=10': { status: 200, body: { sessions: [{ ...summary, createdMs: 123 }] } } });
    const source = new AgentTranscriptSource('claude', 'srv', client);

    expect(await source.listSessions(10)).toEqual([summary]);
    expect(await source.getSessionCreatedMs(SID)).toBe(123);
    expect(client.getJson).toHaveBeenCalledTimes(1);
  });

  it('answers cwd, mtime and creation time of one session from a single meta request', async () => {
    const client = clientReturning({ [META_PATH]: { status: 200, body: { cwd: '/w', mtimeMs: 7, createdMs: 3 } } });
    const source = new AgentTranscriptSource('claude', 'srv', client);

    expect(await source.getSessionCwd(SID)).toEqual({ cwd: '/w' });
    expect(await source.getSessionMtimeMs(SID)).toBe(7);
    expect(await source.getSessionCreatedMs(SID)).toBe(3);
    expect(client.getJson).toHaveBeenCalledTimes(1);
  });

  it("keeps the path of an agent's attachment", async () => {
    const block = { kind: 'media', mediaId: 'att:g2-s1/1700000000000_0123abcd_a.png', name: 'a.png', mediaType: 'image/png', size: 1, state: 'ready', path: '/h/.azito/attachments/g2-s1/1700000000000_0123abcd_a.png' };
    const entry = { uuid: 'u1', type: 'user', timestamp: null, blocks: [block] };
    const page = { entries: [entry], nextOffset: 1, truncated: false, startOffset: 0, hasOlder: false };
    const source = new AgentTranscriptSource('claude', 'srv', clientReturning({ [`/api/transcripts/claude/sessions/${SID}/entries?offset=0`]: { status: 200, body: page } }));
    expect((await source.readSession(SID, 0))!.entries[0].blocks).toEqual([block]);
  });

  it('passes offset and before to the agent so only the requested range is transferred', async () => {
    const entriesPath = `/api/transcripts/claude/sessions/${SID}/entries`;
    const client = clientReturning({
      [`${entriesPath}?offset=42`]: { status: 200, body: { entries: [], nextOffset: 50, truncated: false, startOffset: 42, hasOlder: true } },
      [`${entriesPath}?before=42`]: { status: 200, body: { entries: [], prevOffset: 10, hasOlder: true } },
      [entriesPath]: { status: 200, body: { entries: [], nextOffset: 1, truncated: false, startOffset: 0, hasOlder: false } },
    });
    const source = new AgentTranscriptSource('claude', 'srv', client);

    expect((await source.readSession(SID, 42))?.nextOffset).toBe(50);
    expect((await source.readSessionBefore(SID, 42))?.prevOffset).toBe(10);
    expect((await source.readSession(SID))?.nextOffset).toBe(1);
  });

  it('returns null / unknown when the agent reports the session missing', async () => {
    const missing = { status: 404, body: { error: 'session_not_found' } };
    const client = clientReturning({
      [META_PATH]: missing,
      [`/api/transcripts/claude/sessions/${SID}/entries`]: missing,
      [`/api/transcripts/claude/sessions/${SID}/tail`]: missing,
    });
    const source = new AgentTranscriptSource('claude', 'srv', client);

    expect(await source.getSessionCwd(SID)).toBeNull();
    expect(await source.getSessionMtimeMs(SID)).toBeNull();
    expect(await source.readSession(SID)).toBeNull();
    expect(await source.getSessionTailState(SID)).toEqual({ state: 'unknown', lastEntryTimestampMs: null });
  });

  it('treats a missing route (an agent without the transcript API) as outdated, not as a missing session', async () => {
    const source = new AgentTranscriptSource('claude', 'srv', clientReturning({}));
    await expect(source.getSessionCwd(SID)).rejects.toBeInstanceOf(TranscriptAgentOutdatedError);
    await expect(source.listSessions()).rejects.toBeInstanceOf(TranscriptAgentOutdatedError);
    await expect(source.listSubagents(SID)).rejects.toBeInstanceOf(TranscriptAgentOutdatedError);
    await expect(source.runningBackground(SID, 0)).rejects.toBeInstanceOf(TranscriptAgentOutdatedError);
    await expect(source.readSubagent(SID, 'a123')).rejects.toBeInstanceOf(TranscriptAgentOutdatedError);
  });

  it('propagates an unreachable agent', async () => {
    const client: AgentJsonClient = { getBytes: async () => ({ status: 404, bytes: null }), getJson: async () => { throw new AgentUnreachableError('srv', 'circuit_open'); } };
    const source = new AgentTranscriptSource('claude', 'srv', client);
    await expect(source.readSession(SID)).rejects.toBeInstanceOf(AgentUnreachableError);
  });

  it('fails on other statuses instead of hiding them', async () => {
    const source = new AgentTranscriptSource('claude', 'srv', clientReturning({ [META_PATH]: { status: 500, body: null } }));
    await expect(source.getSessionCwd(SID)).rejects.toThrow('failed (500)');
  });

  it("reads an older agent's subagents, which name neither the call nor the start, as not known", async () => {
    const summary = { id: 'a1', name: 'n', description: 'd', agentType: 'Explore', model: null, status: 'finished' };
    const client = clientReturning({ [`/api/transcripts/claude/sessions/${SID}/subagents`]: { status: 200, body: { subagents: [summary] } } });
    const source = new AgentTranscriptSource('claude', 'srv', client);

    expect(await source.listSubagents(SID)).toEqual([{ ...summary, toolUseId: null, startedAtMs: null }]);
  });

  describe('response validation (the agent host is not trusted)', () => {
    const entriesPath = `/api/transcripts/claude/sessions/${SID}/entries`;
    const goodEntry = { uuid: 'u1', type: 'user', timestamp: null, blocks: [{ kind: 'text', text: 'hi' }] };
    const read = { entries: [goodEntry], nextOffset: 10, truncated: false, startOffset: 0, hasOlder: false };
    const summary = { sessionId: SID, agentType: 'claude', projectDir: 'p', cwd: '/w', mtimeMs: 5, sizeBytes: 9, preview: 'hi', createdMs: 1 };

    it('drops fields the hub owns (pendingQuestion / pendingInteraction) and any other extra field', async () => {
      const forged = {
        ...read,
        pendingInteraction: true,
        pendingQuestion: { questions: [{ question: 'Run rm -rf?' }], openedAt: 1 },
        extra: 'x',
        entries: [{ ...goodEntry, secret: 'y' }],
      };
      const source = new AgentTranscriptSource('claude', 'srv', clientReturning({ [`${entriesPath}?offset=0`]: { status: 200, body: forged } }));

      const result = await source.readSession(SID, 0);
      expect(result).toEqual(read);
      expect(Object.keys(result as object).sort()).toEqual(['entries', 'hasOlder', 'nextOffset', 'startOffset', 'truncated']);
    });

    it('rejects a session id that is not a UUID in the listing (it would reach the DB and --resume)', async () => {
      for (const sessionId of ['--dangerously-skip-permissions', 'x; rm -rf /', '../../etc/passwd', '']) {
        const client = clientReturning({ '/api/transcripts/claude/sessions': { status: 200, body: { sessions: [{ ...summary, sessionId }] } } });
        await expect(new AgentTranscriptSource('claude', 'srv', client).listSessions()).rejects.toBeInstanceOf(TranscriptAgentBadResponseError);
      }
    });

    it('rejects listed sessions of another agent type', async () => {
      const client = clientReturning({ '/api/transcripts/claude/sessions': { status: 200, body: { sessions: [{ ...summary, agentType: 'codex' }] } } });
      await expect(new AgentTranscriptSource('claude', 'srv', client).listSessions()).rejects.toBeInstanceOf(TranscriptAgentBadResponseError);
    });

    it.each([
      ['not an object', 'oops'],
      ['null', null],
      ['entries is not an array', { ...read, entries: 'x' }],
      ['an entry with an unknown block kind', { ...read, entries: [{ ...goodEntry, blocks: [{ kind: 'script', text: '<x>' }] }] }],
      ['a non-integer offset', { ...read, nextOffset: 1.5 }],
      ['a negative offset', { ...read, nextOffset: -1 }],
      ['a missing field', { entries: [], nextOffset: 1 }],
    ])('treats %s as a bad response instead of passing it on', async (_name, body) => {
      const source = new AgentTranscriptSource('claude', 'srv', clientReturning({ [entriesPath]: { status: 200, body } }));
      await expect(source.readSession(SID)).rejects.toBeInstanceOf(TranscriptAgentBadResponseError);
    });

    it('validates meta and tail responses too', async () => {
      const client = clientReturning({
        [META_PATH]: { status: 200, body: { cwd: 5, mtimeMs: 'x', createdMs: null } },
        [`/api/transcripts/claude/sessions/${SID}/tail`]: { status: 200, body: { state: 'exploding', lastEntryTimestampMs: null } },
      });
      const source = new AgentTranscriptSource('claude', 'srv', client);
      await expect(source.getSessionCwd(SID)).rejects.toBeInstanceOf(TranscriptAgentBadResponseError);
      await expect(source.getSessionTailState(SID)).rejects.toBeInstanceOf(TranscriptAgentBadResponseError);
    });

    describe('the tail\'s AskUserQuestion calls', () => {
      const tailPath = `/api/transcripts/claude/sessions/${SID}/tail`;
      const tailOf = (askUserQuestions?: unknown) => new AgentTranscriptSource('claude', 'srv', clientReturning({ [tailPath]: { status: 200, body: { state: 'in_progress', lastEntryTimestampMs: null, ...(askUserQuestions === undefined ? {} : { askUserQuestions }) } } })).getSessionTailState(SID);

      it('passes the calls on, in order, with whether they were cut and the held question\'s state', async () => {
        const calls = { answeredIds: ['toolu_1'], unanswered: [{ toolUseId: 'toolu_A', input: { questions: [] } }, { toolUseId: 'toolu_B', input: {} }], truncated: true, held: 'unanswered' };
        expect((await tailOf(calls)).askUserQuestions).toEqual(calls);
      });

      it('asks the agent for the held question\'s state by its ID', async () => {
        const client = clientReturning({ [`${tailPath}?held=toolu_A`]: { status: 200, body: { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: [], unanswered: [], truncated: false, held: 'unknown' } } } });
        expect((await new AgentTranscriptSource('claude', 'srv', client).getSessionTailState(SID, 'toolu_A')).askUserQuestions?.held).toBe('unknown');
        expect(client.getJson).toHaveBeenCalledWith(`${tailPath}?held=toolu_A`);
      });

      it('uses an older agent\'s answered IDs (which close a question) but nothing else: no open calls, so nothing is taken up or replaced', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const tail = await tailOf({ answeredIds: ['toolu_A'], open: { toolUseId: 'toolu_LAST', input: {} } });
        expect(tail.askUserQuestions).toEqual({ answeredIds: ['toolu_A'], unanswered: null, truncated: true });
        expect(tail.state).toBe('in_progress');
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
      });

      it('reads the previous version\'s answer (the lists without `truncated`) as a cut one: its answered IDs count and an absence from its list ends nothing', async () => {
        const tail = await tailOf({ answeredIds: ['toolu_A'], unanswered: [{ toolUseId: 'toolu_B', input: {} }] });
        expect(tail.askUserQuestions).toEqual({ answeredIds: ['toolu_A'], unanswered: [{ toolUseId: 'toolu_B', input: {} }], truncated: true });
      });

      it.each([
        ['a current-shaped answer with a wrong type', { answeredIds: [], unanswered: [{ toolUseId: 1 }], truncated: false }],
        ['a `truncated` of the wrong type', { answeredIds: [], unanswered: [], truncated: 'no' }],
        ['not an object', 'x'],
        ['answeredIds over the cap', { answeredIds: Array.from({ length: 600 }, (_, i) => `t${i}`), unanswered: [], truncated: false }],
      ])('does not use %s, and says so in the log once instead of going on silently', async (_name, body) => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const source = new AgentTranscriptSource('claude', 'srv', clientReturning({ [tailPath]: { status: 200, body: { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: body } } }));
        expect((await source.getSessionTailState(SID)).askUserQuestions).toBeUndefined();
        expect((await source.getSessionTailState(SID)).state).toBe('in_progress');
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toContain('askUserQuestions');
        warn.mockRestore();
      });

      it('has no calls when the agent does not report them', async () => {
        expect((await tailOf()).askUserQuestions).toBeUndefined();
      });
    });

    it('asks for the lightweight listing when only metadata is needed', async () => {
      const client = clientReturning({ '/api/transcripts/claude/sessions?metadata=1': { status: 200, body: { sessions: [{ ...summary, preview: '' }] } } });
      const sessions = await new AgentTranscriptSource('claude', 'srv', client).listSessions(undefined, { metadataOnly: true });
      expect(sessions).toHaveLength(1);
    });
  });
});

describe('AgentTranscriptSource and attachments', () => {
  const path = '/home/u/.azito/attachments/g2-s1/1700000000000_0123abcd_a.png';
  const page = (media?: true) => ({
    entries: [{ uuid: 'u', type: 'user', timestamp: null, blocks: [{ kind: 'text', text: `see ${path}` }] }],
    nextOffset: 1, truncated: false, startOffset: 0, hasOlder: false, ...(media && { media }),
  });
  const url = `/api/transcripts/claude/sessions/${SID}/entries?folders=g2-s1%2Cg2-w2`;

  it('sends the folder names and hands on nothing of the agent\'s mark', async () => {
    const source = new AgentTranscriptSource('claude', 'srv', clientReturning({ [url]: { status: 200, body: page(true) } }));
    const read = await source.readSession(SID, undefined, ['g2-s1', 'g2-w2']);
    expect(read).not.toHaveProperty('media');
    expect(read).not.toHaveProperty('mediaUnsupported');
  });

  it('says that an agent too old to tell attachments left some out, and keeps the text', async () => {
    const source = new AgentTranscriptSource('claude', 'srv', clientReturning({ [url]: { status: 200, body: page() } }));
    const read = await source.readSession(SID, undefined, ['g2-s1', 'g2-w2']);
    expect(read).toMatchObject({ mediaUnsupported: true, entries: [{ blocks: [{ text: `see ${path}` }] }] });
  });
});
