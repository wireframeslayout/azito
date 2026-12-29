import path from 'node:path';
import type { FastifyPluginCallback } from 'fastify';
import type { SqliteTaskRepository } from '../tasks/SqliteTaskRepository';
import type { AgentHookSignal, HookPane } from '../operations/AgentActivityMonitor';
import type { AgentProgressSignal, InteractionSignal } from './InteractionMonitor';
import { parseInteractionContent, toolUseIdSchema } from './interactionContent';
import { isPaneHandleLike } from '@azito/shared';
import type { ResolvedWindow } from '../operations/PaneHandleResolver';
import { registerRoute } from '../../shared/http/registerRoute';

/**
 * Hook signals from a misao pane, which has no tmux coordinates and identifies itself by its pane id
 * (`$MISAO_PANE_ID`, sent as `misaoPaneId`). Takes effect only when the body carries no tmux fields.
 */
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The folder is the reporting host's: a POSIX absolute path, or a Windows one with its drive or share. */
function isAbsoluteOnAHost(dir: string): boolean {
  return path.posix.isAbsolute(dir) || /^[A-Za-z]:[\\/]/.test(dir) || dir.startsWith('\\\\');
}

export interface MisaoWebhookOptions {
  /** The window a misao pane belongs to, or null when no registered window owns it or the daemon cannot be reached. */
  resolvePane: (serverName: string, paneId: string) => Promise<ResolvedWindow | null>;
  recordClaudeSessionHook?: (serverName: string, paneId: string, sessionId: string, configDir: string, timestamp: string, explicit: boolean, claudePid?: number) => boolean;
  recordAgentActivity: (serverName: string, tmuxTarget: string, event: AgentHookSignal['event'], sessionId?: string, claudeConfigDir?: string, paneOrdinal?: number, claudeConfigDirExplicit?: boolean, hook?: HookPane) => void;
}

export interface WebhookRouteOptions {
  taskRepo: SqliteTaskRepository;
  verifyToken: (authHeader: string | undefined) => boolean;
  /**
   * Maps the `serverName` a hook sends to the current server name: a pane started before migration 079 merged
   * its server into another still carries the old name in its environment.
   * TODO(#313): compatibility for one release; remove with the `server_aliases` table.
   */
  resolveServerName: (name: string) => string;
  recordAgentActivity: (signal: AgentHookSignal) => void;
  /** v1 only ever receives event: 'open' — see InteractionMonitor's doc comment. Returns how many windows the signal matched. */
  recordInteractionSignal: (signal: InteractionSignal) => number;
  /** The agent moved on in a pane (an activity hook arrived): a question that pane had open is over. */
  releaseInteraction: (signal: AgentProgressSignal) => void;
  recordSubagentSignal: (serverName: string, paneId: string, sessionId: string) => Promise<void>;
  misao: MisaoWebhookOptions;
}

interface HookSignalBody {
  serverName?: unknown;
  sessionName?: unknown;
  windowIndex?: unknown;
  windowName?: unknown;
  paneIndex?: unknown;
  misaoPaneId?: unknown;
}

/**
 * The misao pane id a hook body carries instead of tmux coordinates: `undefined` when this is a tmux signal,
 * `null` when the field is present but is not a misao pane id.
 */
function readMisaoPaneId(body: HookSignalBody): string | null | undefined {
  if (body.misaoPaneId === undefined) return undefined;
  const hasTmuxFields = [body.sessionName, body.windowIndex, body.windowName, body.paneIndex].some((v) => v !== undefined);
  if (hasTmuxFields) return undefined;
  return typeof body.misaoPaneId === 'string' && isPaneHandleLike(body.misaoPaneId, 'misao') ? body.misaoPaneId : null;
}

/** The pid of the `claude` that ran a session hook, or `undefined` when the hook is older than the field. */
function readClaudePid(body: { claudePid?: unknown }, log: { warn: (msg: string) => void }): number | undefined {
  if (body.claudePid === undefined) return undefined;
  if (typeof body.claudePid === 'number' && Number.isSafeInteger(body.claudePid) && body.claudePid > 0) return body.claudePid;
  log.warn('Ignoring invalid claudePid; the report is judged by its time');
  return undefined;
}

