import { z } from 'zod';
import { apiErrorSchema, okSchema, batchOwnerShape } from '../common';
import type { RouteDefinition } from '../route';
import { resourceCheckSchema, windowSchema } from './shapes';

/** Request bodies are snake_case. The window routes refuse a field they do not know. */
const text = z.string().nullable().optional();
const registration = {
  server_name: z.string(), tmux_target: z.string().optional(), ref: z.string().optional(), label: text, window_type: z.string().optional(),
  worker_type: text, worker_model: text, working_directory: text,
};
const force = z.object({ force: z.boolean().optional() });
const name = z.object({ name: z.string() });

const id = z.object({ id: z.string() });
const pane = z.object({ id: z.string(), ordinal: z.string() });
const notFound = { 404: apiErrorSchema };
/** A refused body says which fields it does not know (`unknown_fields`) or cannot read (`invalid_body`); a mux, why it cannot serve. */
const refused = apiErrorSchema.extend({
  unknown: z.array(z.string()).optional(), accepted: z.array(z.string()).optional(), issues: z.array(z.unknown()).optional(),
  kind: z.string().optional(), reason: z.string().optional(),
});
/** What is in the way of starting: `insufficient_resources` carries the measurement, `session_already_running` the window; `parent_archived` / `thread_archived` when the thread was archived. */
const busy = apiErrorSchema.extend({
  ...batchOwnerShape,
  resources: z.unknown().optional(), windowId: z.number().optional(), sessionId: z.string().optional(), taskId: z.number().optional(),
  /** With `conversation_held`: who has the conversation (`chat` or `cli`). */
  holder: z.string().optional(),
});
const paneErrors = { 400: refused, ...notFound, 409: apiErrorSchema, 500: apiErrorSchema };
const resourceCheck = { resourceCheck: resourceCheckSchema.optional() };
const paneLayout = windowSchema.shape.paneLayout.unwrap();

const activitySchema = z.object({
  windowId: z.number(),
  serverName: z.string(),
  target: z.string(),
  status: z.enum(['working', 'idle', 'offline']),
  completedAt: z.number().nullable(),
  interruptedAt: z.number().nullable(),
  /** For diagnostics only. */
  tailState: z.string().optional(),
  lastEntryTimestampMs: z.number().nullable().optional(),
  taskId: z.number().optional(),
  projectId: z.number().optional(),
  label: z.string().optional(),
});

