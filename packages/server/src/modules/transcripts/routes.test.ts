import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import transcriptsRoutes, { type TranscriptsRouteOptions } from './routes';
import type { TranscriptEntry, TranscriptReader, TranscriptSource } from './sources/TranscriptSource';
import { HostTranscriptSourceProvider, type TranscriptSourceProvider } from './sources/TranscriptSourceProvider';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { TranscriptAgentBadResponseError, TranscriptAgentOutdatedError } from './sources/AgentTranscriptSource';
import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { TranscriptPaneService } from './TranscriptPaneService';
import type { WindowSessionResolver } from './WindowSessionResolver';
import type { WindowInputService } from './WindowInputService';
import type { IWindowRepository, Window } from '../windows/Window';
import type { InteractionMonitor, PendingSnapshot } from '../notifications/InteractionMonitor';
import type { PickerScreen } from '../notifications/pickerScreen';

const SID = '11111111-1111-1111-1111-111111111111';

/** What `InteractionMonitor.getPendingSnapshot` gives for a live signal that carried no content. */
const ticket = () => ({ restore: vi.fn() });
const ANSWER_CONTENT = { toolName: 'AskUserQuestion', questions: [{ question: 'q', multiSelect: false, options: [{ label: 'a' }, { label: 'b' }] }] };
const FINGERPRINT = 'f'.repeat(64);
/** A picker as the pane showed it (what the monitor hands the read route). */
const picker = (overrides: Partial<PickerScreen> = {}): PickerScreen => ({
  header: '選択',
  question: 'q',
  options: [{ number: 1, label: 'a', description: null }, { number: 2, label: 'b', description: 'bee' }],
  shape: 'single_select',
  fingerprint: FINGERPRINT,
  ...overrides,
});
const answerSnapshot = () => snapshot({ openedAt: 3, toolUseId: 'toolu_01ABC', content: ANSWER_CONTENT, screen: picker(), blocker: null });
const snapshot = (overrides: Partial<PendingSnapshot> = {}): PendingSnapshot => ({ generation: 5, openedAt: Date.now(), toolUseId: undefined, content: undefined, contentIssue: undefined, screen: null, blocker: 'screen_unreadable', isAnswerSet: false, paneIndex: null, ...overrides });
const PANE_ID = '%3';
const LOCAL_SERVER = { name: 'local', type: 'local' } as unknown as ServerConfig;
const noAgentTransports = { getAgentTransport: (): never => { throw new Error('no agent transport in this test'); } };

function buildClaudeSource(overrides: Partial<TranscriptReader> = {}): TranscriptSource {
  return {
    agentType: 'claude',
    listSessions: () => [],
    readSession: () => ({ entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false }),
    readSessionBefore: () => ({ entries: [], prevOffset: 0, hasOlder: false }),
    getSessionCwd: () => ({ cwd: null }),
    getSessionTailState: async () => ({ state: 'unknown' as const, lastEntryTimestampMs: null }),
    ...overrides,
  } as unknown as TranscriptSource;
}

function buildCodexSource(overrides: Partial<TranscriptReader> = {}): TranscriptSource {
  return {
    agentType: 'codex',
    listSessions: () => [],
    readSession: () => ({ entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false }),
    readSessionBefore: () => ({ entries: [], prevOffset: 0, hasOlder: false }),
    getSessionCwd: () => ({ cwd: null }),
    getSessionTailState: async () => ({ state: 'unknown' as const, lastEntryTimestampMs: null }),
    ...overrides,
  } as unknown as TranscriptSource;
}

function buildApp(
  sources: TranscriptSource[] = [buildClaudeSource()],
  paneOverrides: Partial<TranscriptPaneService> = {},
  windowOverrides: {
    windowSessionResolver?: Partial<WindowSessionResolver>;
    windowRepo?: Partial<IWindowRepository>;
    windowInputService?: Partial<WindowInputService>;
    interactionMonitor?: Partial<InteractionMonitor>;
  } = {},
  isNotice: (commandId: string) => boolean = () => false,
  composeReferences: TranscriptsRouteOptions['composeReferences'] = (text) => ({ text }),
) {
  const transcriptPaneService = {
    listPaneCandidates: async () => ({ cwd: null, panes: [] }),
    sendInput: async () => 'ok' as const,
    sendSignal: async () => 'ok' as const,
    ...paneOverrides,
  } as unknown as TranscriptPaneService;

  const windowSessionResolver = {
    resolve: async () => ({ resolved: false, reason: 'unsupported_server' as const }),
    ...windowOverrides.windowSessionResolver,
  } as unknown as WindowSessionResolver;

  const windowRepo = {
    findById: (id: number) => ({ id, serverName: LOCAL_SERVER.name }) as unknown as Window,
    ...windowOverrides.windowRepo,
  } as unknown as IWindowRepository;

  const windowInputService = {
    sendInput: async () => 'ok' as const,
    sendSignal: async () => 'ok' as const,
    resolvePaneIndex: async () => 0,
    verifyAnswerScreen: async () => ({ kind: 'ok' as const }),
    sendAnswerKey: async () => 'ok' as const,
    findPickerScreen: async () => ({ kind: 'absent' as const }),
    probeQuestionScreen: async () => ({ kind: 'unknown' as const }),
    ...windowOverrides.windowInputService,
  } as unknown as WindowInputService;

  const interactionMonitor = {
    getPendingSnapshot: () => undefined,
    isAnswerClaimable: () => false,
    claimPendingAnswer: () => null,
    clear: () => {},
    closeQuestion: () => true,
    recordRecoveredQuestion: () => true,
    closeIfPickerSeen: () => 'closed' as const,
    notePickerSeen: () => true,
    applyScreenProbe: () => false,
    ...windowOverrides.interactionMonitor,
  } as unknown as InteractionMonitor;

  const serverRepo = {
    findByName: (name: string) => (name === LOCAL_SERVER.name ? LOCAL_SERVER : undefined),
  } as unknown as IServerRepository;

  const app = Fastify();
  app.register(transcriptsRoutes, { sources, sourceProvider: new HostTranscriptSourceProvider(sources, noAgentTransports), serverRepo, transcriptPaneService, windowSessionResolver, windowInputService, windowRepo, interactionMonitor, isNotice, attachmentFoldersOfWindow: () => [], composeReferences });
  return app;
}

