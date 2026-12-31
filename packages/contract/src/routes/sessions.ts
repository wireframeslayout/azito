import { z } from 'zod';
import { apiErrorSchema, okSchema } from '../common';
import type { RouteDefinition } from '../route';
import { muxKindSchema, resourceCheckSchema } from './shapes';

// Mux sessions, windows and panes. The routes addressed by tmux names (`sessions`, `windows/:target`, `panes/:target`) are
// tmux only; those under `mux/` take a MuxRef and work with every mux.

const name = z.object({ name: z.string() });
const session = z.object({ name: z.string(), session: z.string() });
const sessionWindow = z.object({ name: z.string(), session: z.string(), window: z.string() });
const target = z.object({ name: z.string(), target: z.string() });
const workspace = z.object({ name: z.string(), workspace: z.string() });

const paneSchema = z.object({
  index: z.number(), ordinal: z.number(), handle: z.string().optional(), command: z.string(), title: z.string(), width: z.number(), height: z.number(),
  active: z.boolean(), pid: z.number(), processState: z.enum(['running', 'exited', 'stopped', 'unknown']).optional(), commandKnown: z.boolean().optional(),
});
const listedSessionSchema = z.object({
  kind: muxKindSchema,
  name: z.string(),
  windowCount: z.number(),
  attached: z.boolean(),
  created: z.number(),
  windows: z.array(z.object({
    index: z.number(), name: z.string(), active: z.boolean(), activity: z.number(), panes: z.array(paneSchema),
    /** `formatMuxRef` of the window. */
    ref: z.string(),
    windowId: z.number().nullable(),
  })),
});

const resourceCheck = { resourceCheck: resourceCheckSchema.optional() };
/** `insufficient_resources` carries the measurement, `mux_kind_unavailable` the kind, `window_exists` the name. */
const createError = apiErrorSchema.extend({
  kind: muxKindSchema.optional(), reason: z.string().optional(), resources: z.unknown().optional(), windowName: z.string().optional(),
  sessionId: z.string().optional(), holder: z.string().optional(),
  /** `false`: refused before anything was asked of the mux, so nothing was made. */
  created: z.literal(false).optional(),
});
/** A strict body: `unknown_fields` names them and what is accepted; `invalid_body` carries the issues. */
const bodyError = apiErrorSchema.extend({
  unknown: z.array(z.string()).optional(), accepted: z.array(z.string()).optional(),
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});
const errors = { 400: bodyError, 404: apiErrorSchema, 409: apiErrorSchema, 500: apiErrorSchema };
const createErrors = { 400: bodyError, 404: apiErrorSchema, 409: createError, 500: apiErrorSchema };

const launchSchema = z.object({ command: z.string(), workerType: z.string().nullable().optional(), workingDirectory: z.string().nullable().optional() });
const createdWindow = {
  ref: z.string(), target: z.string(), windowName: z.string(), agentSessionId: z.string().nullable().optional(), ...resourceCheck,
};
const captureResponse = z.object({ content: z.string() });
const captureQuery = z.object({ start: z.string().optional(), end: z.string().optional(), history: z.string().optional() });
const keys = z.object({ keys: z.array(z.string()) });

