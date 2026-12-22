import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import webhookRoutes from '../notifications/webhooks';
import transcriptsRoutes from './routes';
import { InteractionMonitor } from '../notifications/InteractionMonitor';
import { createTokenVerifier } from '../servers/auth/tokenAuth';
import { HostTranscriptSourceProvider } from './sources/TranscriptSourceProvider';
import type { SessionTailState, TranscriptSource } from './sources/TranscriptSource';
import type { IWindowRepository, Window } from '../windows/Window';
import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { SqliteTaskRepository } from '../tasks/SqliteTaskRepository';
import type { WindowInputService } from './WindowInputService';
import type { TranscriptPaneService } from './TranscriptPaneService';
import type { WindowSessionResolver } from './WindowSessionResolver';

/**
 * The question's identity end to end, with the real monitor behind both routes: the hook's body (webhook) -> the monitor -> the chat's
 * read (the route) -> the answer (the route) -> the transcript closing it. Only the host (panes, screens, the transcript file) is faked.
 */
const TOKEN = 'wh';
const SID = '11111111-1111-1111-1111-111111111111';
const PANE = '%3';
const WINDOW: Window = {
  id: 7, ownerType: 'project', projectId: 1, taskId: null, serverName: 'local', tmuxTarget: 'azito:agent-1.1', label: 'agent-1', labelSource: 'auto',
  isPrimary: false, windowType: 'agent', workerType: 'claude', workerModel: null, agentSessionId: null, launchCommand: null, workingDirectory: null,
  paneLayout: null, sleeping: false, createdAt: '2026-01-01T00:00:00Z',
};
const HOOK_TARGET = { serverName: 'local', sessionName: 'azito', windowIndex: 1, windowName: 'agent-1', paneIndex: 1 };
const questions = [{ question: 'どれ?', multiSelect: false, options: [{ label: 'はい' }, { label: 'いいえ' }] }];
const content = { toolName: 'AskUserQuestion', questions };

