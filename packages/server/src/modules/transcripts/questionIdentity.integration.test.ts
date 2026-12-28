import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { WindowInputService } from './WindowInputService';
import type { TranscriptPaneService } from './TranscriptPaneService';
import type { WindowSessionResolver } from './WindowSessionResolver';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { IMuxClient } from '../tmux/IMuxClient';
import type { MuxPaneInfo } from '@azito/shared';
import { readQuestionPicker } from './pickerReader';
import type { SequenceKey } from './answerSequence';
import { FakeAskPanel } from './fakeAskPanel';

/**
 * The question end to end, with the real monitor behind both routes: the hook's body (webhook) -> the monitor -> the look at the screen -> the chat's
 * read (the route, with the picker read from the screen and its fingerprint) -> the answer (the route, with the fingerprint) -> the check of the screen
 * just before the digit -> the transcript closing it. The real `WindowInputService` reads the screens; only the host (panes, what they show, the
 * transcript file) is faked. The ID follows the question (closing it); the screen decides what an answer is sent to.
 */
const TOKEN = 'wh';
const SID = '11111111-1111-1111-1111-111111111111';
const PANE = '%3';
const WINDOW: Window = {
  id: 7, ownerType: 'project', projectId: 1, taskId: null, serverName: 'local', tmuxTarget: 'azito:agent-1.1', label: 'agent-1', labelSource: 'auto',
  isPrimary: false, windowType: 'agent', workerType: 'claude', workerModel: null, agentSessionId: null, launchCommand: null, workingDirectory: null,
  paneLayout: null, sleeping: false, messagingEnabled: false, createdAt: '2026-01-01T00:00:00Z',
};
const HOOK_TARGET = { serverName: 'local', sessionName: 'azito', windowIndex: 1, windowName: 'agent-1', paneIndex: 1 };
const questions = [{ question: 'どれ?', multiSelect: false, options: [{ label: 'はい', description: '進める' }, { label: 'いいえ' }] }];
const content = { toolName: 'AskUserQuestion', questions };
const otherQuestions = [{ question: '次は何をしますか?', multiSelect: false, options: [{ label: '実装' }, { label: '調査' }] }];
const otherContent = { toolName: 'AskUserQuestion', questions: otherQuestions };

