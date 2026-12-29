import { describe, it, expect, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import webhookRoutes, { type WebhookRouteOptions, type MisaoWebhookOptions } from './webhooks';
import { createTokenVerifier } from '../servers/auth/tokenAuth';
import type { SqliteTaskRepository } from '../tasks/SqliteTaskRepository';
import type { ResolvedWindow } from '../operations/PaneHandleResolver';
import { InteractionMonitor } from './InteractionMonitor';
import type { IWindowRepository, Window } from '../windows/Window';
import { ASK_USER_QUESTION_MAX_QUESTIONS, MAX_OPTIONS_PER_QUESTION, MAX_OPTION_DESCRIPTION_CHARS, MAX_QUESTION_TEXT_CHARS } from './interactionContent';

const TOKEN = 'test-webhook-token';

function buildOptions(overrides: Partial<WebhookRouteOptions> = {}): WebhookRouteOptions {
  return {
    taskRepo: { findById: vi.fn().mockReturnValue(undefined) } as unknown as SqliteTaskRepository,
    verifyToken: createTokenVerifier(TOKEN),
    resolveServerName: (name) => name,
    recordAgentActivity: vi.fn(),
    recordInteractionSignal: vi.fn().mockReturnValue(1),
    releaseInteraction: vi.fn(),
    recordSubagentSignal: vi.fn(),
    misao: { resolvePane: vi.fn().mockResolvedValue(null), recordAgentActivity: vi.fn() },
    ...overrides,
  };
}

async function buildApp(options: WebhookRouteOptions): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(webhookRoutes, options);
  await app.ready();
  return app;
}

const validActivityBody = {
  serverName: 'local',
  sessionName: 'azito',
  windowIndex: 3,
  windowName: 'agent-1',
  paneIndex: 1,
  event: 'start',
};

describe('POST /api/webhooks/agent-subagent', () => {
  it('authenticates and validates the parent and pane before dispatch', async () => {
    const options = buildOptions();
    const app = await buildApp(options);
    const payload = { serverName: 'local', misaoPaneId: 'p_0123456789ABCDEFGHJKMNPQRS', event: 'subagent', sessionId: '12345678-1234-1234-1234-123456789abc' };
    const inject = (body: object, auth = true) => app.inject({ method: 'POST', url: '/api/webhooks/agent-subagent', headers: auth ? { authorization: `Bearer ${TOKEN}` } : {}, payload: body });
    expect((await inject(payload, false)).statusCode).toBe(401);
    expect((await inject({ ...payload, sessionId: '../bad' })).statusCode).toBe(400);
    expect((await inject(payload)).statusCode).toBe(200);
    expect(options.recordSubagentSignal).toHaveBeenCalledOnce();
    await app.close();
  });
});