describe('GET /api/transcripts', () => {
  it('merges sessions across sources and sorts by mtime descending', async () => {
    const claude = buildClaudeSource({
      listSessions: () => [
        { sessionId: 'a', agentType: 'claude', projectDir: 'p', cwd: null, mtimeMs: 100, sizeBytes: 1, preview: 'a' },
      ],
    });
    const codex = buildCodexSource({
      listSessions: () => [
        { sessionId: 'b', agentType: 'codex', projectDir: 'p', cwd: null, mtimeMs: 200, sizeBytes: 1, preview: 'b' },
      ],
    });
    const app = buildApp([claude, codex]);
    const res = await app.inject({ method: 'GET', url: '/api/transcripts' });
    expect(res.statusCode).toBe(200);
    expect(res.json().sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(['b', 'a']);
    await app.close();
  });

  it('filters by ?agent=', async () => {
    const claude = buildClaudeSource({
      listSessions: () => [
        { sessionId: 'a', agentType: 'claude', projectDir: 'p', cwd: null, mtimeMs: 100, sizeBytes: 1, preview: 'a' },
      ],
    });
    const codex = buildCodexSource({
      listSessions: () => [
        { sessionId: 'b', agentType: 'codex', projectDir: 'p', cwd: null, mtimeMs: 200, sizeBytes: 1, preview: 'b' },
      ],
    });
    const app = buildApp([claude, codex]);
    const res = await app.inject({ method: 'GET', url: '/api/transcripts?agent=codex' });
    expect(res.statusCode).toBe(200);
    expect(res.json().sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(['b']);
    await app.close();
  });
});

describe('GET /api/transcripts/:agent/:id', () => {
  it('returns 404 for an unknown agent type', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/unknown/${SID}` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('rejects a non-integer offset with 400', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?offset=1.5` });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects a negative offset with 400', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?offset=-1` });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('accepts a valid integer offset', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?offset=42` });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('reads from the matching agent source', async () => {
    let received: { sessionId: string; offset: number | undefined } | null = null;
    const codex = buildCodexSource({
      readSession: (sessionId: string, offset?: number) => {
        received = { sessionId, offset };
        return { entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false };
      },
    });
    const app = buildApp([buildClaudeSource(), codex]);
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/codex/${SID}` });
    expect(res.statusCode).toBe(200);
    expect(received).toEqual({ sessionId: SID, offset: undefined });
    await app.close();
  });

  it('returns the rejection reason for session input', async () => {
    const rejection = { code: 'not_ready', error: 'Agent input is not ready.' };
    const app = buildApp([buildClaudeSource()], { sendInput: async () => rejection });
    const res = await app.inject({ method: 'POST', url: `/api/transcripts/claude/${SID}/input`, payload: { paneId: PANE_ID, text: 'hello' } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual(rejection);
    await app.close();
  });

  it('returns 404 when the session is not found', async () => {
    const app = buildApp([buildClaudeSource({ readSession: () => null })]);
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('rejects a non-integer before with 400', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?before=1.5` });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects a negative before with 400', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?before=-1` });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects specifying both offset and before with 400', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?offset=1&before=1` });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('reads via readSessionBefore when before is given', async () => {
    let received: { sessionId: string; before: number } | null = null;
    const claude = buildClaudeSource({
      readSessionBefore: (sessionId: string, before: number) => {
        received = { sessionId, before };
        return { entries: [], prevOffset: 10, hasOlder: true };
      },
    });
    const app = buildApp([claude]);
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?before=42` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ entries: [], prevOffset: 10, hasOlder: true });
    expect(received).toEqual({ sessionId: SID, before: 42 });
    await app.close();
  });

  it('shows a notice from another conversation as a system peer_message row, looking up only user entries with a uuid', async () => {
    const entries: TranscriptEntry[] = [
      { uuid: 'notice', type: 'user', timestamp: null, blocks: [{ kind: 'text', text: 'from another chat' }] },
      { uuid: 'typed', type: 'user', timestamp: null, blocks: [{ kind: 'text', text: 'typed' }] },
      { uuid: 'assistant', type: 'assistant', timestamp: null, blocks: [{ kind: 'text', text: 'a' }] },
      { uuid: '', type: 'user', timestamp: null, blocks: [] },
    ];
    const seen: string[] = [];
    const claude = buildClaudeSource({
      readSession: () => ({ entries: entries.map((entry) => ({ ...entry, blocks: [...entry.blocks] })), nextOffset: 4, truncated: false, startOffset: 0, hasOlder: false }),
      readSessionBefore: () => ({ entries: entries.map((entry) => ({ ...entry, blocks: [...entry.blocks] })), prevOffset: 0, hasOlder: false }),
    });
    const app = buildApp([claude], {}, {}, (id) => { seen.push(id); return id === 'notice'; });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().entries.map((entry: { uuid: string; type: string; systemKind?: string }) => ({ uuid: entry.uuid, type: entry.type, systemKind: entry.systemKind }))).toEqual([
      { uuid: 'notice', type: 'system', systemKind: 'peer_message' },
      { uuid: 'typed', type: 'user', systemKind: undefined },
      { uuid: 'assistant', type: 'assistant', systemKind: undefined },
      { uuid: '', type: 'user', systemKind: undefined },
    ]);
    expect(seen).toEqual(['notice', 'typed']);
    const before = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?before=5` });
    expect(before.statusCode).toBe(200);
    expect(before.json().entries[0]).toMatchObject({ uuid: 'notice', type: 'system', systemKind: 'peer_message' });
    expect(seen).toEqual(['notice', 'typed', 'notice', 'typed']);
    await app.close();
  });

  it('returns 404 from readSessionBefore when the session is not found', async () => {
    const app = buildApp([buildClaudeSource({ readSessionBefore: () => null })]);
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?before=42` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it.skipIf(process.platform === 'win32')('reads the matching live pane session from its recorded configuration', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-route-'));
    const paneId = '22222222-2222-2222-2222-222222222222';
    const project = path.join(root, 'projects', 'project');
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(project, `${paneId}.jsonl`), JSON.stringify({ type: 'user', uuid: 'u', message: { role: 'user', content: 'pane conversation' } }) + '\n');
    const window = { id: 7, serverName: 'local', agentSessionId: SID, claudeConfigDir: '/different', claudePaneSessions: [{ sessionId: paneId, configDir: root }], paneLayout: null } as unknown as Window;
    const app = buildApp([buildClaudeSource()], {}, { windowRepo: { findById: () => window } });
    try {
      const response = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${paneId}?windowId=7` });
      expect(response.statusCode).toBe(200);
      expect(JSON.stringify(response.json().entries)).toContain('pane conversation');
    } finally {
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a non-positive windowId with 400', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=0` });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('omits pendingInteraction when windowId is not given', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().pendingInteraction).toBeUndefined();
    await app.close();
  });

  it('includes pendingInteraction:true when the monitor is pending AND tailState is in_progress', async () => {
    const claude = buildClaudeSource({ getSessionTailState: async () => ({ state: 'in_progress' as const, lastEntryTimestampMs: null }) });
    const app = buildApp([claude], {}, { interactionMonitor: { getPendingSnapshot: () => snapshot() } });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` });
    expect(res.statusCode).toBe(200);
    expect(res.json().pendingInteraction).toBe(true);
    await app.close();
  });

  it('includes pendingQuestion alongside pendingInteraction when the pending signal carried content', async () => {
    const claude = buildClaudeSource({ getSessionTailState: async () => ({ state: 'in_progress' as const, lastEntryTimestampMs: null }) });
    const openedAt = Date.parse('2026-01-01T00:00:00.000Z');
    const questions = [{ question: 'どれ?', header: '選択', multiSelect: false, options: [{ label: 'はい' }, { label: 'いいえ', description: 'やめる' }] }];
    const app = buildApp([claude], {}, {
      interactionMonitor: { getPendingSnapshot: () => snapshot({ openedAt, toolUseId: 'toolu_01ABC', content: { toolName: 'AskUserQuestion', questions }, screen: picker(), blocker: null }) },
    });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` });
    expect(res.statusCode).toBe(200);
    expect(res.json().pendingInteraction).toBe(true);
    // The card is made from the picker read from the screen (its fingerprint is what an answer carries); the hook's questions are carried beside it.
    expect(res.json().pendingQuestion).toEqual({ questions, screen: { header: '選択', question: 'q', options: picker().options, fingerprint: FINGERPRINT }, openedAt, toolUseId: 'toolu_01ABC', answerable: true });
    await app.close();
  });

  it('reports a question the chat cannot answer by digit as answerable:false, with every question carried', async () => {
    const claude = buildClaudeSource({ getSessionTailState: async () => ({ state: 'in_progress' as const, lastEntryTimestampMs: null }) });
    const questions = [
      { question: 'a?', multiSelect: false, options: [{ label: 'x' }] },
      { question: 'b?', multiSelect: true, options: [{ label: 'y' }, { label: 'z' }] },
    ];
    const app = buildApp([claude], {}, {
      interactionMonitor: { getPendingSnapshot: () => snapshot({ openedAt: 5, content: { toolName: 'AskUserQuestion', questions }, blocker: 'multiple_questions' as const }) },
    });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` });
    expect(res.json().pendingQuestion).toEqual({ questions, openedAt: 5, answerable: false, terminalOnlyReason: 'multiple_questions' });
    await app.close();
  });

  it('reports why the content is missing next to the banner signal', async () => {
    const claude = buildClaudeSource({ getSessionTailState: async () => ({ state: 'in_progress' as const, lastEntryTimestampMs: null }) });
    const app = buildApp([claude], {}, {
      interactionMonitor: { getPendingSnapshot: () => snapshot({ openedAt: 5, contentIssue: 'too_large' as const }) },
    });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` });
    expect(res.json().pendingInteraction).toBe(true);
    expect(res.json().pendingQuestion).toBeUndefined();
    expect(res.json().pendingContentIssue).toBe('too_large');
    await app.close();
  });

  it('makes a question of the picker read from the screen alone when the signal carried no content and no ID (an older hook)', async () => {
    const claude = buildClaudeSource({ getSessionTailState: async () => ({ state: 'in_progress' as const, lastEntryTimestampMs: null }) });
    const app = buildApp([claude], {}, { interactionMonitor: { getPendingSnapshot: () => snapshot({ openedAt: 4, screen: picker(), blocker: null, paneIndex: 1 }) } });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` });
    expect(res.json().pendingQuestion).toEqual({ questions: [], screen: { header: '選択', question: 'q', options: picker().options, fingerprint: FINGERPRINT }, openedAt: 4, answerable: true });
    await app.close();
  });

  it('does not tell the shape of the screen\'s picker, only that it cannot be answered and why', async () => {
    const claude = buildClaudeSource({ getSessionTailState: async () => ({ state: 'in_progress' as const, lastEntryTimestampMs: null }) });
    const app = buildApp([claude], {}, { interactionMonitor: { getPendingSnapshot: () => snapshot({ openedAt: 4, screen: picker({ shape: 'multi_select' }), blocker: 'multi_select', paneIndex: 1 }) } });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` });
    expect(res.json().pendingQuestion).toMatchObject({ answerable: false, terminalOnlyReason: 'multi_select' });
    expect(res.json().pendingQuestion.screen).not.toHaveProperty('shape');
    await app.close();
  });

  it('omits pendingQuestion when the pending signal carried no content (banner fallback)', async () => {
    const claude = buildClaudeSource({ getSessionTailState: async () => ({ state: 'in_progress' as const, lastEntryTimestampMs: null }) });
    const app = buildApp([claude], {}, { interactionMonitor: { getPendingSnapshot: () => snapshot() } });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` });
    expect(res.statusCode).toBe(200);
    expect(res.json().pendingInteraction).toBe(true);
    expect(res.json().pendingQuestion).toBeUndefined();
    await app.close();
  });

  it('omits pendingQuestion when tailState is terminal (same gate as pendingInteraction)', async () => {
    const claude = buildClaudeSource({ getSessionTailState: async () => ({ state: 'terminal_final' as const, lastEntryTimestampMs: null }) });
    const app = buildApp([claude], {}, { interactionMonitor: { getPendingSnapshot: () => snapshot({ content: { toolName: 'AskUserQuestion', questions: [{ question: 'q', multiSelect: false, options: [{ label: 'a' }] }] }, blocker: null }) } });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` });
    expect(res.statusCode).toBe(200);
    expect(res.json().pendingInteraction).toBe(false);
    expect(res.json().pendingQuestion).toBeUndefined();
    await app.close();
  });

  it('looks at the monitor once per read: the question and its generation come from the same snapshot', async () => {
    const claude = buildClaudeSource({ getSessionTailState: async () => ({ state: 'in_progress' as const, lastEntryTimestampMs: null }) });
    const getPendingSnapshot = vi.fn(() => snapshot({ openedAt: 9, content: { toolName: 'AskUserQuestion', questions: [{ question: 'q', multiSelect: false, options: [{ label: 'a' }] }] }, blocker: null }));
    const app = buildApp([claude], {}, { interactionMonitor: { getPendingSnapshot } });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` });
    expect(res.json().pendingQuestion.openedAt).toBe(9);
    // Once before the transcript is read, and once more after the look at the screen (which can change the question): never a third.
    expect(getPendingSnapshot).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it('reports pendingInteraction:false when the monitor is pending but tailState is terminal_final (idle-notification noise)', async () => {
    const claude = buildClaudeSource({ getSessionTailState: async () => ({ state: 'terminal_final' as const, lastEntryTimestampMs: null }) });
    const app = buildApp([claude], {}, { interactionMonitor: { getPendingSnapshot: () => snapshot() } });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` });
    expect(res.statusCode).toBe(200);
    expect(res.json().pendingInteraction).toBe(false);
    await app.close();
  });

  it('looks at the transcript tail for a question the monitor does not know, but at most once per interval for a window', async () => {
    const getSessionTailState = vi.fn(async () => ({ state: 'in_progress' as const, lastEntryTimestampMs: null }));
    const app = buildApp([buildClaudeSource({ getSessionTailState })], {}, { interactionMonitor: { getPendingSnapshot: () => undefined } });
    const first = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` });
    const second = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` });
    expect(first.json().pendingInteraction).toBe(false);
    expect(second.json().pendingInteraction).toBe(false);
    expect(getSessionTailState).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it('never reports pendingInteraction / never queries the monitor for a codex window (interactionSignal:"none")', async () => {
    const getPendingSnapshot = vi.fn(() => snapshot());
    const clear = vi.fn();
    const getSessionTailState = vi.fn(async () => ({ state: 'in_progress' as const, lastEntryTimestampMs: null }));
    const codex = buildCodexSource({ getSessionTailState });
    const codexWindow: Window = {
      id: 7,
      ownerType: 'project',
      projectId: 1,
      taskId: null,
      serverName: 'local',
      tmuxTarget: 'azito:agent-1',
      label: null,
      labelSource: 'auto',
      isPrimary: true,
      windowType: 'agent',
      workerType: 'codex',
      workerModel: null,
      agentSessionId: null,
      launchCommand: null,
      workingDirectory: null,
      paneLayout: null,
    sleeping: false,
    messagingEnabled: false,
      createdAt: '2026-01-01T00:00:00Z',
    };
    const app = buildApp(
      [codex],
      {},
      { windowRepo: { findById: () => codexWindow }, interactionMonitor: { getPendingSnapshot, clear } },
    );
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/codex/${SID}?windowId=7` });
    expect(res.statusCode).toBe(200);
    expect(res.json().pendingInteraction).toBe(false);
    expect(getPendingSnapshot).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(getSessionTailState).not.toHaveBeenCalled();
    await app.close();
  });

  /** The window is in conversation SID (what `WindowSessionResolver` resolves). */
  const inSession = (sessionId: string = SID) => ({ resolve: async () => ({ resolved: true as const, agentType: 'claude', sessionId, paneId: '%1', agentDetected: true }) });

  describe('closing a question by its ID (not by positions or clocks)', () => {
    const questions = [{ question: 'q', multiSelect: false, options: [{ label: 'a' }, { label: 'b' }] }];
    const content = { toolName: 'AskUserQuestion', questions };
    const call = (toolUseId: string) => ({ toolUseId, input: { questions } });
    type Tail = { answeredIds: string[]; unanswered: Array<{ toolUseId: string; input: unknown }> | null; truncated: boolean; held?: 'answered' | 'unanswered' | 'unknown' };
    const sourceWith = (askUserQuestions?: Tail, nextOffset = 9) => buildClaudeSource({
      readSession: () => ({ entries: [], nextOffset, truncated: false, startOffset: 0, hasOlder: false }),
      getSessionTailState: async () => ({ state: 'in_progress' as const, lastEntryTimestampMs: null, ...(askUserQuestions ? { askUserQuestions } : {}) }),
    });
    const known = () => snapshot({ openedAt: 3, toolUseId: 'toolu_A', content, screen: picker(), blocker: null });
    const get = (app: ReturnType<typeof buildApp>, query = '') => app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7${query}` });
    const appFor = (tail: Tail | undefined, monitor: Partial<InteractionMonitor>, resolver: Partial<WindowSessionResolver> = inSession(), nextOffset?: number) =>
      buildApp([sourceWith(tail, nextOffset)], {}, { windowSessionResolver: resolver, interactionMonitor: { getPendingSnapshot: known, ...monitor } });

    it('closes the question when the transcript holds the tool_result of its ID', async () => {
      const closeQuestion = vi.fn(() => true);
      const app = appFor({ answeredIds: ['toolu_A'], unanswered: [], truncated: false }, { closeQuestion });
      const res = await get(app);
      expect(closeQuestion).toHaveBeenCalledWith(7, 'toolu_A');
      expect(res.json().pendingInteraction).toBe(false);
      expect(res.json().pendingQuestion).toBeUndefined();
      await app.close();
    });

    it('closes it by the answer line alone: the call line is not in the window, and other tools\' results are around it', async () => {
      const closeQuestion = vi.fn(() => true);
      const app = appFor({ answeredIds: ['toolu_X', 'toolu_A', 'toolu_Y'], unanswered: [], truncated: false }, { closeQuestion });
      await get(app);
      expect(closeQuestion).toHaveBeenCalledWith(7, 'toolu_A');
      await app.close();
    });

    it('keeps the question when the transcript only grew (the read position moved, nothing answered it)', async () => {
      const closeQuestion = vi.fn(() => true);
      const app = appFor({ answeredIds: [], unanswered: [call('toolu_A')], truncated: false }, { closeQuestion }, inSession(), 9_999_999);
      const res = await get(app, '&offset=5');
      expect(closeQuestion).not.toHaveBeenCalled();
      expect(res.json().pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: true });
      await app.close();
    });

    it('keeps the question when the transcript says nothing about it (not yet written, or older than the window)', async () => {
      const closeQuestion = vi.fn(() => true);
      const app = appFor({ answeredIds: [], unanswered: [], truncated: false }, { closeQuestion });
      const res = await get(app);
      expect(closeQuestion).not.toHaveBeenCalled();
      expect(res.json().pendingInteraction).toBe(true);
      await app.close();
    });

    it('keeps the question when the transcript shows other questions waiting and not it (absence from a list is not an end: the call may be outside the part that was read)', async () => {
      const closeQuestion = vi.fn(() => true);
      const app = appFor({ answeredIds: [], unanswered: [call('toolu_B')], truncated: false }, { closeQuestion });
      const res = await get(app);
      expect(closeQuestion).not.toHaveBeenCalled();
      expect(res.json().pendingQuestion).toMatchObject({ toolUseId: 'toolu_A' });
      await app.close();
    });

    it('keeps the question while it is among the waiting ones, whichever is first: two asked in one message (A running, B next)', async () => {
      const closeQuestion = vi.fn(() => true);
      const app = appFor({ answeredIds: [], unanswered: [call('toolu_A'), call('toolu_B')], truncated: false }, { closeQuestion });
      const res = await get(app);
      expect(closeQuestion).not.toHaveBeenCalled();
      expect(res.json().pendingQuestion).toMatchObject({ toolUseId: 'toolu_A' });
      await app.close();
    });

    it('keeps the question when an abandoned call comes before it and it is among the waiting ones', async () => {
      const closeQuestion = vi.fn(() => true);
      const app = appFor({ answeredIds: [], unanswered: [call('toolu_OLD'), call('toolu_A')], truncated: false }, { closeQuestion });
      await get(app);
      expect(closeQuestion).not.toHaveBeenCalled();
      await app.close();
    });

    it('changes nothing when the tail does not say (an older agent, another agent type)', async () => {
      const closeQuestion = vi.fn(() => true);
      const app = appFor(undefined, { closeQuestion });
      const res = await get(app);
      expect(closeQuestion).not.toHaveBeenCalled();
      expect(res.json().pendingQuestion).toMatchObject({ toolUseId: 'toolu_A' });
      await app.close();
    });

    describe('a list cut short, and an older agent', () => {
      it('uses the answered IDs of an older agent (no open calls reported) to close the question', async () => {
        const closeQuestion = vi.fn(() => true);
        const app = appFor({ answeredIds: ['toolu_A'], unanswered: null, truncated: true }, { closeQuestion });
        await get(app);
        expect(closeQuestion).toHaveBeenCalledWith(7, 'toolu_A');
        await app.close();
      });

      it('does not replace or take up anything from an older agent that reports no open calls', async () => {
        const closeQuestion = vi.fn(() => true);
        const recordRecoveredQuestion = vi.fn(() => true);
        const app = appFor({ answeredIds: [], unanswered: null, truncated: true }, { closeQuestion, recordRecoveredQuestion });
        const res = await get(app);
        expect(closeQuestion).not.toHaveBeenCalled();
        expect(recordRecoveredQuestion).not.toHaveBeenCalled();
        expect(res.json().pendingQuestion).toMatchObject({ toolUseId: 'toolu_A' });
        await app.close();
      });

      it('does not close the question for being missing from an open list that was cut (the oldest of 17 waiting calls)', async () => {
        const closeQuestion = vi.fn(() => true);
        const app = appFor({ answeredIds: [], unanswered: [call('toolu_B'), call('toolu_C')], truncated: true }, { closeQuestion });
        const res = await get(app);
        expect(closeQuestion).not.toHaveBeenCalled();
        expect(res.json().pendingQuestion).toMatchObject({ toolUseId: 'toolu_A' });
        await app.close();
      });

      it('does not close the question the transcript itself says is still open (held), though the cut list does not name it', async () => {
        const closeQuestion = vi.fn(() => true);
        const app = appFor({ answeredIds: [], unanswered: [call('toolu_B')], truncated: true, held: 'unanswered' }, { closeQuestion });
        await get(app);
        expect(closeQuestion).not.toHaveBeenCalled();
        await app.close();
      });

      it.each([[true], [false]])('does not close the question for held: unknown (the transcript cannot place its call: it may be outside the part that was read), whether or not the list was cut (%s)', async (truncated) => {
        const closeQuestion = vi.fn(() => true);
        const app = appFor({ answeredIds: [], unanswered: [call('toolu_B')], truncated, held: 'unknown' }, { closeQuestion });
        const res = await get(app);
        expect(closeQuestion).not.toHaveBeenCalled();
        expect(res.json().pendingQuestion).toMatchObject({ toolUseId: 'toolu_A' });
        await app.close();
      });

      it('closes an answered question whose answer fell out of the cut list of answered IDs (held: answered)', async () => {
        const closeQuestion = vi.fn(() => true);
        const app = appFor({ answeredIds: ['toolu_Z'], unanswered: [], truncated: true, held: 'answered' }, { closeQuestion });
        await get(app);
        expect(closeQuestion).toHaveBeenCalledWith(7, 'toolu_A');
        await app.close();
      });

      it('asks the transcript about the question the hub holds', async () => {
        const getSessionTailState = vi.fn(async () => ({ state: 'in_progress' as const, lastEntryTimestampMs: null }));
        const app = buildApp([buildClaudeSource({ getSessionTailState })], {}, { windowSessionResolver: inSession(), interactionMonitor: { getPendingSnapshot: known } });
        await get(app);
        expect(getSessionTailState).toHaveBeenCalledWith(SID, 'toolu_A');
        await app.close();
      });
    });

    describe('only by the conversation the window is in now', () => {
      it.each([
        ['another conversation', inSession('another-session')],
        ['a window whose conversation cannot be resolved', { resolve: async () => ({ resolved: false as const, reason: 'no_recent_session' as const, agentDetected: false }) }],
      ])('does not close an answered question on the transcript of %s', async (_name, resolver) => {
        const closeQuestion = vi.fn(() => true);
        const app = appFor({ answeredIds: ['toolu_A'], unanswered: [], truncated: false }, { closeQuestion }, resolver);
        const res = await get(app);
        expect(closeQuestion).not.toHaveBeenCalled();
        expect(res.json().pendingQuestion).toMatchObject({ toolUseId: 'toolu_A' });
        await app.close();
      });

      it('does not close a question as replaced on the transcript of an old conversation (its abandoned call)', async () => {
        const closeQuestion = vi.fn(() => true);
        const app = appFor({ answeredIds: [], unanswered: [call('toolu_OLD')], truncated: false }, { closeQuestion }, inSession('another-session'));
        await get(app);
        expect(closeQuestion).not.toHaveBeenCalled();
        await app.close();
      });

      it('does not resolve a conversation it could not resolve again for a few seconds (the poll comes every 2 s)', async () => {
        const resolve = vi.fn(async () => ({ resolved: false as const, reason: 'no_recent_session' as const, agentDetected: false }));
        const app = appFor({ answeredIds: ['toolu_A'], unanswered: [], truncated: false }, {}, { resolve });
        await get(app);
        await get(app);
        await get(app);
        expect(resolve).toHaveBeenCalledTimes(1);
        await app.close();
      });

      it('does not resolve the conversation when nothing would change', async () => {
        const resolve = vi.fn(async () => ({ resolved: true as const, agentType: 'claude', sessionId: SID, paneId: '%1', agentDetected: true }));
        const app = appFor({ answeredIds: [], unanswered: [call('toolu_A')], truncated: false }, {}, { resolve });
        await get(app);
        expect(resolve).not.toHaveBeenCalled();
        await app.close();
      });
    });

    it('tells a question whose picker could not be read as terminal-only (the card points to the terminal), with the hook\'s content to show', async () => {
      const app = appFor(undefined, { getPendingSnapshot: () => snapshot({ openedAt: 3, toolUseId: 'toolu_A', content, blocker: 'screen_unreadable' }) });
      const res = await get(app);
      expect(res.json().pendingQuestion).toEqual({ questions, openedAt: 3, toolUseId: 'toolu_A', answerable: false, terminalOnlyReason: 'screen_unreadable' });
      await app.close();
    });
  });

  describe('taking up a question from the transcript (the hub does not know it)', () => {
    const questions = [{ question: 'どれ?', multiSelect: false, options: [{ label: 'a' }, { label: 'b' }] }];
    const otherQuestions = [{ question: 'どの順で?', multiSelect: false, options: [{ label: 'c' }, { label: 'd' }] }];
    type Tail = { answeredIds: string[]; unanswered: Array<{ toolUseId: string; input: unknown }>; truncated: boolean; held?: 'answered' | 'unanswered' | 'unknown' };
    const open: Tail = { answeredIds: [], unanswered: [{ toolUseId: 'toolu_A', input: { questions } }], truncated: false };
    const source = (askUserQuestions: Tail) => buildClaudeSource({
      getSessionTailState: async () => ({ state: 'in_progress' as const, lastEntryTimestampMs: null, askUserQuestions }),
    });
    const content = { toolName: 'AskUserQuestion', questions: [{ question: 'どれ?', multiSelect: false, options: [{ label: 'a', hasPreview: false }, { label: 'b', hasPreview: false }] }] };
    const get = (app: ReturnType<typeof buildApp>) => app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` });
    const withWindow = (monitor: Partial<InteractionMonitor>, input: Partial<WindowInputService>, tail: Tail = open, resolver: Partial<WindowSessionResolver> = inSession()) =>
      buildApp([source(tail)], {}, { windowSessionResolver: resolver, windowInputService: input, interactionMonitor: monitor });
    const shown = (paneIndex: number | null) => ({ kind: 'screen' as const, screen: picker(), paneIndex });

    it('ties the one waiting call to the picker on the screen, with the pane when the window has one pane, and the picker read goes with it', async () => {
      const recorded = snapshot({ openedAt: 1, toolUseId: 'toolu_A', content, screen: picker(), blocker: null });
      let state: PendingSnapshot | undefined;
      const recordRecoveredQuestion = vi.fn(() => { state = recorded; return true; });
      const app = withWindow({ getPendingSnapshot: () => state, recordRecoveredQuestion }, { findPickerScreen: async () => shown(0) });
      const res = await get(app);
      expect(recordRecoveredQuestion).toHaveBeenCalledWith(7, { toolUseId: 'toolu_A', content, screen: picker(), paneIndex: 0 }, expect.any(Number));
      expect(res.json().pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: true, screen: { fingerprint: FINGERPRINT } });
      await app.close();
    });

    it('does not compare the call\'s input with the picker: whatever the screen shows is what the card shows (the ID only follows the question)', async () => {
      const recordRecoveredQuestion = vi.fn(() => true);
      const app = withWindow({ recordRecoveredQuestion }, { findPickerScreen: async () => ({ kind: 'screen' as const, screen: picker({ question: 'まったく別の質問' }), paneIndex: 0 }) });
      await get(app);
      expect(recordRecoveredQuestion).toHaveBeenCalledWith(7, expect.objectContaining({ toolUseId: 'toolu_A', screen: expect.objectContaining({ question: 'まったく別の質問' }) }), expect.any(Number));
      await app.close();
    });

    it('records a multi-pane window\'s question without a pane (terminal-only), even if a signal without an ID named a pane', async () => {
      const recordRecoveredQuestion = vi.fn(() => true);
      const app = withWindow({ recordRecoveredQuestion, getPendingSnapshot: () => snapshot({ openedAt: 1, content: undefined }) }, { findPickerScreen: async () => shown(null) });
      await get(app);
      expect(recordRecoveredQuestion).toHaveBeenCalledWith(7, expect.objectContaining({ paneIndex: null }), expect.any(Number));
      await app.close();
    });

    it('records the call even when its input is not a usable AskUserQuestion input (the card is made from the screen alone)', async () => {
      const recordRecoveredQuestion = vi.fn(() => true);
      const app = withWindow({ recordRecoveredQuestion }, { findPickerScreen: async () => shown(0) }, { answeredIds: [], unanswered: [{ toolUseId: 'toolu_A', input: { questions: [] } }], truncated: false });
      await get(app);
      expect(recordRecoveredQuestion).toHaveBeenCalledWith(7, { toolUseId: 'toolu_A', screen: picker(), paneIndex: 0 }, expect.any(Number));
      await app.close();
    });

    it('takes up nothing when several calls wait (A and B in one message, or an abandoned one): the screen cannot say which the ID is, and the screen is not even looked at', async () => {
      const recordRecoveredQuestion = vi.fn(() => true);
      const findPickerScreen = vi.fn(async () => shown(0));
      const tail: Tail = { answeredIds: [], unanswered: [{ toolUseId: 'toolu_A', input: { questions } }, { toolUseId: 'toolu_B', input: { questions: otherQuestions } }], truncated: false };
      const app = withWindow({ recordRecoveredQuestion }, { findPickerScreen }, tail);
      await get(app);
      expect(findPickerScreen).not.toHaveBeenCalled();
      expect(recordRecoveredQuestion).not.toHaveBeenCalled();
      await app.close();
    });

    it('takes up nothing when the list of waiting calls was cut short (there may be more than one)', async () => {
      const recordRecoveredQuestion = vi.fn(() => true);
      const app = withWindow({ recordRecoveredQuestion }, { findPickerScreen: async () => shown(0) }, { ...open, truncated: true });
      await get(app);
      expect(recordRecoveredQuestion).not.toHaveBeenCalled();
      await app.close();
    });

    it('does not record a question whose picker is gone from the window (the agent abandoned it)', async () => {
      const recordRecoveredQuestion = vi.fn(() => true);
      const app = withWindow({ recordRecoveredQuestion }, { findPickerScreen: async () => ({ kind: 'absent' as const }) });
      const res = await get(app);
      expect(recordRecoveredQuestion).not.toHaveBeenCalled();
      expect(res.json().pendingInteraction).toBe(false);
      await app.close();
    });

    it('does not record from the transcript of another conversation (the old one\'s abandoned call), nor look at the screen for it', async () => {
      const recordRecoveredQuestion = vi.fn(() => true);
      const findPickerScreen = vi.fn(async () => shown(0));
      const app = withWindow({ recordRecoveredQuestion }, { findPickerScreen }, open, inSession('another-session'));
      await get(app);
      expect(findPickerScreen).not.toHaveBeenCalled();
      expect(recordRecoveredQuestion).not.toHaveBeenCalled();
      await app.close();
    });

    it('does not record anything when the transcript has no waiting question', async () => {
      const recordRecoveredQuestion = vi.fn(() => true);
      const app = withWindow({ recordRecoveredQuestion }, {}, { answeredIds: ['toolu_A'], unanswered: [], truncated: false });
      await get(app);
      expect(recordRecoveredQuestion).not.toHaveBeenCalled();
      await app.close();
    });

    it('looks at the window\'s screen at most once per interval, however often the chat polls', async () => {
      const findPickerScreen = vi.fn(async () => ({ kind: 'absent' as const }));
      const app = withWindow({}, { findPickerScreen });
      await get(app);
      await get(app);
      expect(findPickerScreen).toHaveBeenCalledTimes(1);
      await app.close();
    });
  });
});

describe('GET /api/transcripts/:agent/:id/panes', () => {
  it('returns cwd and pane candidates for claude', async () => {
    const app = buildApp([buildClaudeSource()], {
      listPaneCandidates: async () => ({
        cwd: '/home/user/project',
        panes: [
          { paneId: '%1', sessionName: 's', windowIndex: 0, windowName: 'w', paneIndex: 0, currentPath: '/home/user/project', currentCommand: 'claude', cwdMatch: true },
        ],
      }),
    });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}/panes` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      cwd: '/home/user/project',
      panes: [
        { paneId: '%1', sessionName: 's', windowIndex: 0, windowName: 'w', paneIndex: 0, currentPath: '/home/user/project', currentCommand: 'claude', cwdMatch: true },
      ],
    });
    await app.close();
  });

  it('returns 404 when the session is not found', async () => {
    const app = buildApp([buildClaudeSource()], { listPaneCandidates: async () => null });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}/panes` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('returns 501 for a non-claude agent', async () => {
    const app = buildApp([buildClaudeSource(), buildCodexSource()]);
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/codex/${SID}/panes` });
    expect(res.statusCode).toBe(501);
    await app.close();
  });
});