export const windowRouteContract = {
  'GET /api/projects/:id/windows': { summary: "A project's windows.", params: id, response: z.array(windowSchema), errors: notFound },
  'POST /api/projects/:id/windows': {
    summary: 'Register a window with a project; one that is registered already is moved to it.',
    params: id,
    body: z.object({ ...registration, agent_session_id: text, launch_command: text }),
    response: z.object({ ok: z.literal(true), id: z.number() }),
    errors: { 400: refused, ...notFound },
  },
  'POST /api/projects/:id/windows/session': {
    summary: 'Register every window of a session with a project.',
    params: id,
    body: z.object({ server_name: z.string(), session: z.string(), kind: z.enum(['tmux', 'misao']).optional() }),
    response: z.object({ ok: z.literal(true), count: z.number(), ids: z.array(z.number()) }),
    errors: { 400: refused, ...notFound },
  },
  'GET /api/tasks/:id/windows': { summary: "A task's windows.", params: id, response: z.array(windowSchema), errors: notFound },
  'POST /api/tasks/:id/windows': {
    summary: "Register a window with a task; a project's window becomes the task's.",
    params: id,
    body: z.object(registration),
    response: z.object({ ok: z.literal(true), id: z.number(), tmuxTarget: z.string(), adopted: z.literal(true).optional() }),
    errors: { 400: refused, ...notFound, 409: busy },
  },
  'PUT /api/windows/:id': {
    summary: 'Change a registered window; a field left out keeps its value.',
    params: id,
    body: z.object({
      label: text, agent_session_id: text, launch_command: text, worker_model: text, working_directory: text,
      window_type: z.string().optional(), worker_type: text,
    }),
    response: okSchema,
    errors: { 400: refused, ...notFound },
  },
  'DELETE /api/windows/:id': { summary: 'Forget a window; the pane keeps running.', params: id, response: okSchema, errors: notFound },
  'POST /api/windows/:id/launch-agent': {
    summary: "Type an agent's launch line into the window (not on a Windows host).",
    params: id,
    body: z.object({ command: z.string(), force: z.boolean().optional() }),
    response: z.object({ ok: z.literal(true), supervised: z.boolean(), ...resourceCheck }),
    errors: { 400: refused, ...notFound, 409: busy, 501: apiErrorSchema },
  },
  'POST /api/windows/:id/respawn': {
    summary: 'Make the window again, resuming its conversation.',
    params: id,
    body: force,
    response: z.object({ ok: z.literal(true), tmuxTarget: z.string(), windowId: z.number(), notRestored: z.array(z.string()).optional(), ...resourceCheck }),
    errors: { 400: refused, ...notFound, 403: apiErrorSchema, 409: busy, 501: apiErrorSchema },
  },
  'POST /api/windows/:id/sleep': { summary: 'End an agent window, keeping its conversation.', params: id, response: okSchema, errors: { 400: apiErrorSchema, ...notFound } },
  'POST /api/windows/:id/capture-panes': {
    summary: "Record the window's pane layout.",
    params: id,
    response: z.object({ ok: z.literal(true), paneLayout }),
    errors: notFound,
  },
  'POST /api/windows/:id/capture-session': {
    summary: "Find the conversation of the window's agent and record it.",
    params: id,
    response: z.object({ ok: z.literal(true), agentSessionId: z.string() }),
    errors: { 400: apiErrorSchema, ...notFound },
  },
  'GET /api/windows/pane-loading-state': {
    summary: 'Whether the agent of a window has come up. Named by `windowId`, or `server_name` and `tmux_target`.',
    query: z.object({ server_name: z.string().optional(), tmux_target: z.string().optional(), windowId: z.string().optional() }),
    response: z.object({ supervised: z.boolean(), ready: z.boolean().nullable(), childCommand: z.string().nullable() }),
    errors: { 400: apiErrorSchema, ...notFound },
  },
  'GET /api/windows/activity-status': { summary: 'Working, idle or offline, by looking at the processes. For diagnostics.', response: z.array(activitySchema) },
  'DELETE /api/windows/:id/kill': {
    summary: "End the window's panes and forget it.",
    params: id,
    response: z.object({ ok: z.boolean(), identity: z.object({ sessionName: z.string(), windowName: z.string() }).optional() }),
    errors: { ...notFound, 500: apiErrorSchema },
  },
  'PUT /api/windows/:id/rename': { summary: 'Rename the window.', params: id, body: name, response: okSchema, errors: paneErrors },
  'POST /api/windows/:id/focus': { summary: 'Show the window.', params: id, response: okSchema, errors: notFound },
  'POST /api/windows/:id/panes': {
    summary: 'Split a pane of the window.',
    params: id,
    body: z.object({ ordinal: z.number().optional(), direction: z.string().optional() }),
    response: okSchema,
    errors: paneErrors,
  },
  'GET /api/windows/:id/panes/:ordinal/capture': {
    summary: 'The text of a pane.',
    params: pane,
    query: z.object({ start: z.string().optional(), end: z.string().optional(), history: z.string().optional() }),
    response: z.object({ content: z.string() }),
    errors: notFound,
  },
  'POST /api/windows/:id/panes/:ordinal/send-keys': {
    summary: 'Type into a pane.', params: pane, body: z.object({ keys: z.array(z.string()) }), response: okSchema, errors: paneErrors,
  },
  'POST /api/windows/:id/panes/:ordinal/zoom': { summary: 'Zoom a pane.', params: pane, response: okSchema, errors: paneErrors },
  'POST /api/windows/:id/panes/:ordinal/unzoom': { summary: 'Undo the zoom.', params: pane, response: okSchema, errors: paneErrors },
  'PUT /api/windows/:id/panes/:ordinal/rename': { summary: 'Title a pane.', params: pane, body: name, response: okSchema, errors: paneErrors },
  'DELETE /api/windows/:id/panes/:ordinal': {
    summary: 'Close a pane.', params: pane, query: z.object({ handle: z.string().optional() }), response: okSchema, errors: paneErrors,
  },
} satisfies Record<string, RouteDefinition>;