describe('POST /api/webhooks/agent-activity', () => {
  let app: FastifyInstance;

  afterEach(async () => {
    await app.close();
  });

  it('rejects with 401 when the Authorization header is missing', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({ method: 'POST', url: '/api/webhooks/agent-activity', payload: validActivityBody });

    expect(res.statusCode).toBe(401);
    expect(options.recordAgentActivity).not.toHaveBeenCalled();
  });

  it('rejects with 401 when the token is incorrect', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-activity',
      headers: { authorization: 'Bearer wrong-token' },
      payload: validActivityBody,
    });

    expect(res.statusCode).toBe(401);
    expect(options.recordAgentActivity).not.toHaveBeenCalled();
  });

  it.each([
    ['missing serverName', { ...validActivityBody, serverName: undefined }],
    ['empty serverName', { ...validActivityBody, serverName: '' }],
    ['missing sessionName', { ...validActivityBody, sessionName: undefined }],
    ['missing windowName', { ...validActivityBody, windowName: undefined }],
    ['non-numeric windowIndex', { ...validActivityBody, windowIndex: 'three' }],
    ['non-finite windowIndex', { ...validActivityBody, windowIndex: Infinity }],
    ['non-numeric paneIndex', { ...validActivityBody, paneIndex: 'one' }],
    ['invalid event', { ...validActivityBody, event: 'pause' }],
    ['missing event', { ...validActivityBody, event: undefined }],
  ])('rejects with 400 on %s', async (_label, payload) => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-activity',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload,
    });

    expect(res.statusCode).toBe(400);
    expect(options.recordAgentActivity).not.toHaveBeenCalled();
  });

  it('rejects with 400 when the body is not a JSON object', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-activity',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      payload: 'null',
    });

    expect(res.statusCode).toBe(400);
  });

  it('calls recordAgentActivity with the parsed payload and returns 200 on success', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-activity',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: validActivityBody,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(options.recordAgentActivity).toHaveBeenCalledWith({
      serverName: 'local',
      sessionName: 'azito',
      windowIndex: 3,
      windowName: 'agent-1',
      paneIndex: 1,
      event: 'start',
    });
  });

  it('accepts event "stop"', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-activity',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { ...validActivityBody, event: 'stop' },
    });

    expect(res.statusCode).toBe(200);
    expect(options.recordAgentActivity).toHaveBeenCalledWith(expect.objectContaining({ event: 'stop' }));
  });

  it('passes valid muxPaneRef through to recordAgentActivity', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-activity',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { ...validActivityBody, muxPaneRef: '%42' },
    });

    expect(res.statusCode).toBe(200);
    expect(options.recordAgentActivity).toHaveBeenCalledWith(expect.objectContaining({ muxPaneRef: '%42' }));
  });

  it.each(['start', 'stop', 'session'])('releases the question of the pane that sent a tmux %s signal', async (event) => {
    const options = buildOptions();
    app = await buildApp(options);

    await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-activity',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { ...validActivityBody, event, muxPaneRef: '%42' },
    });

    expect(options.releaseInteraction).toHaveBeenCalledWith({
      serverName: 'local',
      target: { sessionName: 'azito', windowIndex: 3, windowName: 'agent-1', paneIndex: 1 },
      muxPaneRef: '%42',
    });
  });

  it('ignores invalid muxPaneRef without rejecting the request', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    for (const bad of ['', 'no-percent', '%abc', '42']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/webhooks/agent-activity',
        headers: { authorization: `Bearer ${TOKEN}` },
        payload: { ...validActivityBody, muxPaneRef: bad },
      });
      expect(res.statusCode).toBe(200);
    }
    expect(options.recordAgentActivity).toHaveBeenCalledTimes(4);
    for (const call of (options.recordAgentActivity as ReturnType<typeof vi.fn>).mock.calls) {
      expect(call[0].muxPaneRef).toBeUndefined();
    }
  });
});

const validInteractionBody = {
  serverName: 'local',
  sessionName: 'azito',
  windowIndex: 3,
  windowName: 'agent-1',
  paneIndex: 1,
  event: 'open',
};