/**
 * The hook's own clock reading (epoch ms) a hook body carries as `occurredAtMs`, or `undefined` when the hook is older
 * than the field or sent something that is not one (logged: the request still counts, as an untimed one).
 */
function readOccurredAtMs(body: { occurredAtMs?: unknown }, log: { warn: (msg: string) => void }): number | undefined {
  if (body.occurredAtMs === undefined) return undefined;
  if (typeof body.occurredAtMs === 'number' && Number.isSafeInteger(body.occurredAtMs) && body.occurredAtMs >= 0) return body.occurredAtMs;
  log.warn('Ignoring invalid occurredAtMs; treating the signal as untimed');
  return undefined;
}

const webhookRoutes: FastifyPluginCallback<WebhookRouteOptions> = (fastify, opts, done) => {
  const { taskRepo, verifyToken, resolveServerName, recordAgentActivity, recordInteractionSignal, releaseInteraction, misao } = opts;

  registerRoute(fastify, 'POST /api/webhooks/agent-subagent', async (request, reply) => {
    if (!verifyToken(request.headers.authorization)) return reply.status(401).send({ error: 'Unauthorized' });
    const body = request.body as (HookSignalBody & { sessionId?: unknown; muxPaneRef?: unknown; event?: unknown }) | null;
    if (!body || typeof body !== 'object' || typeof body.serverName !== 'string' || !body.serverName ||
        typeof body.sessionId !== 'string' || !SESSION_ID_RE.test(body.sessionId) || body.event !== 'subagent') {
      return reply.status(400).send({ error: 'Invalid subagent signal' });
    }
    const misaoPaneId = readMisaoPaneId(body);
    const paneId = misaoPaneId === undefined ? body.muxPaneRef : misaoPaneId;
    if (typeof paneId !== 'string' || !isPaneHandleLike(paneId, misaoPaneId === undefined ? 'tmux' : 'misao')) {
      return reply.status(400).send({ error: 'Invalid pane id' });
    }
    await opts.recordSubagentSignal(resolveServerName(body.serverName), paneId, body.sessionId);
    return { ok: true as const };
  });

  registerRoute(fastify, 'POST /api/webhooks/agent-done', async (request, reply) => {
    if (!verifyToken(request.headers.authorization)) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }

    const raw = request.body;
    if (!raw || typeof raw !== 'object') {
      return reply.status(400).send({ error: 'JSON body required' });
    }
    const body = raw as {
      taskId?: number;
      server?: string;
      window?: string;
      status?: string;
      summary?: string;
    };

    if (body.taskId !== undefined) {
      const task = taskRepo.findById(body.taskId);
      if (!task) {
        return reply.status(404).send({ error: 'Task not found' });
      }

      if (task.status === 'done' || task.status === 'failed') {
        return { ok: true as const };
      }

      return { ok: true as const };
    }

    if (body.server !== undefined) {
      return { ok: true as const };
    }

    return reply.status(400).send({ error: 'taskId or server required' });
  });

  registerRoute(fastify, 'POST /api/webhooks/agent-activity', async (request, reply) => {
    if (!verifyToken(request.headers.authorization)) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }

    const raw = request.body;
    if (!raw || typeof raw !== 'object') {
      return reply.status(400).send({ error: 'JSON body required' });
    }
    const body = raw as {
      serverName?: unknown;
      sessionName?: unknown;
      windowIndex?: unknown;
      windowName?: unknown;
      paneIndex?: unknown;
      event?: unknown;
      muxPaneRef?: unknown;
      misaoPaneId?: unknown;
      sessionId?: unknown;
      claudeConfigDir?: unknown;
      claudeConfigDirExplicit?: unknown;
      hookTimestamp?: unknown;
      occurredAtMs?: unknown;
      claudeNested?: unknown;
      claudePid?: unknown;
    };
    // A `claude` started by another one is not the conversation of its pane: nothing of its start is kept.
    if (body.event === 'session' && body.claudeNested === true) return { ok: true as const };
    const occurredAtMs = readOccurredAtMs(body, request.log);
    const claudePid = body.event === 'session' ? readClaudePid(body, request.log) : undefined;

    const invalidConfig = body.claudeConfigDir !== undefined && (typeof body.claudeConfigDir !== 'string' || body.claudeConfigDir.length === 0 || body.claudeConfigDir.length > 4096 || body.claudeConfigDir.includes('\0') || !isAbsoluteOnAHost(body.claudeConfigDir));
    const invalidExplicit = body.claudeConfigDirExplicit !== undefined && typeof body.claudeConfigDirExplicit !== 'boolean';
    const invalidTimestamp = body.hookTimestamp !== undefined && (typeof body.hookTimestamp !== 'string' || !/^[0-9]{1,20}$/.test(body.hookTimestamp));
    const invalidMetadata = invalidConfig || invalidExplicit || invalidTimestamp;
    if (invalidMetadata) request.log.warn('Ignoring invalid Claude session configuration metadata; preserving session ID');
    const claudeConfigDirExplicit = !invalidMetadata && typeof body.claudeConfigDirExplicit === 'boolean' ? body.claudeConfigDirExplicit : undefined;
    const hookTimestamp = !invalidMetadata && typeof body.hookTimestamp === 'string' ? body.hookTimestamp : undefined;
    const claudeConfigDir = !invalidMetadata && body.event === 'session' && typeof body.claudeConfigDir === 'string' ? body.claudeConfigDir : undefined;
    const sessionId = typeof body.sessionId === 'string' && SESSION_ID_RE.test(body.sessionId)
      ? body.sessionId : undefined;
    const misaoPaneId = readMisaoPaneId(body);
    if (misaoPaneId !== undefined) {
      if (typeof body.serverName !== 'string' || body.serverName === '') {
        return reply.status(400).send({ error: 'serverName required' });
      }
      if (misaoPaneId === null) {
        return reply.status(400).send({ error: 'misaoPaneId must be a misao pane id' });
      }
      if (body.event !== 'start' && body.event !== 'stop' && body.event !== 'session') {
        return reply.status(400).send({ error: 'event must be "start", "stop" or "session"' });
      }
      const serverName = resolveServerName(body.serverName);
      // A SessionStart the activity monitor takes over (it holds an early one until the window is registered) still ends a question its pane had open.
      const sessionHookHeld = body.event === 'session' && sessionId && claudeConfigDir && hookTimestamp && claudeConfigDirExplicit !== undefined && misao.recordClaudeSessionHook
        ? misao.recordClaudeSessionHook(serverName, misaoPaneId, sessionId, claudeConfigDir, hookTimestamp, claudeConfigDirExplicit, claudePid)
        : false;
      const resolved = await misao.resolvePane(serverName, misaoPaneId);
      // Only the first pane carries the window's agent state; a split pane's hook must not stand in for it.
      if (!sessionHookHeld && resolved && (resolved.ordinal === 1 || body.event === 'session')) misao.recordAgentActivity(serverName, resolved.tmuxTarget, body.event, sessionId, claudeConfigDir, resolved.ordinal, claudeConfigDirExplicit, { pane: misaoPaneId, timestamp: hookTimestamp, claudePid });
      // The pane that made progress closes its own open question, whichever pane it is.
      if (resolved) releaseInteraction({ serverName, target: { windowId: resolved.windowId, paneIndex: resolved.ordinal }, occurredAtMs });
      return { ok: true as const };
    }

    if (typeof body.serverName !== 'string' || body.serverName === '') {
      return reply.status(400).send({ error: 'serverName required' });
    }
    if (typeof body.sessionName !== 'string' || body.sessionName === '') {
      return reply.status(400).send({ error: 'sessionName required' });
    }
    if (typeof body.windowName !== 'string' || body.windowName === '') {
      return reply.status(400).send({ error: 'windowName required' });
    }
    if (typeof body.windowIndex !== 'number' || !Number.isFinite(body.windowIndex)) {
      return reply.status(400).send({ error: 'windowIndex must be a finite number' });
    }
    if (typeof body.paneIndex !== 'number' || !Number.isFinite(body.paneIndex)) {
      return reply.status(400).send({ error: 'paneIndex must be a finite number' });
    }
    if (body.event !== 'start' && body.event !== 'stop' && body.event !== 'session') {
      return reply.status(400).send({ error: 'event must be "start", "stop" or "session"' });
    }

    const muxPaneRef = typeof body.muxPaneRef === 'string' && isPaneHandleLike(body.muxPaneRef, 'tmux')
      ? body.muxPaneRef : undefined;

    recordAgentActivity({
      serverName: resolveServerName(body.serverName),
      sessionName: body.sessionName,
      windowIndex: body.windowIndex,
      windowName: body.windowName,
      paneIndex: body.paneIndex,
      event: body.event,
      muxPaneRef,
      sessionId,
      claudeConfigDir,
      ...(claudeConfigDirExplicit !== undefined ? { claudeConfigDirExplicit } : {}),
      hookTimestamp,
      claudePid,
    });
    releaseInteraction({
      serverName: resolveServerName(body.serverName),
      target: { sessionName: body.sessionName, windowIndex: body.windowIndex, windowName: body.windowName, paneIndex: body.paneIndex },
      muxPaneRef,
      occurredAtMs,
    });

    return { ok: true as const };
  });

  // ── POST /api/webhooks/agent-interaction ── "the agent is waiting for an answer" signal, from the
  // Notification hook (no content, no ID) and the PreToolUse hook (azito-question.sh: the AskUserQuestion
  // tool_input as `content`, or `contentDropped` naming why the hook could not send it, and the call's `toolUseId`). Same token/body
  // validation pattern as agent-activity. v1 only accepts event: 'open'.
  //
  // Content the hub cannot use does not fail the request: a signal whose content is unusable is still a valid
  // pending-answer signal, so it is accepted without the content (the chat shows the banner with the reason)
  // and the reason is logged. A signal that names no known window is dropped the same way and logged, and the
  // answer says so (`recorded: false`) — the hooks ignore the body, so they behave as before.
  registerRoute(fastify, 'POST /api/webhooks/agent-interaction', async (request, reply) => {
    if (!verifyToken(request.headers.authorization)) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }

    const raw = request.body;
    if (!raw || typeof raw !== 'object') {
      return reply.status(400).send({ error: 'JSON body required' });
    }
    const body = raw as {
      serverName?: unknown;
      sessionName?: unknown;
      windowIndex?: unknown;
      windowName?: unknown;
      paneIndex?: unknown;
      event?: unknown;
      content?: unknown;
      contentDropped?: unknown;
      toolUseId?: unknown;
      muxPaneRef?: unknown;
      misaoPaneId?: unknown;
      occurredAtMs?: unknown;
    };
    const occurredAtMs = readOccurredAtMs(body, request.log);

    const misaoPaneId = readMisaoPaneId(body);
    if (misaoPaneId !== undefined) {
      if (typeof body.serverName !== 'string' || body.serverName === '') {
        return reply.status(400).send({ error: 'serverName required' });
      }
      if (misaoPaneId === null) {
        return reply.status(400).send({ error: 'misaoPaneId must be a misao pane id' });
      }
      if (body.event !== 'open') {
        return reply.status(400).send({ error: 'event must be "open"' });
      }
      const serverName = resolveServerName(body.serverName);
      const resolved = await misao.resolvePane(serverName, misaoPaneId);
      if (!resolved) {
        request.log.warn({ serverName, misaoPaneId }, 'agent-interaction dropped: no registered window owns this misao pane');
        return { ok: true as const, recorded: false, reason: 'window_not_found' as const };
      }
      const contentFields = readQuestionFields(body, request.log, { serverName, misaoPaneId });
      recordInteractionSignal({
        serverName,
        target: { windowId: resolved.windowId, paneIndex: resolved.ordinal },
        event: body.event,
        timestamp: Date.now(),
        occurredAtMs,
        ...contentFields,
      });
      return { ok: true as const, recorded: true };
    }

    if (typeof body.serverName !== 'string' || body.serverName === '') {
      return reply.status(400).send({ error: 'serverName required' });
    }
    if (typeof body.sessionName !== 'string' || body.sessionName === '') {
      return reply.status(400).send({ error: 'sessionName required' });
    }
    if (typeof body.windowName !== 'string' || body.windowName === '') {
      return reply.status(400).send({ error: 'windowName required' });
    }
    if (typeof body.windowIndex !== 'number' || !Number.isFinite(body.windowIndex)) {
      return reply.status(400).send({ error: 'windowIndex must be a finite number' });
    }
    if (typeof body.paneIndex !== 'number' || !Number.isFinite(body.paneIndex)) {
      return reply.status(400).send({ error: 'paneIndex must be a finite number' });
    }
    if (body.event !== 'open') {
      return reply.status(400).send({ error: 'event must be "open"' });
    }

    const serverName = resolveServerName(body.serverName);
    const hints = { serverName, sessionName: body.sessionName, windowIndex: body.windowIndex, windowName: body.windowName, paneIndex: body.paneIndex };
    const contentFields = readQuestionFields(body, request.log, hints);
    const interactionMuxPaneRef = typeof body.muxPaneRef === 'string' && isPaneHandleLike(body.muxPaneRef, 'tmux')
      ? body.muxPaneRef : undefined;

    const matched = recordInteractionSignal({
      serverName,
      target: {
        sessionName: body.sessionName,
        windowIndex: body.windowIndex,
        windowName: body.windowName,
        paneIndex: body.paneIndex,
      },
      event: body.event,
      timestamp: Date.now(),
      occurredAtMs,
      ...contentFields,
      muxPaneRef: interactionMuxPaneRef,
    });
    if (matched === 0) {
      request.log.warn(hints, 'agent-interaction dropped: no agent window matches this tmux pane');
      return { ok: true as const, recorded: false, reason: 'window_not_found' as const };
    }
    return { ok: true as const, recorded: true };
  });

  done();
};