describe('POST /api/transcripts/:agent/:id/input', () => {
  it('rejects a malformed paneId with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/input`,
      payload: { paneId: 'not-a-pane', text: 'hello' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects empty text with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/input`,
      payload: { paneId: PANE_ID, text: '' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects text over the max length with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/input`,
      payload: { paneId: PANE_ID, text: 'x'.repeat(32769) },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects a missing text field with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/input`,
      payload: { paneId: PANE_ID },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('returns 404 when the session is not found', async () => {
    const app = buildApp([buildClaudeSource()], { sendInput: async () => 'session_not_found' });
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/input`,
      payload: { paneId: PANE_ID, text: 'hello' },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('returns 404 when the pane no longer exists', async () => {
    const app = buildApp([buildClaudeSource()], { sendInput: async () => 'pane_not_found' });
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/input`,
      payload: { paneId: PANE_ID, text: 'hello' },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('sends input and returns ok on success', async () => {
    let received: { sessionId: string; paneId: string; text: string } | null = null;
    const app = buildApp([buildClaudeSource()], {
      sendInput: async (sessionId: string, paneId: string, text: string) => {
        received = { sessionId, paneId, text };
        return 'ok';
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/input`,
      payload: { paneId: PANE_ID, text: 'hello world' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(received).toEqual({ sessionId: SID, paneId: PANE_ID, text: 'hello world' });
    await app.close();
  });

  it('returns 501 for a non-claude agent', async () => {
    const app = buildApp([buildClaudeSource(), buildCodexSource()]);
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/codex/${SID}/input`,
      payload: { paneId: PANE_ID, text: 'hello' },
    });
    expect(res.statusCode).toBe(501);
    await app.close();
  });
});

describe('POST /api/transcripts/:agent/:id/signal', () => {
  it('rejects a malformed paneId with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/signal`,
      payload: { paneId: 'not-a-pane', action: 'interrupt' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects an invalid action with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/signal`,
      payload: { paneId: PANE_ID, action: 'bogus' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('sends the profile interrupt key for action:"interrupt" and returns ok', async () => {
    let received: { source: unknown; sessionId: string; paneId: string; key: string } | null = null;
    const app = buildApp([buildClaudeSource()], {
      sendSignal: async (source: unknown, sessionId: string, paneId: string, key: string) => {
        received = { source, sessionId, paneId, key };
        return 'ok';
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/signal`,
      payload: { paneId: PANE_ID, action: 'interrupt' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(received).not.toBeNull();
    expect(received!.sessionId).toBe(SID);
    expect(received!.paneId).toBe(PANE_ID);
    expect(received!.key).toBe('Escape'); // claude profile's interruptKey
    await app.close();
  });

  it('allows action:"interrupt" for a non-claude agent that has a profile (codex)', async () => {
    const app = buildApp([buildClaudeSource(), buildCodexSource()], {
      sendSignal: async () => 'ok',
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/codex/${SID}/signal`,
      payload: { paneId: PANE_ID, action: 'interrupt' },
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('returns 400 for action:"interrupt" when the agent has no transcript profile', async () => {
    // stub a source with an agentType that has no profile entry in sources/profiles.ts
    const otherSource = buildClaudeSource({ agentType: 'other', getSessionCwd: () => ({ cwd: null }) });
    const app = buildApp([otherSource], { sendSignal: async () => 'ok' });
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/other/${SID}/signal`,
      payload: { paneId: PANE_ID, action: 'interrupt' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('sends the given key for action:"key" and returns ok', async () => {
    let receivedKey: string | null = null;
    const app = buildApp([buildClaudeSource()], {
      sendSignal: async (_source: unknown, _sessionId: string, _paneId: string, key: string) => {
        receivedKey = key;
        return 'ok';
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/signal`,
      payload: { paneId: PANE_ID, action: 'key', key: 'C-c' },
    });
    expect(res.statusCode).toBe(200);
    expect(receivedKey).toBe('C-c');
    await app.close();
  });

  it('rejects action:"key" with an invalid key value with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/signal`,
      payload: { paneId: PANE_ID, action: 'key', key: 'Enter' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects action:"key" with a missing key with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/signal`,
      payload: { paneId: PANE_ID, action: 'key' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('returns 404 when the pane no longer exists', async () => {
    const app = buildApp([buildClaudeSource()], { sendSignal: async () => 'pane_not_found' });
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/signal`,
      payload: { paneId: PANE_ID, action: 'interrupt' },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('returns 404 when the session is not found', async () => {
    const app = buildApp([buildClaudeSource()], { sendSignal: async () => 'session_not_found' });
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/claude/${SID}/signal`,
      payload: { paneId: PANE_ID, action: 'interrupt' },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('returns 404 for an unknown agent type', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/unknown/${SID}/signal`,
      payload: { paneId: PANE_ID, action: 'interrupt' },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

// ── 後方互換ルート（旧 UUID 直下パス、claude 固定） ──

describe('GET /api/transcripts/:sessionId (legacy)', () => {
  it('rejects a non-integer offset with 400', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/${SID}?offset=1.5` });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('accepts a valid integer offset', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/${SID}?offset=42` });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('returns 404 when the session is not found', async () => {
    const app = buildApp([buildClaudeSource({ readSession: () => null })]);
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/${SID}` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('reads via readSessionBefore when before is given', async () => {
    const app = buildApp([buildClaudeSource({ readSessionBefore: () => ({ entries: [], prevOffset: 0, hasOlder: false }) })]);
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/${SID}?before=10` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ entries: [], prevOffset: 0, hasOlder: false });
    await app.close();
  });

  it('rejects specifying both offset and before with 400', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/${SID}?offset=1&before=1` });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});

describe('GET /api/transcripts/:sessionId/panes (legacy)', () => {
  it('returns cwd and pane candidates', async () => {
    const app = buildApp([buildClaudeSource()], {
      listPaneCandidates: async () => ({
        cwd: '/home/user/project',
        panes: [
          { paneId: '%1', sessionName: 's', windowIndex: 0, windowName: 'w', paneIndex: 0, currentPath: '/home/user/project', currentCommand: 'claude', cwdMatch: true },
        ],
      }),
    });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/${SID}/panes` });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('returns 404 when the session is not found', async () => {
    const app = buildApp([buildClaudeSource()], { listPaneCandidates: async () => null });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/${SID}/panes` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

describe('POST /api/transcripts/:sessionId/input (legacy)', () => {
  it('sends input and returns ok on success', async () => {
    let received: { sessionId: string; paneId: string; text: string } | null = null;
    const app = buildApp([buildClaudeSource()], {
      sendInput: async (sessionId: string, paneId: string, text: string) => {
        received = { sessionId, paneId, text };
        return 'ok';
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/${SID}/input`,
      payload: { paneId: PANE_ID, text: 'hello world' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(received).toEqual({ sessionId: SID, paneId: PANE_ID, text: 'hello world' });
    await app.close();
  });

  it('rejects a malformed paneId with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: `/api/transcripts/${SID}/input`,
      payload: { paneId: 'not-a-pane', text: 'hello' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});

describe('GET /api/transcripts/resolve-window', () => {
  const WINDOW: Window = {
    id: 42,
    ownerType: 'task',
    projectId: 1,
    taskId: 7,
    serverName: 'local',
    tmuxTarget: 'main:0',
    label: null,
    labelSource: 'auto',
    isPrimary: true,
    windowType: 'agent',
    workerType: 'claude',
    workerModel: null,
    agentSessionId: null,
    launchCommand: null,
    workingDirectory: null,
    paneLayout: null,
    sleeping: false,
    messagingEnabled: false,
    createdAt: '2026-01-01T00:00:00Z',
  };

  it('rejects a non-numeric windowId with 400', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/transcripts/resolve-window?windowId=abc' });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects a missing windowId with 400', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/transcripts/resolve-window' });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('returns 404 when the window does not exist', async () => {
    const app = buildApp([buildClaudeSource()], {}, { windowRepo: { findById: () => undefined } });
    const res = await app.inject({ method: 'GET', url: '/api/transcripts/resolve-window?windowId=42' });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('delegates to the resolver and returns its result for an existing window', async () => {
    const resolve = async (window: Window) => {
      expect(window.id).toBe(42);
      return { resolved: true as const, agentType: 'claude', sessionId: SID, paneId: PANE_ID, agentDetected: true };
    };
    const app = buildApp(
      [buildClaudeSource()],
      {},
      { windowRepo: { findById: () => WINDOW }, windowSessionResolver: { resolve } },
    );
    const res = await app.inject({ method: 'GET', url: '/api/transcripts/resolve-window?windowId=42' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      resolved: true,
      agentType: 'claude',
      sessionId: SID,
      paneId: PANE_ID,
      agentDetected: true,
      slashCommandsVisibleInLog: true,
    });
    await app.close();
  });

  it('returns the resolver\'s unresolved result as-is when agentType is unknown (no slashCommandsVisibleInLog)', async () => {
    const app = buildApp(
      [buildClaudeSource()],
      {},
      { windowRepo: { findById: () => WINDOW }, windowSessionResolver: { resolve: async () => ({ resolved: false, reason: 'no_recent_session', agentDetected: false }) } },
    );
    const res = await app.inject({ method: 'GET', url: '/api/transcripts/resolve-window?windowId=42' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ resolved: false, reason: 'no_recent_session', agentDetected: false });
    await app.close();
  });

  it('attaches slashCommandsVisibleInLog=false for codex even when unresolved (best-effort agentType)', async () => {
    const app = buildApp(
      [buildClaudeSource()],
      {},
      {
        windowRepo: { findById: () => WINDOW },
        windowSessionResolver: {
          resolve: async () => ({ resolved: false, reason: 'no_recent_session', paneId: PANE_ID, agentType: 'codex', agentDetected: false }),
        },
      },
    );
    const res = await app.inject({ method: 'GET', url: '/api/transcripts/resolve-window?windowId=42' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ agentType: 'codex', slashCommandsVisibleInLog: false });
    await app.close();
  });
});

describe('POST /api/transcripts/window-input', () => {
  const PANE_ID_WINDOW = '%5';

  it('returns the rejection reason for window input', async () => {
    const rejection = { code: 'not_ready', error: 'Agent input is not ready.' };
    const app = buildApp([buildClaudeSource()], {}, { windowInputService: { sendInput: async () => rejection } });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-input', payload: { windowId: 42, paneId: PANE_ID_WINDOW, text: 'hello' } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual(rejection);
    await app.close();
  });

  it('types what the hub composed from the references', async () => {
    const sendInput = vi.fn(async () => 'ok' as const);
    const app = buildApp([buildClaudeSource()], {}, { windowInputService: { sendInput } }, undefined, (text, windowId) => ({ text: `${text} [from ${windowId}]` }));
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-input', payload: { windowId: 42, paneId: PANE_ID_WINDOW, text: 'hello' } });
    expect(res.statusCode).toBe(200);
    expect(sendInput).toHaveBeenCalledWith(42, PANE_ID_WINDOW, 'hello [from 42]', null);
    await app.close();
  });

  it.each([[409, 'reference_not_found'], [400, 'too_many_references']] as const)('refuses with %s %s before anything is typed', async (status, code) => {
    const sendInput = vi.fn(async () => 'ok' as const);
    const app = buildApp([buildClaudeSource()], {}, { windowInputService: { sendInput } }, undefined, () => ({ refusal: { status, code, error: 'no', numbers: ['W-9'] } }));
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-input', payload: { windowId: 42, paneId: PANE_ID_WINDOW, text: '@W-9' } });
    expect(res.statusCode).toBe(status);
    expect(res.json()).toEqual({ code, error: 'no', numbers: ['W-9'] });
    expect(sendInput).not.toHaveBeenCalled();
    await app.close();
  });

  it('passes overInput to the service and returns the input of a refusal', async () => {
    const rejection = { code: 'input_not_empty', error: 'Draft.', input: { text: 'draft', truncated: false, fingerprint: 'a'.repeat(64) } };
    const sendInput = vi.fn(async () => rejection);
    const app = buildApp([buildClaudeSource()], {}, { windowInputService: { sendInput } });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-input', payload: { windowId: 42, paneId: PANE_ID_WINDOW, text: 'hello', overInput: 'b'.repeat(64) } });
    expect(sendInput).toHaveBeenCalledWith(42, PANE_ID_WINDOW, 'hello', 'b'.repeat(64));
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual(rejection);
    await app.close();
  });

  it.each([null, 1, '', 'abc', 'A'.repeat(64)])('rejects overInput %j with 400', async (overInput) => {
    const sendInput = vi.fn(async () => 'ok' as const);
    const app = buildApp([buildClaudeSource()], {}, { windowInputService: { sendInput } });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-input', payload: { windowId: 42, paneId: PANE_ID_WINDOW, text: 'hello', overInput } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'Invalid overInput' });
    expect(sendInput).not.toHaveBeenCalled();
    await app.close();
  });

  it('rejects a non-numeric windowId with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-input',
      payload: { windowId: 'abc', paneId: PANE_ID_WINDOW, text: 'hello' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects a malformed paneId with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-input',
      payload: { windowId: 42, paneId: 'not-a-pane', text: 'hello' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects empty text with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-input',
      payload: { windowId: 42, paneId: PANE_ID_WINDOW, text: '' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('returns 404 when the window is not found', async () => {
    const app = buildApp([buildClaudeSource()], {}, { windowInputService: { sendInput: async () => 'window_not_found' } });
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-input',
      payload: { windowId: 42, paneId: PANE_ID_WINDOW, text: 'hello' },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('returns 404 when the pane no longer exists', async () => {
    const app = buildApp([buildClaudeSource()], {}, { windowInputService: { sendInput: async () => 'pane_not_found' } });
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-input',
      payload: { windowId: 42, paneId: PANE_ID_WINDOW, text: 'hello' },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('sends input and returns ok on success', async () => {
    let received: { windowId: number; paneId: string; text: string; overInput: string | null } | null = null;
    const app = buildApp(
      [buildClaudeSource()],
      {},
      {
        windowInputService: {
          sendInput: async (windowId: number, paneId: string, text: string, overInput: string | null) => {
            received = { windowId, paneId, text, overInput };
            return 'ok';
          },
        },
      },
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-input',
      payload: { windowId: 42, paneId: PANE_ID_WINDOW, text: 'echo hello' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(received).toEqual({ windowId: 42, paneId: PANE_ID_WINDOW, text: 'echo hello', overInput: null });
    await app.close();
  });
});

describe('POST /api/transcripts/window-signal', () => {
  const PANE_ID_WINDOW = '%5';

  it('rejects a non-numeric windowId with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-signal',
      payload: { windowId: 'abc', paneId: PANE_ID_WINDOW, action: 'interrupt' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects a malformed paneId with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-signal',
      payload: { windowId: 42, paneId: 'not-a-pane', action: 'interrupt' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects an invalid action with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-signal',
      payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'bogus' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects action:"key" with an invalid key value with 400', async () => {
    const app = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-signal',
      payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'key', key: 'Enter' },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('returns 404 when the window is not found', async () => {
    const app = buildApp([buildClaudeSource()], {}, { windowInputService: { sendSignal: async () => 'window_not_found' } });
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-signal',
      payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'interrupt' },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  const TOOL_USE_ID = 'toolu_01ABC';

  it.each([['0'], ['10'], ['Enter'], [1], [undefined]])('rejects action:"answer" with key %p with 400, without consuming the pending question', async (key) => {
    const claimPendingAnswer = vi.fn(() => ticket());
    const sendAnswerKey = vi.fn(async () => 'ok' as const);
    const app = buildApp([buildClaudeSource()], {}, { windowInputService: { sendAnswerKey }, interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer } });
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-signal',
      payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'answer', key, toolUseId: TOOL_USE_ID, fingerprint: FINGERPRINT },
    });
    expect(res.statusCode).toBe(400);
    expect(claimPendingAnswer).not.toHaveBeenCalled();
    expect(sendAnswerKey).not.toHaveBeenCalled();
    await app.close();
  });

  it.each([['numeric', 5], ['empty', ''], ['with a space', 'toolu A'], ['too long', 'x'.repeat(201)], ['null', null]])(
    'rejects action:"answer" with a %s toolUseId with 400, without consuming the pending question',
    async (_label, toolUseId) => {
      const claimPendingAnswer = vi.fn(() => ticket());
      const sendAnswerKey = vi.fn(async () => 'ok' as const);
      const app = buildApp([buildClaudeSource()], {}, { windowInputService: { sendAnswerKey }, interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer } });
      const res = await app.inject({
        method: 'POST',
        url: '/api/transcripts/window-signal',
        payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'answer', key: '1', toolUseId, fingerprint: FINGERPRINT },
      });
      expect(res.statusCode).toBe(400);
      expect(claimPendingAnswer).not.toHaveBeenCalled();
      expect(sendAnswerKey).not.toHaveBeenCalled();
      await app.close();
    },
  );

  it.each([['missing', undefined], ['numeric', 5], ['too short', 'f'.repeat(63)], ['not hex', 'g'.repeat(64)], ['upper case', 'F'.repeat(64)]])(
    'rejects action:"answer" with a %s fingerprint with 400, without reading the screen or consuming the pending question',
    async (_label, fingerprint) => {
      const claimPendingAnswer = vi.fn(() => ticket());
      const verifyAnswerScreen = vi.fn(async () => ({ kind: 'ok' as const }));
      const app = buildApp([buildClaudeSource()], {}, { windowInputService: { verifyAnswerScreen }, interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer } });
      const res = await app.inject({
        method: 'POST',
        url: '/api/transcripts/window-signal',
        payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'answer', key: '1', toolUseId: TOOL_USE_ID, fingerprint },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'Invalid fingerprint' });
      expect(claimPendingAnswer).not.toHaveBeenCalled();
      expect(verifyAnswerScreen).not.toHaveBeenCalled();
      await app.close();
    },
  );

  it('claims the pending answer with the question ID and the resolved origin pane, then sends the digit', async () => {
    const claimPendingAnswer = vi.fn(() => ticket());
    const sendAnswerKey = vi.fn(async () => 'ok' as const);
    const resolvePaneIndex = vi.fn(async () => 2);
    const app = buildApp([buildClaudeSource()], {}, {
      windowInputService: { sendAnswerKey, resolvePaneIndex },
      interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-signal',
      payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'answer', key: '3', toolUseId: TOOL_USE_ID, fingerprint: FINGERPRINT },
    });
    expect(res.statusCode).toBe(200);
    expect(resolvePaneIndex).toHaveBeenCalledWith(42, PANE_ID_WINDOW);
    expect(claimPendingAnswer).toHaveBeenCalledWith(42, { toolUseId: TOOL_USE_ID, optionNumber: 3, paneIndex: 2 }, 5);
    expect(sendAnswerKey).toHaveBeenCalledWith(42, PANE_ID_WINDOW, '3');
    await app.close();
  });

  it('returns 409 without reading the screen or sending anything when the claim is rejected (another ID, wrong pane, out-of-range digit)', async () => {
    const sendAnswerKey = vi.fn(async () => 'ok' as const);
    const app = buildApp([buildClaudeSource()], {}, {
      windowInputService: { sendAnswerKey },
      interactionMonitor: { isAnswerClaimable: () => false },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-signal',
      payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'answer', key: '1', toolUseId: TOOL_USE_ID, fingerprint: FINGERPRINT },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'question_not_current' });
    expect(sendAnswerKey).not.toHaveBeenCalled();
    await app.close();
  });

  const answerPayload = { windowId: 42, paneId: PANE_ID_WINDOW, action: 'answer', key: '1', toolUseId: TOOL_USE_ID, fingerprint: FINGERPRINT };

  it('answers a question that has no ID (an older hook) without one: the claim carries none, the screen\'s fingerprint decides', async () => {
    const claimPendingAnswer = vi.fn(() => ticket());
    const sendAnswerKey = vi.fn(async () => 'ok' as const);
    const app = buildApp([buildClaudeSource()], {}, { windowInputService: { sendAnswerKey }, interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: () => snapshot(), claimPendingAnswer } });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'answer', key: '2', fingerprint: FINGERPRINT } });
    expect(res.statusCode).toBe(200);
    expect(claimPendingAnswer).toHaveBeenCalledWith(42, { toolUseId: undefined, optionNumber: 2, paneIndex: 0 }, 5);
    expect(sendAnswerKey).toHaveBeenCalledWith(42, PANE_ID_WINDOW, '2');
    await app.close();
  });

  it('checks the screen against the fingerprint the card was shown with and the digit, before it claims anything', async () => {
    const order: string[] = [];
    const verifyAnswerScreen = vi.fn(async () => { order.push('verify'); return { kind: 'ok' as const }; });
    const claimPendingAnswer = vi.fn(() => { order.push('claim'); return ticket(); });
    const app = buildApp([buildClaudeSource()], {}, { windowInputService: { verifyAnswerScreen }, interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer } });
    await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: { ...answerPayload, key: '2' } });
    expect(verifyAnswerScreen).toHaveBeenCalledWith(42, PANE_ID_WINDOW, FINGERPRINT, 2);
    expect(order).toEqual(['verify', 'claim']);
    await app.close();
  });

  it('records that the picker was seen once the screen shows it', async () => {
    const notePickerSeen = vi.fn(() => true);
    const app = buildApp([buildClaudeSource()], {}, { interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer: () => ticket(), notePickerSeen } });
    await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: answerPayload });
    expect(notePickerSeen).toHaveBeenCalledWith(42, { generation: 5, paneIndex: 0 });
    await app.close();
  });

  it('sends nothing and answers 409 question_not_current when another question opened while the screen was checked (the generation no longer matches)', async () => {
    const claimPendingAnswer = vi.fn(() => ticket());
    const sendAnswerKey = vi.fn(async () => 'ok' as const);
    const app = buildApp([buildClaudeSource()], {}, { windowInputService: { sendAnswerKey }, interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer, notePickerSeen: () => false } });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'answer', key: '1', fingerprint: FINGERPRINT } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'question_not_current' });
    expect(claimPendingAnswer).not.toHaveBeenCalled();
    expect(sendAnswerKey).not.toHaveBeenCalled();
    await app.close();
  });

  it('closes the question and sends nothing when the pane no longer shows the picker that it had shown (the agent ended without a Stop)', async () => {
    const claimPendingAnswer = vi.fn(() => ticket());
    const closeIfPickerSeen = vi.fn(() => 'closed' as const);
    const sendAnswerKey = vi.fn(async () => 'ok' as const);
    const app = buildApp([buildClaudeSource()], {}, {
      windowInputService: { sendAnswerKey, verifyAnswerScreen: async () => ({ kind: 'not_question_screen' as const }) },
      interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer, closeIfPickerSeen },
    });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: answerPayload });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'question_screen_gone' });
    expect(closeIfPickerSeen).toHaveBeenCalledWith(42, { generation: 5, paneIndex: 0 });
    expect(claimPendingAnswer).not.toHaveBeenCalled();
    expect(sendAnswerKey).not.toHaveBeenCalled();
    await app.close();
  });

  it('keeps the question and says to try again (503) when the picker has not been seen yet: it may not be drawn yet', async () => {
    const claimPendingAnswer = vi.fn(() => ticket());
    const sendAnswerKey = vi.fn(async () => 'ok' as const);
    const app = buildApp([buildClaudeSource()], {}, {
      windowInputService: { sendAnswerKey, verifyAnswerScreen: async () => ({ kind: 'not_question_screen' as const }) },
      interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer, closeIfPickerSeen: () => 'not_seen' as const },
    });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: answerPayload });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'question_screen_unreadable' });
    expect(claimPendingAnswer).not.toHaveBeenCalled();
    expect(sendAnswerKey).not.toHaveBeenCalled();
    await app.close();
  });

  it('sends nothing, keeps the question and hands back the picker it read (409 question_screen_changed) when the screen is not the picker the card was shown with', async () => {
    const claimPendingAnswer = vi.fn(() => ticket());
    const closeIfPickerSeen = vi.fn(() => 'closed' as const);
    const sendAnswerKey = vi.fn(async () => 'ok' as const);
    const applyScreenProbe = vi.fn(() => false);
    const fresh = picker({ question: '別の質問', fingerprint: 'e'.repeat(64) });
    const app = buildApp([buildClaudeSource()], {}, {
      windowInputService: { sendAnswerKey, verifyAnswerScreen: async () => ({ kind: 'changed' as const, screen: fresh }) },
      interactionMonitor: {
        isAnswerClaimable: () => true,
        claimPendingAnswer,
        closeIfPickerSeen,
        applyScreenProbe,
        getPendingSnapshot: () => snapshot({ openedAt: 3, toolUseId: TOOL_USE_ID, content: ANSWER_CONTENT, screen: fresh, blocker: null }),
      },
    });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: answerPayload });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: 'question_screen_changed',
      pendingQuestion: { questions: ANSWER_CONTENT.questions, screen: { header: '選択', question: '別の質問', options: fresh.options, fingerprint: 'e'.repeat(64) }, openedAt: 3, toolUseId: TOOL_USE_ID, answerable: true },
    });
    // What was read is kept as the picker the monitor shows, so the next poll says the same.
    expect(applyScreenProbe).toHaveBeenCalledWith(42, 5, { kind: 'shown', screen: fresh });
    expect(closeIfPickerSeen).not.toHaveBeenCalled();
    expect(claimPendingAnswer).not.toHaveBeenCalled();
    expect(sendAnswerKey).not.toHaveBeenCalled();
    await app.close();
  });

  it('refuses a number outside the options of the picker on the screen with 400, sending nothing', async () => {
    const claimPendingAnswer = vi.fn(() => ticket());
    const sendAnswerKey = vi.fn(async () => 'ok' as const);
    const app = buildApp([buildClaudeSource()], {}, {
      windowInputService: { sendAnswerKey, verifyAnswerScreen: async () => ({ kind: 'option_out_of_range' as const }) },
      interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer },
    });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: { ...answerPayload, key: '9' } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'option_out_of_range' });
    expect(claimPendingAnswer).not.toHaveBeenCalled();
    expect(sendAnswerKey).not.toHaveBeenCalled();
    await app.close();
  });

  it('keeps the question and sends nothing when the screen cannot be read', async () => {
    const claimPendingAnswer = vi.fn(() => ticket());
    const sendAnswerKey = vi.fn(async () => 'ok' as const);
    const app = buildApp([buildClaudeSource()], {}, {
      windowInputService: { sendAnswerKey, verifyAnswerScreen: async () => ({ kind: 'screen_unavailable' as const }) },
      interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer },
    });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: answerPayload });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'question_screen_unreadable' });
    expect(claimPendingAnswer).not.toHaveBeenCalled();
    expect(sendAnswerKey).not.toHaveBeenCalled();
    await app.close();
  });

  it('puts the question back when the key could not be sent because the window is gone', async () => {
    const issued = ticket();
    const app = buildApp([buildClaudeSource()], {}, {
      windowInputService: { sendAnswerKey: async () => 'window_not_found' as const },
      interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer: () => issued },
    });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: answerPayload });
    expect(res.statusCode).toBe(404);
    expect(issued.restore).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it('puts the question back when sending throws, and does not hide the error', async () => {
    const issued = ticket();
    const app = buildApp([buildClaudeSource()], {}, {
      windowInputService: { sendAnswerKey: async () => { throw new Error('tmux gone'); } },
      interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer: () => issued },
    });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: answerPayload });
    expect(res.statusCode).toBe(500);
    expect(issued.restore).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it('does not put the question back after a successful send', async () => {
    const issued = ticket();
    const app = buildApp([buildClaudeSource()], {}, { interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer: () => issued } });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: answerPayload });
    expect(res.statusCode).toBe(200);
    expect(issued.restore).not.toHaveBeenCalled();
    await app.close();
  });

  it.each([['window_not_found' as const], ['pane_not_found' as const]])(
    'returns 404 without claiming when the send target pane cannot be resolved (%s)',
    async (reason) => {
      const claimPendingAnswer = vi.fn(() => ticket());
      const sendSignal = vi.fn(async () => 'ok' as const);
      const app = buildApp([buildClaudeSource()], {}, {
        windowInputService: { sendSignal, resolvePaneIndex: async () => reason },
        interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer },
      });
      const res = await app.inject({
        method: 'POST',
        url: '/api/transcripts/window-signal',
        payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'answer', key: '1', toolUseId: TOOL_USE_ID, fingerprint: FINGERPRINT },
      });
      expect(res.statusCode).toBe(404);
      expect(claimPendingAnswer).not.toHaveBeenCalled();
      expect(sendSignal).not.toHaveBeenCalled();
      await app.close();
    },
  );

  it('returns 404 when the pane no longer exists', async () => {
    const app = buildApp([buildClaudeSource()], {}, { windowInputService: { sendSignal: async () => 'pane_not_found' } });
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-signal',
      payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'interrupt' },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('sends action:"interrupt" without a key and returns ok (interruptKey resolved server-side)', async () => {
    let received: { windowId: number; paneId: string; action: string; key: unknown } | null = null;
    const app = buildApp(
      [buildClaudeSource()],
      {},
      {
        windowInputService: {
          sendSignal: async (windowId: number, paneId: string, action: 'interrupt' | 'key', key?: unknown) => {
            received = { windowId, paneId, action, key };
            return 'ok';
          },
        },
      },
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-signal',
      payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'interrupt' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(received).toEqual({ windowId: 42, paneId: PANE_ID_WINDOW, action: 'interrupt', key: undefined });
    await app.close();
  });

  it('sends the given key for action:"key" and returns ok', async () => {
    let receivedKey: unknown = null;
    const app = buildApp(
      [buildClaudeSource()],
      {},
      {
        windowInputService: {
          sendSignal: async (_windowId: number, _paneId: string, _action: 'interrupt' | 'key', key?: unknown) => {
            receivedKey = key;
            return 'ok';
          },
        },
      },
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/transcripts/window-signal',
      payload: { windowId: 42, paneId: PANE_ID_WINDOW, action: 'key', key: 'C-c' },
    });
    expect(res.statusCode).toBe(200);
    expect(receivedKey).toBe('C-c');
    await app.close();
  });
});