describe('POST /api/webhooks/agent-interaction', () => {
  let app: FastifyInstance;

  afterEach(async () => {
    await app.close();
  });

  it('rejects with 401 when the Authorization header is missing', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({ method: 'POST', url: '/api/webhooks/agent-interaction', payload: validInteractionBody });

    expect(res.statusCode).toBe(401);
    expect(options.recordInteractionSignal).not.toHaveBeenCalled();
  });

  it('rejects with 401 when the token is incorrect', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-interaction',
      headers: { authorization: 'Bearer wrong-token' },
      payload: validInteractionBody,
    });

    expect(res.statusCode).toBe(401);
    expect(options.recordInteractionSignal).not.toHaveBeenCalled();
  });

  it.each([
    ['missing serverName', { ...validInteractionBody, serverName: undefined }],
    ['empty serverName', { ...validInteractionBody, serverName: '' }],
    ['missing sessionName', { ...validInteractionBody, sessionName: undefined }],
    ['missing windowName', { ...validInteractionBody, windowName: undefined }],
    ['non-numeric windowIndex', { ...validInteractionBody, windowIndex: 'three' }],
    ['non-finite windowIndex', { ...validInteractionBody, windowIndex: Infinity }],
    ['non-numeric paneIndex', { ...validInteractionBody, paneIndex: 'one' }],
    ['event "cancel" (deferred to a future phase, not yet accepted)', { ...validInteractionBody, event: 'cancel' }],
    ['missing event', { ...validInteractionBody, event: undefined }],
  ])('rejects with 400 on %s', async (_label, payload) => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-interaction',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload,
    });

    expect(res.statusCode).toBe(400);
    expect(options.recordInteractionSignal).not.toHaveBeenCalled();
  });

  it('rejects with 400 when the body is not a JSON object', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-interaction',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      payload: 'null',
    });

    expect(res.statusCode).toBe(400);
  });

  it('calls recordInteractionSignal with the parsed payload and returns 200 on success', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-interaction',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: validInteractionBody,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, recorded: true });
    expect(options.recordInteractionSignal).toHaveBeenCalledWith(
      expect.objectContaining({
        serverName: 'local',
        target: { sessionName: 'azito', windowIndex: 3, windowName: 'agent-1', paneIndex: 1 },
        event: 'open',
      }),
    );
  });

  it('forwards the tool_use ID of the question, and drops one that is not an ID (the signal then has none)', async () => {
    const options = buildOptions();
    app = await buildApp(options);
    const post = (toolUseId: unknown) => app.inject({
      method: 'POST', url: '/api/webhooks/agent-interaction', headers: { authorization: `Bearer ${TOKEN}` }, payload: { ...validInteractionBody, toolUseId },
    });
    expect((await post('toolu_01AbC')).statusCode).toBe(200);
    expect(options.recordInteractionSignal).toHaveBeenLastCalledWith(expect.objectContaining({ toolUseId: 'toolu_01AbC' }));
    expect((await post('has space')).statusCode).toBe(200);
    expect(options.recordInteractionSignal).toHaveBeenLastCalledWith(expect.not.objectContaining({ toolUseId: expect.anything() }));
    expect((await post(42)).statusCode).toBe(200);
    expect(options.recordInteractionSignal).toHaveBeenLastCalledWith(expect.not.objectContaining({ toolUseId: expect.anything() }));
  });

  it('forwards a well-formed content payload (the question hook) as the signal content', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const content = {
      toolName: 'AskUserQuestion',
      questions: [
        {
          question: 'どれにしますか?',
          header: '選択',
          multiSelect: false,
          options: [{ label: 'はい', description: '進める' }, { label: 'いいえ' }],
        },
      ],
    };

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-interaction',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { ...validInteractionBody, content },
    });

    expect(res.statusCode).toBe(200);
    expect(options.recordInteractionSignal).toHaveBeenCalledWith(expect.objectContaining({ content }));
  });

  it('defaults an omitted multiSelect to false (the CLI omits it for single-select questions)', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-interaction',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: {
        ...validInteractionBody,
        content: { toolName: 'AskUserQuestion', questions: [{ question: 'q', options: [{ label: 'a' }] }] },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(options.recordInteractionSignal).toHaveBeenCalledWith(
      expect.objectContaining({
        content: { toolName: 'AskUserQuestion', questions: [{ question: 'q', multiSelect: false, options: [{ label: 'a' }] }] },
      }),
    );
  });

  it.each([
    ['not an object', 'nope'],
    ['missing toolName', { questions: [{ question: 'q', options: [{ label: 'a' }] }] }],
    ['empty questions', { toolName: 'AskUserQuestion', questions: [] }],
    ['questions not an array', { toolName: 'AskUserQuestion', questions: { question: 'q' } }],
    ['question without text', { toolName: 'AskUserQuestion', questions: [{ options: [{ label: 'a' }] }] }],
    ['question without options', { toolName: 'AskUserQuestion', questions: [{ question: 'q' }] }],
    ['option without a label', { toolName: 'AskUserQuestion', questions: [{ question: 'q', options: [{ description: 'd' }] }] }],
    ['non-string header', { toolName: 'AskUserQuestion', questions: [{ question: 'q', header: 3, options: [{ label: 'a' }] }] }],
  ])('accepts the signal but drops the content, naming invalid_shape, on malformed content (%s)', async (_label, content) => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-interaction',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { ...validInteractionBody, content },
    });

    expect(res.statusCode).toBe(200);
    expect(options.recordInteractionSignal).toHaveBeenCalledTimes(1);
    const signal = vi.mocked(options.recordInteractionSignal).mock.calls[0][0];
    expect(signal.content).toBeUndefined();
    expect(signal.contentIssue).toBe('invalid_shape');
  });

  const questionOf = (n: number, overrides: object = {}) => ({
    question: `q${n}`, header: `h${n}`, multiSelect: n % 2 === 0, options: [{ label: 'a' }, { label: 'b', description: 'd', hasPreview: true }], ...overrides,
  });
  const post = (app: FastifyInstance, payload: object) => app.inject({
    method: 'POST', url: '/api/webhooks/agent-interaction', headers: { authorization: `Bearer ${TOKEN}` }, payload: { ...validInteractionBody, ...payload },
  });

  it.each([1, 2, 3, 4])('carries %i questions, multi select and previews, whole', async (count) => {
    const options = buildOptions();
    app = await buildApp(options);
    const content = { toolName: 'AskUserQuestion', questions: Array.from({ length: count }, (_, i) => questionOf(i + 1)) };

    const res = await post(app, { content });

    expect(res.statusCode).toBe(200);
    expect(vi.mocked(options.recordInteractionSignal).mock.calls[0][0].content).toEqual(content);
  });

  it('carries a question with many options and long text up to the limits', async () => {
    const options = buildOptions();
    app = await buildApp(options);
    const content = {
      toolName: 'AskUserQuestion',
      questions: [{ question: 'x'.repeat(MAX_QUESTION_TEXT_CHARS), multiSelect: false, options: Array.from({ length: MAX_OPTIONS_PER_QUESTION }, (_, i) => ({ label: `o${i}`, description: 'd'.repeat(MAX_OPTION_DESCRIPTION_CHARS) })) }],
    };

    await post(app, { content });

    expect(vi.mocked(options.recordInteractionSignal).mock.calls[0][0].content).toEqual(content);
  });

  it.each([
    ['more questions than the tool allows', { toolName: 'AskUserQuestion', questions: Array.from({ length: ASK_USER_QUESTION_MAX_QUESTIONS + 1 }, (_, i) => questionOf(i)) }],
    ['more options than the limit', { toolName: 'AskUserQuestion', questions: [questionOf(1, { options: Array.from({ length: MAX_OPTIONS_PER_QUESTION + 1 }, () => ({ label: 'a' })) })] }],
    ['a question text over the limit', { toolName: 'AskUserQuestion', questions: [questionOf(1, { question: 'x'.repeat(MAX_QUESTION_TEXT_CHARS + 1) })] }],
  ])('names too_large for content over a hub limit (%s)', async (_label, content) => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await post(app, { content });

    expect(res.statusCode).toBe(200);
    const signal = vi.mocked(options.recordInteractionSignal).mock.calls[0][0];
    expect(signal.content).toBeUndefined();
    expect(signal.contentIssue).toBe('too_large');
  });

  it.each(['too_large', 'no_node', 'invalid_shape'])('passes the hook-reported reason %s on as the content issue', async (reason) => {
    const options = buildOptions();
    app = await buildApp(options);

    await post(app, { contentDropped: reason });

    expect(vi.mocked(options.recordInteractionSignal).mock.calls[0][0].contentIssue).toBe(reason);
  });

  it('a body with neither content nor a reason (the Notification hook, or an old hook) carries no issue', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    await post(app, {});

    const signal = vi.mocked(options.recordInteractionSignal).mock.calls[0][0];
    expect(signal.content).toBeUndefined();
    expect(signal.contentIssue).toBeUndefined();
  });

  it('logs the reason when content is not usable', async () => {
    const options = buildOptions();
    app = await buildApp(options);
    const warn = vi.spyOn(app.log, 'warn');

    await post(app, { contentDropped: 'too_large' });

    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ serverName: 'local', windowName: 'agent-1', issue: 'too_large' }), expect.any(String));
  });

  it('logs a signal that matches no window, and says so in the answer without failing the hook', async () => {
    const options = buildOptions({ recordInteractionSignal: vi.fn().mockReturnValue(0) });
    app = await buildApp(options);
    const warn = vi.spyOn(app.log, 'warn');

    const res = await post(app, {});

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, recorded: false, reason: 'window_not_found' });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ serverName: 'local', sessionName: 'azito', windowIndex: 3, windowName: 'agent-1', paneIndex: 1 }), expect.stringContaining('dropped'));
  });

  it('passes valid muxPaneRef through to recordInteractionSignal', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-interaction',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { ...validInteractionBody, muxPaneRef: '%7' },
    });

    expect(res.statusCode).toBe(200);
    expect(options.recordInteractionSignal).toHaveBeenCalledWith(expect.objectContaining({ muxPaneRef: '%7' }));
  });
});