/** A picker as Claude Code draws it (the shape of the captured fixtures): the rule above, the options, the rule before the last row, the key hint last. */
function pickerScreen(items: typeof questions, { cursor = 0, width = 60, header = ' ☐ 質問' }: { cursor?: number; width?: number; header?: string } = {}): string {
  const rule = '─'.repeat(width);
  const [{ question, options }] = items;
  const rows = options.flatMap((option, i) => [`${i === cursor ? '❯' : ' '} ${i + 1}. ${option.label}`, ...('description' in option && typeof option.description === 'string' ? [`     ${option.description}`] : [])]);
  return ['❯ AskUserQuestion を使って質問してください。', rule, header, '', question, '', ...rows, `  ${options.length + 1}. Type something.`, rule, `  ${options.length + 2}. Chat about this`, '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
}
const IDLE_SCREEN = '──────────────\n❯\n──────────────\nbypass permissions on';
const WORKING_SCREEN = '✻ Running hooks… (3s · esc to interrupt)\n\n──────────────\n❯\n──────────────\nbypass permissions on';
const call = (toolUseId: string, input: { questions: typeof questions }) => ({ toolUseId, input });

describe('a question\'s identity from the hook to the answer', () => {
  let app: FastifyInstance;
  let tail: SessionTailState;
  let monitor: InteractionMonitor;
  /** What each pane of the window shows, by pane id; the keys that were sent, in order. */
  let screens: Record<string, string>;
  let keys: Array<{ paneId: string; key: string }>;
  /** The foreground command of every pane (the agent, or a shell once it died). */
  let foreground: string;
  /** What a key does to the screen. */
  let onKey: (key: string) => void;
  /** The conversation the window is in now. */
  let currentSession: string;

  function pane(paneId: string, paneIndex: number): MuxPaneInfo {
    return { paneId, sessionName: 'azito', windowIndex: 1, windowName: 'agent-1', paneIndex, currentPath: '/tmp', currentCommand: 'claude' } as MuxPaneInfo;
  }

  async function start(paneList: MuxPaneInfo[] = [pane(PANE, 1)]): Promise<void> {
    screens = Object.fromEntries(paneList.map((p) => [p.paneId, pickerScreen(questions)]));
    keys = [];
    foreground = 'claude';
    onKey = () => undefined;
    currentSession = SID;
    const windowRepo = { findAll: () => [WINDOW], findById: (id: number) => (id === WINDOW.id ? WINDOW : undefined) } as unknown as IWindowRepository;
    monitor = new InteractionMonitor(windowRepo);
    const server = { name: 'local', type: 'local' } as unknown as ServerConfig;
    const driver = {
      caps: { copyMode: false },
      listAllPanes: async () => paneList,
      paneCommandByHandle: async () => foreground,
      panePidByHandle: async () => null,
      captureScreen: async (_server: unknown, handle: string) => ({ code: 0, stderr: '', stdout: screens[handle] ?? '' }),
      isPaneInModeByHandle: async () => false,
      sendKeysToHandle: async (_server: unknown, handle: string, sent: string[]) => {
        for (const key of sent) { keys.push({ paneId: handle, key }); onKey(key); }
      },
    } as unknown as IMuxClient;
    const windowInputService = new WindowInputService(
      windowRepo, { resolve: () => driver, resolveKind: () => driver } as unknown as MuxDriverRegistry,
      { findByName: () => server } as unknown as IServerRepository, { getTransport: () => ({ listProcesses: async () => [] }) } as unknown as TransportFactory,
    );
    const source = {
      agentType: 'claude', listSessions: async () => [], readSessionBefore: async () => null, getSessionCwd: async () => null,
      readSession: async () => ({ entries: [], nextOffset: 1, truncated: false, startOffset: 0, hasOlder: false }),
      getSessionTailState: async () => tail,
    } as unknown as TranscriptSource;
    app = Fastify();
    await app.register(webhookRoutes, {
      taskRepo: {} as unknown as SqliteTaskRepository, verifyToken: createTokenVerifier(TOKEN), resolveServerName: (n) => n,
      recordAgentActivity: vi.fn(), recordInteractionSignal: (signal) => monitor.recordSignal(signal), releaseInteraction: (signal) => { monitor.releaseOnAgentProgress(signal); },
      recordSubagentSignal: vi.fn(), misao: { resolvePane: vi.fn().mockResolvedValue(null), recordAgentActivity: vi.fn() },
    });
    await app.register(transcriptsRoutes, {
      sources: [source], sourceProvider: new HostTranscriptSourceProvider([source], { getAgentTransport: (): never => { throw new Error('none'); } }),
      serverRepo: { findByName: () => server } as unknown as IServerRepository, transcriptPaneService: {} as unknown as TranscriptPaneService,
      windowSessionResolver: { resolve: async () => ({ resolved: true, agentType: 'claude', sessionId: currentSession, paneId: PANE, agentDetected: true }) } as unknown as WindowSessionResolver,
      windowRepo, windowInputService, interactionMonitor: monitor, isNotice: () => false, attachmentFoldersOfWindow: () => [], composeReferences: (text) => ({ text }),
    });
    await app.ready();
  }

  const hook = (body: Record<string, unknown>) => app.inject({
    method: 'POST', url: '/api/webhooks/agent-interaction', headers: { authorization: `Bearer ${TOKEN}` }, payload: { ...HOOK_TARGET, event: 'open', ...body },
  });
  const read = async () => (await app.inject({ method: 'GET', url: `/api/transcripts/claude/${SID}?windowId=7` })).json();
  /** The fingerprint of the picker `screen` shows: what the card was shown with. */
  const fingerprintOf = (screen: string): string => (readQuestionPicker(screen) as { fingerprint: string }).fingerprint;
  const answer = (toolUseId: unknown, key = '2', fingerprint: string = fingerprintOf(pickerScreen(questions))) => app.inject({
    method: 'POST', url: '/api/transcripts/window-signal', payload: { windowId: 7, paneId: PANE, action: 'answer', key, toolUseId, fingerprint },
  });

  afterEach(async () => { await app.close(); });

  it('the picker read from the screen reaches the card with its fingerprint, and the ID the hook sent only follows the question', async () => {
    tail = { state: 'in_progress', lastEntryTimestampMs: null };
    await start();
    await hook({ content, toolUseId: 'toolu_A' });
    const card = (await read()).pendingQuestion;
    expect(card).toMatchObject({
      toolUseId: 'toolu_A',
      answerable: true,
      screen: { header: '質問', question: 'どれ?', options: [{ number: 1, label: 'はい', description: '進める' }, { number: 2, label: 'いいえ', description: null }], fingerprint: fingerprintOf(pickerScreen(questions)) },
    });
    expect(card.screen).not.toHaveProperty('shape');

    expect((await answer('toolu_other')).statusCode).toBe(409);
    expect(keys).toEqual([]);
    expect((await answer('toolu_A')).statusCode).toBe(200);
    expect(keys).toEqual([{ paneId: PANE, key: '2' }]);
    expect((await answer('toolu_A')).statusCode).toBe(409);
  });

  it('a second question of another ID in the same pane replaces the first, and the first card cannot answer it', async () => {
    tail = { state: 'in_progress', lastEntryTimestampMs: null };
    await start();
    await hook({ content, toolUseId: 'toolu_A' });
    await hook({ content: { ...content, questions: [{ ...questions[0], question: '次は?' }] }, toolUseId: 'toolu_B' });
    expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_B', questions: [{ question: '次は?' }] });
    expect((await answer('toolu_A')).statusCode).toBe(409);
    expect(keys).toEqual([]);
  });

  it('a signal with no content and no ID in between neither takes over nor ruins the question (the card keeps its ID)', async () => {
    tail = { state: 'in_progress', lastEntryTimestampMs: null };
    await start();
    await hook({ content, toolUseId: 'toolu_A' });
    await hook({});
    expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: true });
  });

  it('an older hook (no ID) is answerable from the screen: the card has no ID, the answer carries none, and an ID the client names does not match', async () => {
    tail = { state: 'in_progress', lastEntryTimestampMs: null };
    await start();
    await hook({ content });
    const card = (await read()).pendingQuestion;
    expect(card).toMatchObject({ answerable: true, screen: { question: 'どれ?' } });
    expect(card).not.toHaveProperty('toolUseId');
    expect((await answer('toolu_A')).statusCode).toBe(409);
    expect(keys).toEqual([]);
    expect((await answer(undefined)).statusCode).toBe(200);
    expect(keys).toEqual([{ paneId: PANE, key: '2' }]);
  });

  it('a bare signal (no content, no ID) shows the picker read from the screen, and can be answered', async () => {
    tail = { state: 'in_progress', lastEntryTimestampMs: null };
    await start();
    await hook({});
    expect((await read()).pendingQuestion).toMatchObject({ questions: [], answerable: true, screen: { question: 'どれ?' } });
    expect((await answer(undefined, '1')).statusCode).toBe(200);
    expect(keys).toEqual([{ paneId: PANE, key: '1' }]);
  });

  it('a tool_result with its ID closes it', async () => {
    tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: [], unanswered: [call('toolu_A', { questions })], truncated: false } };
    await start();
    await hook({ content, toolUseId: 'toolu_A' });
    expect((await read()).pendingInteraction).toBe(true);

    tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: ['toolu_A'], unanswered: [], truncated: false } };
    const closed = await read();
    expect(closed.pendingInteraction).toBe(false);
    expect(closed.pendingQuestion).toBeUndefined();
    expect((await answer('toolu_A')).statusCode).toBe(409);
  });

  it('a hub that lost its memory ties the one waiting call to the picker on screen, answerable', async () => {
    tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: [], unanswered: [call('toolu_R', { questions })], truncated: false } };
    await start();
    expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_R', answerable: true, screen: { question: 'どれ?' } });
    expect((await answer('toolu_R', '1')).statusCode).toBe(200);
    expect(keys).toEqual([{ paneId: PANE, key: '1' }]);
  });

  describe('the picker on screen is what an answer is checked against', () => {
    it('two questions waiting in the transcript (asked in one message, or one abandoned): no ID is tied to the screen, nothing is taken up', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: [], unanswered: [call('toolu_B', { questions: otherQuestions }), call('toolu_A', { questions })], truncated: false } };
      await start();
      const body = await read();
      expect(body.pendingQuestion).toBeUndefined();
      expect(body.pendingInteraction).toBe(false);
    });

    it('does not close the question the screen shows because another one is also waiting after it', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: [], unanswered: [call('toolu_A', { questions }), call('toolu_B', { questions: otherQuestions })], truncated: false } };
      await start();
      await hook({ content, toolUseId: 'toolu_A' });
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: true });
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: true });
      expect((await answer('toolu_A', '1')).statusCode).toBe(200);
      expect(keys).toEqual([{ paneId: PANE, key: '1' }]);
    });

    it('still sends when only the cursor moved since the card was shown (the user pressed an arrow key in the terminal)', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      await hook({ content, toolUseId: 'toolu_A' });
      await read();
      screens[PANE] = pickerScreen(questions, { cursor: 1 });
      expect((await answer('toolu_A', '1')).statusCode).toBe(200);
      expect(keys).toEqual([{ paneId: PANE, key: '1' }]);
    });

    it('sends nothing when the picker on screen is another question\'s (the card of A while B is drawn), hands back what the screen shows, and the next answer carries the new fingerprint', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      await hook({ content, toolUseId: 'toolu_A' });
      await read();
      const shownBefore = fingerprintOf(pickerScreen(questions));
      screens[PANE] = pickerScreen(otherQuestions);
      const res = await answer('toolu_A', '1', shownBefore);
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('question_screen_changed');
      expect(res.json().pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: true, screen: { question: '次は何をしますか?', fingerprint: fingerprintOf(pickerScreen(otherQuestions)) } });
      expect(keys).toEqual([]);
      // The next read says the same (the monitor keeps what the answer's look read), and the card then answers the picker it now shows.
      expect((await read()).pendingQuestion.screen.question).toBe('次は何をしますか?');
      expect((await answer('toolu_A', '2', fingerprintOf(pickerScreen(otherQuestions)))).statusCode).toBe(200);
      expect(keys).toEqual([{ paneId: PANE, key: '2' }]);
    });

    it.each([
      ['one character of an option\'s text', pickerScreen([{ ...questions[0], options: [{ label: 'はい。', description: '進める' }, { label: 'いいえ' }] }])],
      ['the options in another order', pickerScreen([{ ...questions[0], options: [...questions[0].options].reverse() }])],
      ['another number of options', pickerScreen([{ ...questions[0], options: [...questions[0].options, { label: 'たぶん' }] }])],
      ['another width of the pane', pickerScreen(questions, { width: 80 })],
      ['the question text', pickerScreen([{ ...questions[0], question: 'どれ？' }])],
    ])('sends nothing when the screen differs from what the card showed in %s', async (_name, other) => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      await hook({ content, toolUseId: 'toolu_A' });
      await read();
      screens[PANE] = other;
      expect((await answer('toolu_A')).json().error).toBe('question_screen_changed');
      expect(keys).toEqual([]);
    });

    it('sends nothing, and says the screen could not be read, for a picker that cannot be read (a numbering that skips)', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      await hook({ content, toolUseId: 'toolu_A' });
      await read();
      screens[PANE] = pickerScreen(questions).replace('  2. いいえ', '  3. いいえ');
      const res = await answer('toolu_A');
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ error: 'question_screen_unreadable' });
      expect(keys).toEqual([]);
    });

    it('does not offer Type something. or Chat about this as an answer: the digits after the options are refused', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      await hook({ content, toolUseId: 'toolu_A' });
      expect((await read()).pendingQuestion.screen.options).toHaveLength(2);
      for (const key of ['3', '4', '9']) {
        const res = await answer('toolu_A', key);
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: 'option_out_of_range' });
      }
      expect(keys).toEqual([]);
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: true });
    });

    it.each([
      ['several questions (tabs and a Submit step)', ' ← ☐ 質問  ☐ 別  ✔ Submit →', 'multiple_questions'],
      ['a header the picker draws when it was answered', ' ☒ 質問', 'screen_unreadable'],
    ])('does not offer a picker of %s for answering: the card points to the terminal and an answer is refused', async (_name, header, reason) => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      screens[PANE] = pickerScreen(questions, { header });
      await hook({ content, toolUseId: 'toolu_A' });
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: false, terminalOnlyReason: reason, questions: [{ question: 'どれ?' }] });
      expect((await answer('toolu_A', '1', fingerprintOf(screens[PANE]))).statusCode).toBe(409);
      expect(keys).toEqual([]);
    });

    it('does not offer a multi-select picker (check boxes on the rows), nor a question the hook says is multi-select', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      screens[PANE] = pickerScreen([{ ...questions[0], options: [{ label: '[ ] はい', description: '進める' }, { label: '[ ] いいえ' }] }]);
      await hook({ content, toolUseId: 'toolu_A' });
      expect((await read()).pendingQuestion).toMatchObject({ answerable: false, terminalOnlyReason: 'multi_select' });
      expect((await answer('toolu_A', '1', fingerprintOf(screens[PANE]))).statusCode).toBe(409);

      await start();
      screens[PANE] = pickerScreen(questions);
      await hook({ content: { ...content, questions: [{ ...questions[0], multiSelect: true }] }, toolUseId: 'toolu_B' });
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_B', answerable: false, terminalOnlyReason: 'multi_select' });
      expect(keys).toEqual([]);
    });

    describe('all of the questions at once (the panel of Claude Code 2.1.355 and later)', () => {
      const set = { toolName: 'AskUserQuestion', questions: [
        { question: 'どの季節?', header: '季節', multiSelect: false, options: [{ label: '春' }, { label: '夏', description: '暑い' }] },
        { question: 'どの飲み物?', header: '飲み物', multiSelect: true, options: [{ label: '水' }, { label: 'お茶' }, { label: 'コーヒー' }] },
      ] };
      const answerSet = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/transcripts/window-signal', payload: { windowId: WINDOW.id, paneId: PANE, action: 'answer_set', toolUseId: 'toolu_S', ...payload } });

      async function openSet(): Promise<FakeAskPanel> {
        tail = { state: 'in_progress', lastEntryTimestampMs: null };
        await start();
        const panel = new FakeAskPanel(set);
        const draw = () => { screens[PANE] = panel.submitted ? WORKING_SCREEN : panel.render(); };
        onKey = (key) => { panel.press(key as SequenceKey); draw(); };
        draw();
        await hook({ content: set, toolUseId: 'toolu_S' });
        expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_S', answerable: true, answersAsSet: true, questions: set.questions });
        return panel;
      }

      it('answers them all, submits, and closes the question; a second send is refused', async () => {
        const panel = await openSet();
        expect((await answerSet({ answers: [[2], [1, 3]] })).statusCode).toBe(200);
        expect(panel.submitted).toEqual([[2], [1, 3]]);
        expect((await read()).pendingInteraction).toBe(false);
        expect((await answerSet({ answers: [[2], [1, 3]] })).statusCode).toBe(409);
      });

      it('presses nothing for answers that do not fit the questions, another question, or a single digit', async () => {
        await openSet();
        for (const answers of [[[1]], [[1], []], [[1, 2], [1]], [[3], [1]], [[1], [1, 1]]]) expect((await answerSet({ answers })).statusCode).toBe(409);
        for (const answers of [undefined, 'x', [['1'], [1]], [[0], [1]]]) expect((await answerSet({ answers })).statusCode).toBe(400);
        expect((await answerSet({ toolUseId: undefined, answers: [[1], [1]] })).statusCode).toBe(400);
        expect((await answerSet({ toolUseId: 'toolu_X', answers: [[1], [1]] })).statusCode).toBe(409);
        expect((await answer('toolu_S', '1', fingerprintOf(screens[PANE]))).statusCode).toBe(409);
        expect(keys).toEqual([]);
      });

      it('gives the question back when the panel is left halfway, and says whether keys were pressed', async () => {
        const panel = await openSet();
        const press = onKey;
        onKey = (key) => { press(key); if (key === '2') screens[PANE] = IDLE_SCREEN; };
        const stopped = await answerSet({ answers: [[2], [1]] });
        expect([stopped.statusCode, stopped.json().error]).toEqual([409, 'question_screen_gone']);
        expect(panel.submitted).toBeNull();
      }, 15_000);

      it('is given once at a time: a second send, a repeated signal and a poll meanwhile change nothing', async () => {
        const panel = await openSet();
        const press = onKey;
        const during: Array<Promise<{ statusCode: number }>> = [];
        onKey = (key) => { if (during.length === 0) during.push(hook({ content: set, toolUseId: 'toolu_S' }).then(() => read()).then(() => answerSet({ answers: [[1], [2]] }))); press(key); };
        expect((await answerSet({ answers: [[2], [1, 3]] })).statusCode).toBe(200);
        expect((await during[0]).statusCode).toBe(409);
        expect(panel.submitted).toEqual([[2], [1, 3]]);
        expect(keys).toHaveLength(5);
      });

      it('stops when another question opens meanwhile, and leaves that one open', async () => {
        const panel = await openSet();
        const press = onKey;
        const during: Array<Promise<unknown>> = [];
        // The new signal is in before the key's effect is seen.
        onKey = (key) => { if (during.length > 0) return; during.push(hook({ content, toolUseId: 'toolu_NEW' }).then(() => press(key))); };
        const stopped = await answerSet({ answers: [[2], [1]] });
        expect([stopped.statusCode, stopped.json()]).toEqual([409, { error: 'question_not_current' }]);
        expect([keys.length, panel.submitted]).toEqual([1, null]);
        expect(monitor.getPendingSnapshot(WINDOW.id)?.toolUseId).toBe('toolu_NEW');
      });

      it('is sent again from the start after a key was swallowed', async () => {
        const panel = await openSet();
        panel.onKey = (key) => key !== 'Right';
        const stopped = await answerSet({ answers: [[1], [2]] });
        expect([stopped.statusCode, stopped.json().error, stopped.json().pendingQuestion.answersAsSet]).toEqual([409, 'question_answer_incomplete', true]);
        panel.onKey = () => true;
        expect((await answerSet({ answers: [[1], [2]] })).statusCode).toBe(200);
        expect(panel.submitted).toEqual([[1], [2]]);
      }, 15_000);
    });

    it('answers a question whose text and description wrap in an 80-column pane (long Japanese: the shape that could not be matched against the hub\'s text)', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      const rule = '─'.repeat(80);
      screens[PANE] = [rule, ' ☐ 削除方針', '', '検証環境に残っている古いテストデータだけを削除し、本番環境のデータは残す方針で進', 'めてよいですか？', '', '❯ 1. はい', '     検証用データを削除し、本番データと保存済みバックアップはすべて保持します。', '  2. いいえ', '     変更しません', '  3. Type something.', rule, '  4. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
      await hook({ content: { toolName: 'AskUserQuestion', questions: [{ question: '検証環境に残っている古いテストデータだけを削除し、本番環境のデータは残す方針で進めてよいですか？', multiSelect: false, options: [{ label: 'はい', description: '検証用データを削除し、本番データと保存済みバックアップはすべて保持します。' }, { label: 'いいえ', description: '変更しません' }] }] }, toolUseId: 'toolu_J' });
      const card = (await read()).pendingQuestion;
      expect(card).toMatchObject({ toolUseId: 'toolu_J', answerable: true, screen: { question: '検証環境に残っている古いテストデータだけを削除し、本番環境のデータは残す方針で進めてよいですか？' } });
      expect((await answer('toolu_J', '1', card.screen.fingerprint)).statusCode).toBe(200);
      expect(keys).toEqual([{ paneId: PANE, key: '1' }]);
    });

    it('takes up the one waiting call whichever question the screen shows: the card is the screen, so the digit goes where the user sees it', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: [], unanswered: [call('toolu_OLD', { questions: otherQuestions })], truncated: false } };
      await start();
      const card = (await read()).pendingQuestion;
      expect(card).toMatchObject({ toolUseId: 'toolu_OLD', answerable: true, screen: { question: 'どれ?' } });
      expect((await answer('toolu_OLD', '1', card.screen.fingerprint)).statusCode).toBe(200);
    });

    it('does not take up a question the agent abandoned when no picker is on screen', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: [], unanswered: [call('toolu_OLD', { questions: otherQuestions })], truncated: false } };
      await start();
      screens[PANE] = IDLE_SCREEN;
      const body = await read();
      expect(body.pendingQuestion).toBeUndefined();
      expect(body.pendingInteraction).toBe(false);
    });
  });

  describe('a question answered before its picker is drawn (the PreToolUse hook fires first)', () => {
    it('shows the hook\'s content with a pointer to the terminal, keeps the question and says to send again, then answers it once the picker is there', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      screens[PANE] = WORKING_SCREEN;
      await hook({ content, toolUseId: 'toolu_A' });
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: false, terminalOnlyReason: 'screen_unreadable', questions: [{ question: 'どれ?' }] });
      const early = await answer('toolu_A');
      expect(early.statusCode).toBe(503);
      expect(early.json()).toEqual({ error: 'question_screen_unreadable' });
      expect(keys).toEqual([]);

      screens[PANE] = pickerScreen(questions);
      expect((await answer('toolu_A')).statusCode).toBe(200);
      expect(keys).toEqual([{ paneId: PANE, key: '2' }]);
    });

    it('closes the question once its picker has been seen (here: it was taken up because the picker was on screen) and then is gone', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: [], unanswered: [call('toolu_A', { questions })], truncated: false } };
      await start();
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: true });
      screens[PANE] = IDLE_SCREEN;
      const gone = await answer('toolu_A');
      expect(gone.statusCode).toBe(409);
      expect(gone.json()).toEqual({ error: 'question_screen_gone' });
      expect((await read()).pendingQuestion).toBeUndefined();
    });
  });

  describe('a window with several panes', () => {
    it('does not let a question taken up from the transcript be answered when the window has several panes (which pane is not decided), whichever pane an ID-less signal named', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: [], unanswered: [call('toolu_R', { questions })], truncated: false } };
      await start([pane(PANE, 1), pane('%4', 2)]);
      screens['%4'] = IDLE_SCREEN;
      await hook({});
      const card = (await read()).pendingQuestion;
      expect(card).toMatchObject({ toolUseId: 'toolu_R', answerable: false, terminalOnlyReason: 'pane_unknown' });
      expect((await answer('toolu_R', '1')).statusCode).toBe(409);
      expect(keys).toEqual([]);
    });

    it('takes up nothing when two panes show a picker (which one is the question\'s is not known)', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: [], unanswered: [call('toolu_R', { questions })], truncated: false } };
      await start([pane(PANE, 1), pane('%4', 2)]);
      expect((await read()).pendingQuestion).toBeUndefined();
    });
  });

  describe('the window\'s screen is looked at while a question is held (an agent that died without a Stop)', () => {
    const SHELL_SCREEN = 'user@host:~/work$ ';
    const diesToShell = (): void => { foreground = 'bash'; screens[PANE] = SHELL_SCREEN; };
    let now: number;
    const advance = (ms: number): void => { now += ms; vi.setSystemTime(now); };
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); now = new Date('2026-12-01T00:00:00Z').getTime(); vi.setSystemTime(now); });
    afterEach(() => { vi.useRealTimers(); });

    it('notes that the picker was seen, so a screen that later certainly shows no picker closes the question without any answer being sent', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      await hook({ content, toolUseId: 'toolu_A' });
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A' });
      advance(11_000);
      diesToShell();
      expect((await read()).pendingQuestion).toBeUndefined();
      expect(keys).toEqual([]);
    });

    it('looks at most once per 4 seconds, and picks up a changed picker at the next look', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      await hook({ content, toolUseId: 'toolu_A' });
      await read();
      screens[PANE] = pickerScreen(otherQuestions);
      advance(2000);
      expect((await read()).pendingQuestion.screen.question).toBe('どれ?');
      advance(3000);
      expect((await read()).pendingQuestion.screen.question).toBe('次は何をしますか?');
    });

    it('closes a question whose picker was never seen when every pane is a bare shell (the agent ended), without waiting for any time', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      diesToShell();
      await hook({ content, toolUseId: 'toolu_A' });
      expect((await read()).pendingQuestion).toBeUndefined();
    });

    it('does not close a question whose picker was never seen while the screen shows no picker, however long (it may not be drawn yet), and the card points to the terminal meanwhile', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      screens[PANE] = WORKING_SCREEN;
      await hook({ content, toolUseId: 'toolu_A' });
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: false, terminalOnlyReason: 'screen_unreadable' });
      advance(600_000);
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: false });
      screens[PANE] = pickerScreen(questions);
      advance(5000);
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: true });
    });

    it('never closes on a screen that cannot be told (a status line under the hint), however long, even after the picker was seen; after a few looks the card points to the terminal instead of offering a send that cannot work', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      await hook({ content, toolUseId: 'toolu_A' });
      expect((await read()).pendingQuestion).toMatchObject({ answerable: true });
      screens[PANE] = `${pickerScreen(questions)}\n[Opus] ctx 42%`;
      advance(5000);
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: true });
      advance(5000);
      await read();
      advance(5000);
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', answerable: false, terminalOnlyReason: 'screen_unreadable' });
      advance(600_000);
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A' });
    });

    it('does not close a question when the screen shows another question\'s picker: the card shows that picker', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null };
      await start();
      await hook({ content, toolUseId: 'toolu_A' });
      await read();
      screens[PANE] = pickerScreen(otherQuestions);
      advance(600_000);
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A', screen: { question: '次は何をしますか?' } });
    });
  });

  describe('only the conversation the window is in', () => {
    it('does not close a question, nor take one up, from the transcript of another conversation', async () => {
      tail = { state: 'in_progress', lastEntryTimestampMs: null, askUserQuestions: { answeredIds: ['toolu_A'], unanswered: [call('toolu_OLD', { questions: otherQuestions })], truncated: false } };
      await start();
      await hook({ content, toolUseId: 'toolu_A' });
      currentSession = '22222222-2222-2222-2222-222222222222';
      expect((await read()).pendingQuestion).toMatchObject({ toolUseId: 'toolu_A' });
    });
  });
});