export const sessionRouteContract = {
  'GET /api/servers/:name/sessions': {
    summary: 'The sessions of a server. With `detail=1`, also the muxes that could not be listed.',
    params: name,
    query: z.object({ detail: z.string().optional() }),
    response: z.union([
      z.array(listedSessionSchema),
      z.object({
        sessions: z.array(listedSessionSchema),
        unavailable: z.array(z.object({ kind: muxKindSchema, reason: z.string(), detail: z.string().optional() })),
        listedKinds: z.array(muxKindSchema),
      }),
    ]),
    errors: { 404: apiErrorSchema, 500: apiErrorSchema },
  },
  'POST /api/servers/:name/sessions': {
    summary: 'Make a tmux session.', params: name,
    body: z.object({ name: z.string(), command: z.string().optional(), windowName: z.string().optional(), force: z.boolean().optional() }),
    response: z.object({ ok: z.literal(true), windowName: z.string(), ...resourceCheck }),
    errors: createErrors,
  },
  'POST /api/servers/:name/sessions/:session/windows': {
    summary: 'Make a tmux window.', params: session,
    body: z.object({ name: z.string().optional(), force: z.boolean().optional() }).optional(),
    response: z.object({ ok: z.literal(true), windowName: z.string(), windowId: z.null(), ref: z.string(), ...resourceCheck }),
    errors: createErrors,
  },
  'POST /api/servers/:name/sessions/:session/windows/:window/panes': {
    summary: 'Split a tmux window (deprecated).', params: sessionWindow, body: z.object({ direction: z.string().optional() }).optional(), response: okSchema, errors,
  },
  'DELETE /api/servers/:name/sessions/:session': { summary: 'End a tmux session and forget its windows.', params: session, response: okSchema, errors },
  'DELETE /api/servers/:name/windows/:target': {
    summary: 'Close a tmux window (deprecated).', params: target,
    response: z.object({
      ok: z.literal(true),
      identity: z.object({ sessionName: z.string(), windowName: z.string(), windowIndex: z.number() }).nullable().optional(),
    }),
    errors,
  },
  'DELETE /api/servers/:name/panes/:target': { summary: 'Close a tmux pane (deprecated).', params: target, response: okSchema, errors },
  'PUT /api/servers/:name/sessions/:session/rename': { summary: 'Rename a tmux session.', params: session, body: z.object({ name: z.string() }), response: okSchema, errors },
  'PUT /api/servers/:name/windows/:target/rename': { summary: 'Rename a tmux window.', params: target, body: z.object({ name: z.string() }), response: okSchema, errors },
  'PUT /api/servers/:name/panes/:target/rename': { summary: 'Title a tmux pane.', params: target, body: z.object({ title: z.string() }), response: okSchema, errors },
  'GET /api/servers/:name/panes/:target/capture': { summary: 'The text of a tmux pane.', params: target, query: captureQuery, response: captureResponse, errors },
  'POST /api/servers/:name/panes/:target/send-keys': { summary: 'Type into a tmux pane.', params: target, body: keys, response: okSchema, errors },
  'POST /api/servers/:name/panes/:target/zoom': { summary: 'Zoom a tmux pane.', params: target, response: okSchema, errors },
  'POST /api/servers/:name/panes/:target/unzoom': { summary: 'Undo the zoom.', params: target, response: okSchema, errors },
  'POST /api/servers/:name/mux/windows/:ref/kill': {
    summary: 'Close a window.', params: z.object({ name: z.string(), ref: z.string() }),
    response: z.object({ ok: z.boolean(), identity: z.object({ sessionName: z.string(), windowName: z.string() }).optional() }),
    errors,
  },
  'PUT /api/servers/:name/mux/windows/:ref/rename': {
    summary: 'Rename a window.', params: z.object({ name: z.string(), ref: z.string() }), body: z.object({ name: z.string() }), response: okSchema, errors,
  },
  'POST /api/servers/:name/mux/windows/:ref/panes': {
    summary: 'Split a pane of a window.', params: z.object({ name: z.string(), ref: z.string() }),
    body: z.object({ ordinal: z.number().optional(), direction: z.string().optional() }).optional(), response: okSchema, errors,
  },
  'POST /api/servers/:name/mux/windows/:ref/panes/open': {
    summary: 'Open a pane in a window, with a command or a shell.', params: z.object({ name: z.string(), ref: z.string() }),
    body: z.object({ command: z.string().optional() }).optional(), response: okSchema, errors,
  },
  'GET /api/servers/:name/mux/windows/:ref/panes/:ordinal/capture': {
    summary: 'The text of a pane.', params: z.object({ name: z.string(), ref: z.string(), ordinal: z.string() }), query: captureQuery, response: captureResponse, errors,
  },
  'POST /api/servers/:name/mux/windows/:ref/panes/:ordinal/send-keys': {
    summary: 'Type into a pane.', params: z.object({ name: z.string(), ref: z.string(), ordinal: z.string() }), body: keys, response: okSchema, errors,
  },
  'POST /api/servers/:name/mux/windows/:ref/panes/:ordinal/zoom': {
    summary: 'Zoom a pane.', params: z.object({ name: z.string(), ref: z.string(), ordinal: z.string() }), response: okSchema, errors,
  },
  'POST /api/servers/:name/mux/windows/:ref/panes/:ordinal/unzoom': {
    summary: 'Undo the zoom.', params: z.object({ name: z.string(), ref: z.string(), ordinal: z.string() }), response: okSchema, errors,
  },
  'PUT /api/servers/:name/mux/windows/:ref/panes/:ordinal/rename': {
    summary: 'Title a pane.', params: z.object({ name: z.string(), ref: z.string(), ordinal: z.string() }), body: z.object({ name: z.string() }), response: okSchema, errors,
  },
  'DELETE /api/servers/:name/mux/windows/:ref/panes/:ordinal': {
    summary: 'Close a pane (`handle` names it when the position may have shifted).', params: z.object({ name: z.string(), ref: z.string(), ordinal: z.string() }),
    query: z.object({ handle: z.string().optional() }), response: okSchema, errors,
  },
  'POST /api/servers/:name/mux/focus': { summary: 'Show a window.', params: name, body: z.object({ ref: z.string() }), response: okSchema, errors },
  'POST /api/servers/:name/mux/workspaces': {
    summary: 'Make a workspace and its first window.', params: name,
    body: z.object({ name: z.string(), windowName: z.string().optional(), force: z.boolean().optional(), kind: muxKindSchema.optional(), cwd: z.string().optional(), launch: launchSchema.optional() }),
    response: z.object({ ok: z.literal(true), workspaceName: z.string(), ...createdWindow }),
    errors: createErrors,
  },
  'POST /api/servers/:name/mux/workspaces/:workspace/windows': {
    summary: 'Make a window in a workspace.', params: workspace,
    body: z.object({ name: z.string().optional(), force: z.boolean().optional(), kind: muxKindSchema.optional(), cwd: z.string().optional(), launch: launchSchema.optional() }).optional(),
    response: z.object({ ok: z.literal(true), ...createdWindow }),
    errors: createErrors,
  },
  'PUT /api/servers/:name/mux/workspaces/:workspace/rename': {
    summary: 'Rename a workspace.', params: workspace, body: z.object({ name: z.string(), kind: muxKindSchema.optional() }), response: okSchema, errors,
  },
  'DELETE /api/servers/:name/mux/workspaces/:workspace': {
    summary: 'Close a workspace and forget its windows.', params: workspace, query: z.object({ kind: z.string().optional() }), response: okSchema, errors,
  },
} satisfies Record<string, RouteDefinition>;