describe('POST /api/webhooks/agent-done (unchanged behavior)', () => {
  let app: FastifyInstance;

  afterEach(async () => {
    await app.close();
  });

  it('rejects with 401 when the token is missing', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({ method: 'POST', url: '/api/webhooks/agent-done', payload: { server: 'local' } });

    expect(res.statusCode).toBe(401);
  });

  it('rejects with 400 when neither taskId nor server is provided', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-done',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: {},
    });

    expect(res.statusCode).toBe(400);
  });

  it('returns 200 with a bare server payload (no push side effect)', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/agent-done',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { server: 'local', summary: 'done' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });
});

describe('hook webhooks from a misao pane (misaoPaneId)', () => {
  const PANE_ID = 'p_01J8ZK3M5N7P9Q2R4S6T8V0WXA';
  const resolvedWindow: ResolvedWindow = {
    windowId: 7,
    ref: { kind: 'misao', workspace: 'azito', window: 'w_01J8ZK3M5N7P9Q2R4S6T8V0WXY' },
    ordinal: 1,
    tmuxTarget: 'w_01J8ZK3M5N7P9Q2R4S6T8V0WXY',
  };
  let app: FastifyInstance;

  function misaoOptions(resolved: ResolvedWindow | null = resolvedWindow): { misao: MisaoWebhookOptions; options: WebhookRouteOptions } {
    const misao: MisaoWebhookOptions = {
      resolvePane: vi.fn().mockResolvedValue(resolved),
      recordAgentActivity: vi.fn(),
    };
    return { misao, options: buildOptions({ misao }) };
  }

  function post(url: string, payload: unknown) {
    return app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${TOKEN}` }, payload: payload as Record<string, unknown> });
  }

  afterEach(async () => {
    await app.close();
  });

  it('agent-interaction forwards the question\'s tool_use ID next to the reason its content is missing', async () => {
    const { options } = misaoOptions();
    app = await buildApp(options);
    const res = await post('/api/webhooks/agent-interaction', { serverName: 'local', misaoPaneId: PANE_ID, event: 'open', contentDropped: 'too_large', toolUseId: 'toolu_BIG' });
    expect(res.statusCode).toBe(200);
    expect(options.recordInteractionSignal).toHaveBeenLastCalledWith(expect.objectContaining({ target: { windowId: 7, paneIndex: 1 }, contentIssue: 'too_large', toolUseId: 'toolu_BIG' }));
  });

  it('agent-activity resolves the pane and records a Tier 1 hook signal for its window', async () => {
    const { misao, options } = misaoOptions();
    app = await buildApp(options);

    const res = await post('/api/webhooks/agent-activity', { serverName: 'local', misaoPaneId: PANE_ID, event: 'start' });

    expect(res.statusCode).toBe(200);
    expect(misao.resolvePane).toHaveBeenCalledWith('local', PANE_ID);
    expect(misao.recordAgentActivity).toHaveBeenCalledWith('local', resolvedWindow.tmuxTarget, 'start', undefined, undefined, 1, undefined, { pane: PANE_ID, timestamp: undefined });
    expect(options.recordAgentActivity).not.toHaveBeenCalled();
  });

  it('agent-activity releases the question of the pane that sent it, even a pane other than the first', async () => {
    const { options } = misaoOptions({ ...resolvedWindow, ordinal: 2 });
    app = await buildApp(options);

    await post('/api/webhooks/agent-activity', { serverName: 'local', misaoPaneId: PANE_ID, event: 'stop' });

    expect(options.releaseInteraction).toHaveBeenCalledWith({ serverName: 'local', target: { windowId: 7, paneIndex: 2 } });
  });

  it('agent-activity records nothing for a pane other than the first of its window', async () => {
    const { misao, options } = misaoOptions({ ...resolvedWindow, ordinal: 2 });
    app = await buildApp(options);

    const res = await post('/api/webhooks/agent-activity', { serverName: 'local', misaoPaneId: PANE_ID, event: 'stop' });

    expect(res.statusCode).toBe(200);
    expect(misao.recordAgentActivity).not.toHaveBeenCalled();
  });

  it('agent-activity answers 200 and records nothing when no window owns the pane', async () => {
    const { misao, options } = misaoOptions(null);
    app = await buildApp(options);

    const res = await post('/api/webhooks/agent-activity', { serverName: 'local', misaoPaneId: PANE_ID, event: 'stop' });

    expect(res.statusCode).toBe(200);
    expect(misao.recordAgentActivity).not.toHaveBeenCalled();
  });

  it.each(['%3', 'p_short', 42])('agent-activity rejects the invalid misaoPaneId %s with 400', async (misaoPaneId) => {
    const { options } = misaoOptions();
    app = await buildApp(options);

    const res = await post('/api/webhooks/agent-activity', { serverName: 'local', misaoPaneId, event: 'start' });

    expect(res.statusCode).toBe(400);
  });

  it('agent-activity still validates serverName and event on the misao branch', async () => {
    const { options } = misaoOptions();
    app = await buildApp(options);

    expect((await post('/api/webhooks/agent-activity', { misaoPaneId: PANE_ID, event: 'start' })).statusCode).toBe(400);
    expect((await post('/api/webhooks/agent-activity', { serverName: 'local', misaoPaneId: PANE_ID, event: 'bogus' })).statusCode).toBe(400);
  });

  it('agent-activity keeps the tmux path when tmux fields are present, even alongside misaoPaneId', async () => {
    const { misao, options } = misaoOptions();
    app = await buildApp(options);

    const res = await post('/api/webhooks/agent-activity', { ...validActivityBody, misaoPaneId: PANE_ID });

    expect(res.statusCode).toBe(200);
    expect(options.recordAgentActivity).toHaveBeenCalledTimes(1);
    expect(misao.resolvePane).not.toHaveBeenCalled();
  });

  it('agent-interaction records the signal against the resolved window id and pane ordinal', async () => {
    const { options } = misaoOptions();
    app = await buildApp(options);

    const res = await post('/api/webhooks/agent-interaction', { serverName: 'local', misaoPaneId: PANE_ID, event: 'open' });

    expect(res.statusCode).toBe(200);
    expect(options.recordInteractionSignal).toHaveBeenCalledWith(expect.objectContaining({
      serverName: 'local',
      target: { windowId: 7, paneIndex: 1 },
      event: 'open',
    }));
  });

  it('agent-interaction answers 200 and records nothing when no window owns the pane', async () => {
    const { options } = misaoOptions(null);
    app = await buildApp(options);

    const res = await post('/api/webhooks/agent-interaction', { serverName: 'local', misaoPaneId: PANE_ID, event: 'open' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, recorded: false, reason: 'window_not_found' });
    expect(options.recordInteractionSignal).not.toHaveBeenCalled();
  });

  it('agent-interaction rejects an invalid misaoPaneId with 400', async () => {
    const { options } = misaoOptions();
    app = await buildApp(options);

    const res = await post('/api/webhooks/agent-interaction', { serverName: 'local', misaoPaneId: 'nope', event: 'open' });

    expect(res.statusCode).toBe(400);
  });
});

// TODO(#313): remove with the server_aliases compatibility.
describe('hook signals from a pane that still carries a merged server\'s old name', () => {
  let app: FastifyInstance;
  afterEach(async () => { await app.close(); });
  const headers = { authorization: `Bearer ${TOKEN}` };
  const aliasOptions = (): WebhookRouteOptions => buildOptions({ resolveServerName: (name) => (name === 'local-misao' ? 'local' : name) });

  it('resolves the old name for a tmux activity signal', async () => {
    const options = aliasOptions();
    app = await buildApp(options);
    const res = await app.inject({ method: 'POST', url: '/api/webhooks/agent-activity', headers, payload: { ...validActivityBody, serverName: 'local-misao' } });
    expect(res.statusCode).toBe(200);
    expect(options.recordAgentActivity).toHaveBeenCalledWith(expect.objectContaining({ serverName: 'local' }));
  });

  it('resolves the old name for a tmux interaction signal', async () => {
    const options = aliasOptions();
    app = await buildApp(options);
    const res = await app.inject({ method: 'POST', url: '/api/webhooks/agent-interaction', headers, payload: { ...validInteractionBody, serverName: 'local-misao' } });
    expect(res.statusCode).toBe(200);
    expect(options.recordInteractionSignal).toHaveBeenCalledWith(expect.objectContaining({ serverName: 'local' }));
  });

  it('resolves the old name before looking up a misao pane', async () => {
    const options = aliasOptions();
    app = await buildApp(options);
    await app.inject({
      method: 'POST', url: '/api/webhooks/agent-activity', headers,
      payload: { serverName: 'local-misao', misaoPaneId: 'p_01J8ZK3M5N7P9Q2R4S6T8V0WXA', event: 'start' },
    });
    expect(options.misao.resolvePane).toHaveBeenCalledWith('local', expect.any(String));
  });

  it('leaves a current name untouched', async () => {
    const options = aliasOptions();
    app = await buildApp(options);
    await app.inject({ method: 'POST', url: '/api/webhooks/agent-activity', headers, payload: validActivityBody });
    expect(options.recordAgentActivity).toHaveBeenCalledWith(expect.objectContaining({ serverName: 'local' }));
  });
});

describe('agent-activity sessionId handling', () => {
  const SESSION_ID = '123e4567-e89b-12d3-a456-426614174000';
  const MISAO_PANE_ID = 'p_01J8ZK3M5N7P9Q2R4S6T8V0WXA';
  let app: FastifyInstance;

  function post(payload: Record<string, unknown>) {
    return app.inject({ method: 'POST', url: '/api/webhooks/agent-activity', headers: { authorization: `Bearer ${TOKEN}` }, payload });
  }

  afterEach(async () => {
    await app.close();
  });

  it('passes a valid sessionId to recordAgentActivity', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await post({ ...validActivityBody, sessionId: SESSION_ID });

    expect(res.statusCode).toBe(200);
    expect(options.recordAgentActivity).toHaveBeenCalledWith(expect.objectContaining({ event: 'start', sessionId: SESSION_ID }));
  });

  it.each(['not-a-uuid', 42, '123e4567-e89b-12d3-a456-426614174000; rm -rf /'])('strips the invalid sessionId %s', async (sessionId) => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await post({ ...validActivityBody, sessionId });

    expect(res.statusCode).toBe(200);
    expect(options.recordAgentActivity).toHaveBeenCalledWith(expect.objectContaining({ sessionId: undefined }));
  });

  it('accepts a payload without sessionId', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await post(validActivityBody);

    expect(res.statusCode).toBe(200);
    expect(options.recordAgentActivity).toHaveBeenCalledWith(expect.objectContaining({ sessionId: undefined }));
  });

  it('accepts event "session"', async () => {
    const options = buildOptions();
    app = await buildApp(options);

    const res = await post({ ...validActivityBody, event: 'session', sessionId: SESSION_ID });

    expect(res.statusCode).toBe(200);
    expect(options.recordAgentActivity).toHaveBeenCalledWith(expect.objectContaining({ event: 'session', sessionId: SESSION_ID }));
  });

  it.each(['', 'relative/path', '~/.claude', '/bad\0path', '/' + 'x'.repeat(4096)])('ignores invalid config metadata but keeps agent session tracking', async (claudeConfigDir) => {
    const options = buildOptions();
    app = await buildApp(options);
    const res = await post({ ...validActivityBody, serverName: 'agent-server', event: 'session', sessionId: SESSION_ID, claudeConfigDir, claudeConfigDirExplicit: true, hookTimestamp: '123' });
    expect(res.statusCode).toBe(200);
    expect(options.recordAgentActivity).toHaveBeenCalledWith(expect.objectContaining({ serverName: 'agent-server', sessionId: SESSION_ID, claudeConfigDir: undefined, hookTimestamp: undefined }));
  });

  it.each(['C:\\Users\\u\\.claude', 'D:/cfg', '\\\\host\\share\\cfg'])('takes the configuration folder of a Windows host (%s)', async (claudeConfigDir) => {
    const options = buildOptions();
    app = await buildApp(options);
    await post({ ...validActivityBody, event: 'session', sessionId: SESSION_ID, claudeConfigDir, claudeConfigDirExplicit: false, hookTimestamp: '123' });
    expect(options.recordAgentActivity).toHaveBeenCalledWith(expect.objectContaining({ claudeConfigDir, hookTimestamp: '123' }));
  });

  it('ignores an invalid explicit flag but preserves the session', async () => {
    const options = buildOptions();
    app = await buildApp(options);
    const res = await post({ ...validActivityBody, event: 'session', sessionId: SESSION_ID, claudeConfigDir: '/config', claudeConfigDirExplicit: 'true', hookTimestamp: '123' });
    expect(res.statusCode).toBe(200);
    expect(options.recordAgentActivity).toHaveBeenCalledWith(expect.objectContaining({ sessionId: SESSION_ID, claudeConfigDir: undefined, hookTimestamp: undefined }));
  });

  it('passes sessionId through the misao path', async () => {
    const resolved: ResolvedWindow = {
      windowId: 7,
      ref: { kind: 'misao', workspace: 'azito', window: 'w_01J8ZK3M5N7P9Q2R4S6T8V0WXY' },
      ordinal: 1,
      tmuxTarget: 'w_01J8ZK3M5N7P9Q2R4S6T8V0WXY',
    };
    const misao: MisaoWebhookOptions = { resolvePane: vi.fn().mockResolvedValue(resolved), recordAgentActivity: vi.fn() };
    app = await buildApp(buildOptions({ misao }));

    const res = await post({ serverName: 'local', misaoPaneId: MISAO_PANE_ID, event: 'session', sessionId: SESSION_ID });

    expect(res.statusCode).toBe(200);
    expect(misao.recordAgentActivity).toHaveBeenCalledWith('local', resolved.tmuxTarget, 'session', SESSION_ID, undefined, 1, undefined, { pane: MISAO_PANE_ID, timestamp: undefined });
  });
});

// The routes wired to a real InteractionMonitor, the way buildServer.ts wires them: what the hooks send is what closes (or keeps) a question.
describe('a question and the hook signals that follow it, through the routes', () => {
  const PANE_ID = 'p_0123456789ABCDEFGHJKMNPQRS';
  const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const content = { toolName: 'AskUserQuestion', questions: [{ question: 'どれ?', options: [{ label: 'はい' }, { label: 'いいえ' }] }] };
  let app: FastifyInstance;
  let monitor: InteractionMonitor;
  let heldSessionHook: boolean;
  let misaoOptions: MisaoWebhookOptions;

  const agentWindow = { id: 7, serverName: 'local', tmuxTarget: 'azito:agent-1', ownerType: 'project', windowType: 'agent', workerType: 'claude', muxRef: null } as unknown as Window;

  async function build(): Promise<void> {
    heldSessionHook = false;
    const windowRepo = { findAll: () => [agentWindow], findById: (id: number) => (id === 7 ? agentWindow : undefined) } as unknown as IWindowRepository;
    monitor = new InteractionMonitor(windowRepo);
    misaoOptions = {
      resolvePane: vi.fn().mockResolvedValue({ windowId: 7, tmuxTarget: 'w_01J8ZK3M5N7P9Q2R4S6T8V0WXY', ordinal: 1 } as ResolvedWindow),
      recordAgentActivity: vi.fn(),
      recordClaudeSessionHook: () => heldSessionHook,
    };
    app = await buildApp(buildOptions({
      misao: misaoOptions,
      recordInteractionSignal: (signal) => monitor.recordSignal(signal),
      releaseInteraction: (signal) => { monitor.releaseOnAgentProgress(signal); },
    }));
  }

  const post = (url: string, payload: Record<string, unknown>) => app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${TOKEN}` }, payload });
  const openMisao = (occurredAtMs?: number) => post('/api/webhooks/agent-interaction', { serverName: 'local', misaoPaneId: PANE_ID, event: 'open', content, ...(occurredAtMs === undefined ? {} : { occurredAtMs }) });
  const isOpen = (): boolean => monitor.getPendingSnapshot(7) !== undefined;

  afterEach(async () => { await app.close(); });

  it('a SessionStart the activity monitor holds (early return) still closes the question of its pane', async () => {
    await build();
    await openMisao();
    expect(isOpen()).toBe(true);
    heldSessionHook = true;

    const res = await post('/api/webhooks/agent-activity', {
      serverName: 'local', misaoPaneId: PANE_ID, event: 'session', sessionId: SESSION,
      claudeConfigDir: '/home/u/.claude', claudeConfigDirExplicit: false, hookTimestamp: '1700000000000000000',
    });

    expect(res.statusCode).toBe(200);
    expect(isOpen()).toBe(false);
  });

  it('a SessionStart the activity monitor holds does not also record the activity itself', async () => {
    await build();
    heldSessionHook = true;
    await post('/api/webhooks/agent-activity', {
      serverName: 'local', misaoPaneId: PANE_ID, event: 'session', sessionId: SESSION,
      claudeConfigDir: '/home/u/.claude', claudeConfigDirExplicit: false, hookTimestamp: '1700000000000000000',
    });
    expect(misaoOptions.recordAgentActivity).not.toHaveBeenCalled();
  });

  it('a start that happened before the question opened does not close it when it arrives after, and one that happened after does', async () => {
    await build();
    await openMisao(5_000);

    await post('/api/webhooks/agent-activity', { serverName: 'local', misaoPaneId: PANE_ID, event: 'start', occurredAtMs: 4_990 });
    expect(isOpen()).toBe(true);

    await post('/api/webhooks/agent-activity', { serverName: 'local', misaoPaneId: PANE_ID, event: 'stop', occurredAtMs: 5_010 });
    expect(isOpen()).toBe(false);
  });

  it('the same for a tmux pane', async () => {
    await build();
    const pane = { serverName: 'local', sessionName: 'azito', windowIndex: 1, windowName: 'agent-1', paneIndex: 1 };
    await post('/api/webhooks/agent-interaction', { ...pane, event: 'open', content, occurredAtMs: 5_000 });
    expect(isOpen()).toBe(true);

    await post('/api/webhooks/agent-activity', { ...pane, event: 'start', occurredAtMs: 4_000 });
    expect(isOpen()).toBe(true);
    await post('/api/webhooks/agent-activity', { ...pane, event: 'start', occurredAtMs: 6_000 });
    expect(isOpen()).toBe(false);
  });

  it('a hook without a time (an older hook) closes the question as before, and an invalid time counts as no time', async () => {
    await build();
    await openMisao(5_000);
    await post('/api/webhooks/agent-activity', { serverName: 'local', misaoPaneId: PANE_ID, event: 'start' });
    expect(isOpen()).toBe(false);

    await openMisao(5_000);
    await post('/api/webhooks/agent-activity', { serverName: 'local', misaoPaneId: PANE_ID, event: 'start', occurredAtMs: 'yesterday' });
    expect(isOpen()).toBe(false);
  });
});
