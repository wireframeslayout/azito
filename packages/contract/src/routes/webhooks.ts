import { z } from 'zod';
import { apiErrorSchema, okSchema } from '../common';
import type { RouteDefinition } from '../route';

// Sent by the harness hooks and tmux, with the webhook token (not the UI token). A body from a tmux pane carries the tmux
// fields; one from a misao pane carries `misaoPaneId` instead.

const paneFields = {
  serverName: z.string(),
  sessionName: z.string().optional(),
  windowIndex: z.number().optional(),
  windowName: z.string().optional(),
  paneIndex: z.number().optional(),
  muxPaneRef: z.string().optional(),
  misaoPaneId: z.string().optional(),
};

const interactionResult = z.object({ ok: z.literal(true), recorded: z.boolean(), reason: z.literal('window_not_found').optional() });

export const webhookRouteContract = {
  'POST /api/webhooks/agent-subagent': {
    summary: 'The subagents of a session changed.',
    selfAuthenticated: true,
    body: z.object({ ...paneFields, sessionId: z.string(), event: z.literal('subagent') }),
    response: okSchema,
    errors: { 400: apiErrorSchema },
  },
  'POST /api/webhooks/agent-done': {
    summary: 'An agent finished (`taskId`, or `server`).',
    selfAuthenticated: true,
    body: z.object({ taskId: z.number().optional(), server: z.string().optional(), window: z.string().optional(), status: z.string().optional(), summary: z.string().optional() }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 404: apiErrorSchema },
  },
  'POST /api/webhooks/agent-activity': {
    summary: 'An agent started or stopped a turn, or a session started.',
    selfAuthenticated: true,
    body: z.object({
      ...paneFields,
      event: z.enum(['start', 'stop', 'session']),
      sessionId: z.string().optional(),
      claudeConfigDir: z.string().optional(),
      claudeConfigDirExplicit: z.boolean().optional(),
      hookTimestamp: z.string().optional(),
      occurredAtMs: z.number().optional(),
    }),
    response: okSchema,
    errors: { 400: apiErrorSchema },
  },
  'POST /api/webhooks/agent-interaction': {
    summary: 'An agent is waiting for an answer.',
    selfAuthenticated: true,
    body: z.object({
      ...paneFields,
      event: z.literal('open'),
      /** The AskUserQuestion `tool_input`. */
      content: z.unknown().optional(),
      contentDropped: z.unknown().optional(),
      toolUseId: z.string().optional(),
      occurredAtMs: z.number().optional(),
    }),
    response: interactionResult,
    errors: { 400: apiErrorSchema },
  },
  'POST /api/hooks/tmux': {
    summary: 'A tmux hook fired: the sessions of the server are listed again.',
    selfAuthenticated: true,
    query: z.object({ event: z.string(), server: z.string(), session: z.string().optional() }),
    response: z.object({ ok: z.literal(true), ignored: z.literal(true).optional() }),
    errors: { 400: apiErrorSchema },
  },
} satisfies Record<string, RouteDefinition>;