describe('window routes: pane handle format follows the window mux kind', () => {
  const MISAO_PANE = 'p_01HZX3K9M2N4P5Q6R7S8T9V0WX';
  const misaoWindow = { muxRef: { kind: 'misao', workspace: 'w', window: 'w_01HZX3K9M2N4P5Q6R7S8T9V0WX' } };
  const tmuxWindow = { muxRef: { kind: 'tmux', workspace: 's', window: '0' } };

  it('window-input passes a misao pane handle through to the service', async () => {
    const sendInput = vi.fn(async () => 'ok' as const);
    const app = buildApp([buildClaudeSource()], {}, { windowRepo: { findById: () => misaoWindow as never }, windowInputService: { sendInput } });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-input', payload: { windowId: 42, paneId: MISAO_PANE, text: 'hi' } });
    expect(res.statusCode).toBe(200);
    expect(sendInput).toHaveBeenCalledWith(42, MISAO_PANE, 'hi', null);
    await app.close();
  });

  it('window-signal passes a misao pane handle, action and key through to the service', async () => {
    const sendSignal = vi.fn(async () => 'ok' as const);
    const app = buildApp([buildClaudeSource()], {}, { windowRepo: { findById: () => misaoWindow as never }, windowInputService: { sendSignal } });
    const interrupt = await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: { windowId: 42, paneId: MISAO_PANE, action: 'interrupt' } });
    const key = await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: { windowId: 42, paneId: MISAO_PANE, action: 'key', key: 'Escape' } });
    expect(interrupt.statusCode).toBe(200);
    expect(key.statusCode).toBe(200);
    expect(sendSignal).toHaveBeenNthCalledWith(1, 42, MISAO_PANE, 'interrupt', undefined);
    expect(sendSignal).toHaveBeenNthCalledWith(2, 42, MISAO_PANE, 'key', 'Escape');
    await app.close();
  });

  it('window-signal answer resolves the misao pane ordinal, consumes the question and sends the digit', async () => {
    const resolvePaneIndex = vi.fn(async () => 2);
    const sendAnswerKey = vi.fn(async () => 'ok' as const);
    const claimPendingAnswer = vi.fn(() => ticket());
    const app = buildApp([buildClaudeSource()], {}, {
      windowRepo: { findById: () => misaoWindow as never },
      windowInputService: { resolvePaneIndex, sendAnswerKey },
      interactionMonitor: { isAnswerClaimable: () => true, getPendingSnapshot: answerSnapshot, claimPendingAnswer },
    });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: { windowId: 42, paneId: MISAO_PANE, action: 'answer', key: '2', toolUseId: 'toolu_01ABC', fingerprint: FINGERPRINT } });
    expect(res.statusCode).toBe(200);
    expect(resolvePaneIndex).toHaveBeenCalledWith(42, MISAO_PANE);
    expect(claimPendingAnswer).toHaveBeenCalledWith(42, { toolUseId: 'toolu_01ABC', optionNumber: 2, paneIndex: 2 }, 5);
    expect(sendAnswerKey).toHaveBeenCalledWith(42, MISAO_PANE, '2');
    await app.close();
  });

  it('treats a window row without muxRef as tmux: %n passes, p_... is rejected', async () => {
    const legacy = { muxRef: undefined };
    const app = buildApp([buildClaudeSource()], {}, { windowRepo: { findById: () => legacy as never } });
    const ok = await app.inject({ method: 'POST', url: '/api/transcripts/window-input', payload: { windowId: 42, paneId: '%5', text: 'hi' } });
    const bad = await app.inject({ method: 'POST', url: '/api/transcripts/window-input', payload: { windowId: 42, paneId: MISAO_PANE, text: 'hi' } });
    expect(ok.statusCode).toBe(200);
    expect(bad.statusCode).toBe(400);
    await app.close();
  });

  it.each([
    ['window-input', { text: 'hi' }],
    ['window-signal', { action: 'interrupt' }],
  ])('%s rejects a misao pane handle for a tmux window', async (route, extra) => {
    const app = buildApp([buildClaudeSource()], {}, { windowRepo: { findById: () => tmuxWindow as never } });
    const res = await app.inject({ method: 'POST', url: `/api/transcripts/${route}`, payload: { windowId: 42, paneId: MISAO_PANE, ...extra } });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects a tmux pane handle for a misao window', async () => {
    const app = buildApp([buildClaudeSource()], {}, { windowRepo: { findById: () => misaoWindow as never } });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-input', payload: { windowId: 42, paneId: '%5', text: 'hi' } });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('rejects a malformed misao-looking handle', async () => {
    const app = buildApp([buildClaudeSource()], {}, { windowRepo: { findById: () => misaoWindow as never } });
    const res = await app.inject({ method: 'POST', url: '/api/transcripts/window-input', payload: { windowId: 42, paneId: 'p_short', text: 'hi' } });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});

