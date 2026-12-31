import { z } from 'zod';
import { apiErrorSchema, okSchema } from '../common';
import type { RouteDefinition } from '../route';

const serverQuery = z.object({ server: z.string() });

export const browserRouteContract = {
  'GET /api/browser/status': {
    summary: "The shared browser of a server.", query: serverQuery,
    response: z.object({
      running: z.boolean(), clientCount: z.number(),
      pages: z.array(z.object({ id: z.string(), group: z.string(), clientCount: z.number(), url: z.string().nullable() })),
    }),
    errors: {
      400: apiErrorSchema,
      // The browser of an agent server could not be asked: not the same as none being open.
      502: z.object({ error: z.string(), code: z.enum(['agent_outdated', 'unreachable', 'timeout', 'failed']) }),
    },
  },
  'POST /api/browser/stop': { summary: 'Stop the browser of a server.', query: serverQuery, response: okSchema, errors: { 400: apiErrorSchema } },
  'POST /api/browser/keepalive': {
    summary: 'Keep tab groups from being closed as idle.', body: z.object({ server: z.string(), groups: z.array(z.string()) }),
    response: okSchema, errors: { 400: apiErrorSchema },
  },
  'POST /api/browser/open': {
    summary: 'Open a tab. A task owns what it opens and gets no CDP endpoint.',
    body: z.object({ server: z.string(), url: z.string().optional(), holdSeconds: z.number().optional(), taskId: z.number().optional(), label: z.string().optional() }),
    response: z.object({ groupId: z.string(), tabId: z.string(), targetId: z.string().nullable(), cdpEndpoint: z.string().optional(), cdpUnavailable: z.string().optional() }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 500: apiErrorSchema, 502: apiErrorSchema, 504: apiErrorSchema },
  },
  'POST /api/browser/close-group': {
    summary: 'Close a tab group. A task only its own.',
    body: z.object({ server: z.string(), group: z.string() }),
    response: okSchema,
    errors: { 400: apiErrorSchema, 502: z.object({ error: z.literal('agent_close_group_failed'), message: z.string() }) },
  },
  'GET /api/browser/devtools': {
    summary: 'The address of the DevTools of one tab.',
    query: z.object({ server: z.string(), page: z.string().optional(), group: z.string().optional() }),
    response: z.object({ inspectorUrl: z.string() }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema },
  },
  'GET /devtools-fe/*': {
    summary: 'The DevTools frontend, fetched from the Chrome DevTools CDN (`@<revision>/<file>`).',
    params: z.object({ '*': z.string() }),
    responseType: 'binary',
    errors: { 400: apiErrorSchema },
    // The CDN's own status is passed on, whatever it is.
    otherErrors: apiErrorSchema,
  },
} satisfies Record<string, RouteDefinition>;