describe('a question\'s identity from the hook to the answer', () => {
  let app: FastifyInstance;
  let tail: SessionTailState;
  let sendSignal: ReturnType<typeof vi.fn>;
  let monitor: InteractionMonitor;

  async function start(): Promise<void> {
    const windowRepo = { findAll: () => [WINDOW], findById: (id: number) => (id === WINDOW.id ? WINDOW : undefined) } as unknown as IWindowRepository;
    monitor = new InteractionMonitor(windowRepo);
    sendSignal = vi.fn(async () => 'ok' as const);
    const source = {
      agentType: 'claude', listSessions: async () => [], readSessionBefore: async () => null, getSessionCwd: async () => null,
      readSession: async () => ({ entries: [], nextOffset: 1, truncated: false, startOffset: 0, hasOlder: false }),
      getSessionTailState: async () => tail,
    } as unknown as TranscriptSource;
    const server = { name: 'local', type: 'local' } as unknown as ServerConfig;
    app = Fastify();
    await app.register(webhookRoutes, {
      taskRepo: {} as unknown as SqliteTaskRepository, verifyToken: createTokenVerifier(TOKEN), resolveServerName: (n) => n,
      recordAgentActivity: vi.fn(), recordInteractionSignal: (signal) => monitor.recordSignal(signal), releaseInteraction: (signal) => { monitor.releaseOnAgentProgress(signal); },
      recordSubagentSignal: vi.fn(), misao: { resolvePane: vi.fn().mockResolvedValue(null), recordAgentActivity: vi.fn() },
    });
    await app.register(transcriptsRoutes, {
      sources: [source], sourceProvider: new HostTranscriptSourceProvider([source], { getAgentTransport: (): never => { throw new Error('none'); } }),
      serverRepo: { findByName: () => server } as unknown as IServerRepository, transcriptPaneService: {} as unknown as TranscriptPaneService,
      windowSessionResolver: {} as unknown as WindowSessionResolver, windowRepo,
      windowInputService: {
        resolvePaneIndex: async () => 1, verifyQuestionScreen: async () => 'question_screen', sendSignal,
        findQuestionPicker: async () => ({ kind: 'picker', paneIndex: 1 }),
      } as unknown as WindowInputService,
      interactionMonitor: monitor,
    });
    await app.ready();
  }

  const hook = (body: Record<string, unknown>) => app.inject({
    method: 'POST', url: '/api/webhooks/agent-interaction', headers: { authorization: `Bearer ${TOKEN}` }, payload: { ...HOOK_TARGET, event: 'open', ...body },
  });
  const read = async () => (await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` })).json();
  const answer = (toolUseId: unknown, key = '2') => app.inject({
    method: 'POST', url: '/api/transcripts/window-signal', payload: { windowId: 7, paneId: PANE, action: 'answer', key, toolUseId },
  });

  afterEach(async () => { await app.close(); });

  it('the ID the hook sent reaches the card, and only that ID answers it', async () => {
    tail = { state: 'in_progress', lastEntryTimestampMs: null };
    await start();
    await hook({ content, toolUseId: 'toolu_A' });
    expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: true });

    expect((await answer('toolu_other')).statusCode).toBe(409);
    expect(sendSignal).not.toHaveBeenCalled();
    expect((await answer('toolu_A')).statusCode).toBe(200);
    expect(sendSignal).toHaveBeenCalledWith(7, PANE, 'key', '2');
    expect((await answer('toolu_A')).statusCode).toBe(409);
  });

  it('a second question of another ID in the same pane replaces the first, and the first card cannot answer it', async () => {
    tail = { state: 'in_progress', lastEntryTimestampMs: null };
    await start();
    await hook({ content, toolUseId: 'toolu_A' });
    await hook({ content: { ...content, questions: [{ ...questions[0], question: '次は?' }] }, toolUseId: 'toolu_B' });
    expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_B', questions: [{ question: '次は?' }] });
    expect((await answer('toolu_A')).statusCode).toBe(409);
    expect(sendSignal).not.toHaveBeenCalled();
  });

  it('a signal with no content and no ID in between neither takes over nor ruins the question (the card keeps its ID)', async () => {
    tail = { state: 'in_progress', lastEntryTimestampMs: null };
    await start();
    await hook({ content, toolUseId: 'toolu_A' });
    await hook({});
    expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: true });
  });

  it('an older hook (no ID) is shown but cannot be answered, whatever ID the client names', async () => {
    tail = { state: 'in_progress', lastEntryTimestampMs: null };
    await start();
    await hook({ content });
    expect((await read()).pendingQuestion).toMatchObject({ answerable: false, terminalOnlyReason: 'unidentified' });
    expect((await read()).pendingQuestion).not.toHaveProperty('toolUseId');
    expect((await answer('toolu_A')).statusCode).toBe(409);
    expect(sendSignal).not.toHaveBeenCalled();
  });

  it('a tool_result with its ID closes it', async () => {
    tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: [], open: { toolUseId: 'toolu_A', input: { questions } } } };
    await start();
    await hook({ content, toolUseId: 'toolu_A' });
    expect((await read()).pendingInteraction).toBe(true);

    tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: ['toolu_A'], open: null } };
    const closed = await read();
    expect(closed.pendingInteraction).toBe(false);
    expect(closed.pendingQuestion).toBeUndefined();
    expect((await answer('toolu_A')).statusCode).toBe(409);
  });

  it('a hub that lost its memory takes the open question from the transcript, answerable by its ID', async () => {
    tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: [], open: { toolUseId: 'toolu_R', input: { questions } } } };
    await start();
    expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_R', answerable: true });
    expect((await answer('toolu_R', '1')).statusCode).toBe(200);
    expect(sendSignal).toHaveBeenCalledWith(7, PANE, 'key', '1');
  });
});