describe('GET /api/transcripts/:agent/:id for a window on another server', () => {
  const AGENT_SERVER = { name: 'agent1', type: 'agent' } as unknown as ServerConfig;
  const SSH_SERVER = { name: 'ssh1', type: 'ssh' } as unknown as ServerConfig;

  function appFor(provider: TranscriptSourceProvider) {
    const windows: Record<number, Partial<Window>> = {
      10: { id: 10, serverName: 'agent1', workerType: 'claude' },
      11: { id: 11, serverName: 'ssh1', workerType: 'claude' },
    };
    const servers = [LOCAL_SERVER, AGENT_SERVER, SSH_SERVER];
    const app = Fastify();
    app.register(transcriptsRoutes, {
      sources: [buildClaudeSource({ readSession: () => ({ entries: [], nextOffset: 1, truncated: false, startOffset: 0, hasOlder: false }) })],
      sourceProvider: provider,
      serverRepo: { findByName: (name: string) => servers.find((s) => s.name === name) } as unknown as IServerRepository,
      transcriptPaneService: {} as unknown as TranscriptPaneService,
      windowSessionResolver: {} as unknown as WindowSessionResolver,
      windowInputService: {} as unknown as WindowInputService,
      windowRepo: { findById: (id: number) => windows[id] } as unknown as IWindowRepository,
      interactionMonitor: { getPendingSnapshot: () => undefined, clear: () => {} } as unknown as InteractionMonitor,
      isNotice: () => false,
      attachmentFoldersOfWindow: () => [],
      composeReferences: (text: string) => ({ text }),
    });
    return app;
  }

  const agentSource = (overrides: Partial<TranscriptSource> = {}): TranscriptSource => ({
    agentType: 'claude',
    readSession: async () => ({ entries: [], nextOffset: 77, truncated: false, startOffset: 0, hasOlder: false }),
    readSessionBefore: async () => ({ entries: [], prevOffset: 0, hasOlder: false }),
    getSessionTailState: async () => ({ state: 'unknown' as const, lastEntryTimestampMs: null }),
    ...overrides,
  }) as unknown as TranscriptSource;

  const providerFor = (sources: TranscriptSource[] | null): TranscriptSourceProvider => ({
    forServer: (server) => (server.name === 'agent1' ? sources : null),
    forConversation: () => null,
    readAttachment: async () => null,
  });

  it('reads from the window\'s server (the agent), not from the hub', async () => {
    const app = appFor(providerFor([agentSource()]));
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?offset=5&windowId=10` });
    expect(res.statusCode).toBe(200);
    expect(res.json().nextOffset).toBe(77);
  });

  it('keeps reading from the hub when no windowId is given', async () => {
    const app = appFor(providerFor([agentSource()]));
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().nextOffset).toBe(1);
  });

  it('answers 501 unsupported_server when the window\'s server has no readable conversation logs', async () => {
    const app = appFor({ forServer: () => null, forConversation: () => null, readAttachment: async () => null });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=11` });
    expect(res.statusCode).toBe(501);
    expect(res.json()).toEqual({ error: 'unsupported_server' });
  });

  it('answers 503 agent_unreachable when the agent cannot be reached', async () => {
    const app = appFor(providerFor([agentSource({ readSession: async () => { throw new AgentUnreachableError('agent1', 'timeout'); } })]));
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?offset=5&windowId=10` });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'agent_unreachable' });
  });

  it('answers 501 agent_outdated when the agent has no transcript API', async () => {
    const app = appFor(providerFor([agentSource({ readSessionBefore: async () => { throw new TranscriptAgentOutdatedError('agent1'); } })]));
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?before=5&windowId=10` });
    expect(res.statusCode).toBe(501);
    expect(res.json()).toEqual({ error: 'agent_outdated' });
  });

  it('answers 404 for a windowId whose window does not exist, without falling back to the hub\'s own logs', async () => {
    const app = appFor(providerFor([agentSource()]));
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=99` });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Window not found' });
  });

  it('answers 501 unsupported_server when the window\'s server no longer exists', async () => {
    const windowOnGoneServer = { id: 12, serverName: 'gone', workerType: 'claude' };
    const app = Fastify();
    app.register(transcriptsRoutes, {
      sources: [buildClaudeSource()],
      sourceProvider: providerFor([agentSource()]),
      serverRepo: { findByName: () => undefined } as unknown as IServerRepository,
      transcriptPaneService: {} as unknown as TranscriptPaneService,
      windowSessionResolver: {} as unknown as WindowSessionResolver,
      windowInputService: {} as unknown as WindowInputService,
      windowRepo: { findById: () => windowOnGoneServer } as unknown as IWindowRepository,
      interactionMonitor: {} as unknown as InteractionMonitor,
      isNotice: () => false,
      attachmentFoldersOfWindow: () => [],
      composeReferences: (text: string) => ({ text }),
    });
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=12` });
    expect(res.statusCode).toBe(501);
    expect(res.json()).toEqual({ error: 'unsupported_server' });
  });

  it('builds the response from known fields only: hub-owned fields a source tries to smuggle in are not passed on', async () => {
    const forged = {
      entries: [], nextOffset: 3, truncated: false, startOffset: 0, hasOlder: false,
      pendingInteraction: true, pendingQuestion: { questions: [], openedAt: 1 }, extra: 'x',
    };
    const app = appFor(providerFor([agentSource({ readSession: async () => forged as never, readSessionBefore: async () => ({ ...forged, prevOffset: 0 }) as never })]));

    const read = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?offset=0&windowId=10` });
    // pendingInteraction is the hub's own verdict (no pending signal here -> false), never the source's `true`.
    expect(Object.keys(read.json()).sort()).toEqual(['entries', 'hasOlder', 'nextOffset', 'pendingInteraction', 'startOffset', 'truncated']);
    expect(read.json().pendingInteraction).toBe(false);
    const before = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?before=5&windowId=10` });
    expect(Object.keys(before.json()).sort()).toEqual(['entries', 'hasOlder', 'prevOffset']);
  });

  it('answers 502 agent_bad_response when the agent\'s answer does not match the contract', async () => {
    const app = appFor(providerFor([agentSource({ readSession: async () => { throw new TranscriptAgentBadResponseError('agent1', '/x'); } })]));
    const res = await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?offset=5&windowId=10` });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'agent_bad_response' });
  });
});

describe('window subagent API', () => {
  it('reads only the resolved parent and rejects stale parent selections', async () => {
    const readSubagent = vi.fn(() => ({ entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false }));
    const source = buildClaudeSource({
      listSubagents: () => [{ id: 'a123', name: 'worker', description: 'test', agentType: 'Explore', model: null, status: 'unknown', toolUseId: null, startedAtMs: null }],
      readSubagent,
    });
    const app = buildApp([source], {}, { windowSessionResolver: { resolve: async () => ({ resolved: true, agentType: 'claude', sessionId: SID, paneId: PANE_ID, agentDetected: true }) } });
    const list = await app.inject({ method: 'GET', url: '/api/transcripts/windows/10/subagents' });
    expect(list.statusCode).toBe(200);
    expect(list.json().sessionId).toBe(SID);
    const stale = await app.inject({ method: 'GET', url: '/api/transcripts/windows/10/subagents/a123/entries?sessionId=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' });
    expect(stale.statusCode).toBe(409);
    expect(readSubagent).not.toHaveBeenCalled();
    const result = await app.inject({ method: 'GET', url: `/api/transcripts/windows/10/subagents/a123/entries?sessionId=${SID}&before=12` });
    expect(result.statusCode).toBe(200);
    expect(readSubagent).toHaveBeenCalledWith(SID, 'a123', undefined, 12);
    await app.close();
  });

  it('re-resolves a cached parent when the list request names a different session', async () => {
    const OTHER = '22222222-2222-2222-2222-222222222222';
    const source = buildClaudeSource({ listSubagents: () => [], readSubagent: () => null });
    let parent = SID;
    const resolve = vi.fn(async () => ({ resolved: true as const, agentType: 'claude', sessionId: parent, paneId: PANE_ID, agentDetected: true }));
    const app = buildApp([source], {}, { windowSessionResolver: { resolve } });
    await app.inject({ method: 'GET', url: `/api/transcripts/windows/10/subagents?sessionId=${SID}` });
    parent = OTHER;
    const response = await app.inject({ method: 'GET', url: `/api/transcripts/windows/10/subagents?sessionId=${OTHER}` });
    expect(response.json().sessionId).toBe(OTHER);
    expect(resolve).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it('reuses the recent parent resolution while polling and re-checks when the window link changes', async () => {
    const OTHER = '22222222-2222-2222-2222-222222222222';
    const readSubagent = vi.fn(() => ({ entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false }));
    const source = buildClaudeSource({ listSubagents: () => [], readSubagent });
    let parent = SID;
    const resolve = vi.fn(async () => ({ resolved: true as const, agentType: 'claude', sessionId: parent, paneId: PANE_ID, agentDetected: true }));
    const window = { id: 10, serverName: LOCAL_SERVER.name, agentSessionId: SID, taskId: null } as unknown as Window;
    const app = buildApp([source], {}, { windowSessionResolver: { resolve }, windowRepo: { findById: () => window } });
    const poll = () => app.inject({ method: 'GET', url: `/api/transcripts/windows/10/subagents/a123/entries?sessionId=${SID}&offset=0` });

    expect((await app.inject({ method: 'GET', url: '/api/transcripts/windows/10/subagents' })).statusCode).toBe(200);
    expect((await poll()).statusCode).toBe(200);
    expect((await poll()).statusCode).toBe(200);
    expect(resolve).toHaveBeenCalledOnce();
    expect(readSubagent).toHaveBeenCalledTimes(2);

    // The window's own link moved to another session (SessionStart hook): the cached parent is not used.
    parent = OTHER;
    window.agentSessionId = OTHER;
    const changed = await poll();
    expect(changed.statusCode).toBe(409);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(readSubagent).toHaveBeenCalledTimes(2);
    await app.close();
  });

  function pollingApp(agentSessionId: string | null) {
    const listSubagents = vi.fn((_sessionId: string) => []);
    const readSubagent = vi.fn(() => ({ entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false }));
    const source = buildClaudeSource({ listSubagents, readSubagent });
    const state = { parent: SID };
    const resolve = vi.fn(async () => ({ resolved: true as const, agentType: 'claude', sessionId: state.parent, paneId: PANE_ID, agentDetected: true }));
    const window = { id: 10, serverName: LOCAL_SERVER.name, agentSessionId, taskId: null } as unknown as Window;
    const app = buildApp([source], {}, { windowSessionResolver: { resolve }, windowRepo: { findById: () => window } });
    const list = async () => (await app.inject({ method: 'GET', url: '/api/transcripts/windows/10/subagents' })).json().sessionId;
    const read = async (sessionId: string) =>
      (await app.inject({ method: 'GET', url: `/api/transcripts/windows/10/subagents/a123/entries?sessionId=${sessionId}&offset=0` })).statusCode;
    return { app, state, window, resolve, listSubagents, readSubagent, list, read };
  }

  it('with a DB agentSessionId, reuses the parent across list polls for the long TTL and re-resolves on a link change', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const OTHER = '22222222-2222-2222-2222-222222222222';
      const t = pollingApp(SID);

      // Polling every 5 s within the TTL: one resolution, children read each time.
      expect(await t.list()).toBe(SID);
      vi.advanceTimersByTime(5000);
      expect(await t.list()).toBe(SID);
      vi.advanceTimersByTime(5000);
      expect(await t.list()).toBe(SID);
      expect(t.resolve).toHaveBeenCalledOnce();
      expect(t.listSubagents).toHaveBeenCalledTimes(3);

      // A DB link change (SessionStart hook) is picked up on the next poll, inside the TTL.
      t.state.parent = OTHER;
      t.window.agentSessionId = OTHER;
      expect(await t.list()).toBe(OTHER);
      expect(t.resolve).toHaveBeenCalledTimes(2);
      expect(t.listSubagents).toHaveBeenLastCalledWith(OTHER);
      await t.app.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('without a DB link, re-resolves the parent on every 5 s list poll so a parent change shows within one poll', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const OTHER = '22222222-2222-2222-2222-222222222222';
      const t = pollingApp(null);

      expect(await t.list()).toBe(SID);
      // Child conversation polls (2 s) inside the short TTL reuse the resolution.
      vi.advanceTimersByTime(2000);
      expect(await t.read(SID)).toBe(200);
      expect(t.resolve).toHaveBeenCalledOnce();

      // The parent changes with no DB link change: the next list poll (5 s) already shows it.
      t.state.parent = OTHER;
      vi.advanceTimersByTime(3000);
      expect(await t.list()).toBe(OTHER);
      expect(t.resolve).toHaveBeenCalledTimes(2);
      expect(t.listSubagents).toHaveBeenLastCalledWith(OTHER);
      // The old parent's child is refused instead of being read.
      expect(await t.read(SID)).toBe(409);
      expect(t.readSubagent).toHaveBeenCalledTimes(1);
      await t.app.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the short TTL when the resolved parent differs from the DB agentSessionId', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const OTHER = '22222222-2222-2222-2222-222222222222';
      const t = pollingApp(OTHER); // The DB names OTHER, but the resolver falls back to SID.

      expect(await t.list()).toBe(SID);
      vi.advanceTimersByTime(5000);
      expect(await t.list()).toBe(SID);
      expect(t.resolve).toHaveBeenCalledTimes(2);
      await t.app.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