/**
 * The question fields of an interaction signal, from the body's `content`, `contentDropped` and `toolUseId`. A reason the question's
 * content is missing is logged here, once, with the hints that locate the window. A `toolUseId` that is not an ID is dropped (logged):
 * the signal then counts as one from a hook that does not know the ID, which can show a banner but cannot be answered from the chat.
 */
function readQuestionFields(
  body: { content?: unknown; contentDropped?: unknown; toolUseId?: unknown },
  log: { warn: (obj: object, msg: string) => void },
  hints: Record<string, unknown>,
): Pick<InteractionSignal, 'content' | 'contentIssue' | 'toolUseId'> {
  const toolUseId = readToolUseId(body.toolUseId, log, hints);
  const result = parseInteractionContent(body.content, body.contentDropped);
  if (result.status === 'ok') return { content: result.content, ...toolUseId };
  if (result.status === 'dropped') {
    log.warn({ ...hints, issue: result.issue }, 'agent-interaction question content not usable; the chat shows the banner');
    return { contentIssue: result.issue, ...toolUseId };
  }
  return toolUseId;
}

function readToolUseId(raw: unknown, log: { warn: (obj: object, msg: string) => void }, hints: Record<string, unknown>): Pick<InteractionSignal, 'toolUseId'> {
  if (raw === undefined) return {};
  const parsed = toolUseIdSchema.safeParse(raw);
  if (parsed.success) return { toolUseId: parsed.data };
  log.warn(hints, 'agent-interaction toolUseId is not a tool_use ID; treating the signal as one without an ID');
  return {};
}

export default webhookRoutes;
