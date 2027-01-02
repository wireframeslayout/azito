import { z } from 'zod';
import { apiErrorSchema, conversationsRefusalSchema } from '../common';
import type { RouteDefinition } from '../route';

const name = z.object({ name: z.string() });

const guardSettings = { enabled: z.boolean(), memAvailablePercentMin: z.number(), loadPerCoreMax: z.number() };

const measurementSchema = z.object({
  memAvailablePercent: z.number(),
  /** null: the host has no load average (Windows). */
  loadPerCore: z.number().nullable(),
  memTotalBytes: z.number(),
  memAvailableBytes: z.number(),
  diskUsedPercent: z.number().nullable(),
  diskUsedBytes: z.number().nullable(),
  diskTotalBytes: z.number().nullable(),
});
const unavailableSchema = z.object({ reason: z.enum(['agent_outdated', 'unreachable', 'timeout', 'failed']) });

const misaoDaemonSchema = z.object({ installed: z.boolean(), version: z.string().optional(), daemonVersion: z.string().optional(), detail: z.string().optional() });
const misaoRunResult = z.object({
  ok: z.literal(true),
  version: z.string(),
  runningVersion: z.string(),
  startMethod: z.enum(['systemd', 'nohup', 'taskscheduler', 'running']),
  updateAvailable: z.boolean(),
  steps: z.array(z.string()),
  daemon: misaoDaemonSchema,
});
const misaoRefusal = apiErrorSchema.extend({ steps: z.array(z.string()).optional() });
const misaoErrors = { 400: misaoRefusal, 404: apiErrorSchema, 409: misaoRefusal, 502: misaoRefusal };

export const serverOpsRouteContract = {
  'GET /api/settings/resource-guard': { summary: 'The limits under which nothing new is started.', response: z.object(guardSettings) },
  'PUT /api/settings/resource-guard': {
    summary: 'Change the limits.',
    body: z.object({ enabled: z.boolean().optional(), memAvailablePercentMin: z.number().optional(), loadPerCoreMax: z.number().optional() }).optional(),
    response: z.object({ ok: z.literal(true), ...guardSettings }),
    errors: { 400: apiErrorSchema },
  },
  'GET /api/servers/resources': {
    summary: 'Measured resources of every server.',
    response: z.object({
      ...guardSettings,
      servers: z.array(z.object({
        serverName: z.string(), type: z.enum(['local', 'agent']), measurement: measurementSchema.nullable(), unavailable: unavailableSchema.nullable(),
      })),
    }),
  },
  'GET /api/servers/:name/resources': {
    summary: 'Measured resources of one server; `detail=1` adds the memory of each window.',
    params: name,
    query: z.object({ detail: z.string().optional() }),
    response: z.object({
      ...guardSettings,
      serverName: z.string(),
      type: z.enum(['local', 'agent']),
      measurement: measurementSchema.nullable(),
      unavailable: unavailableSchema.nullable(),
      windows: z.array(z.object({ target: z.string(), ref: z.string(), rssBytes: z.number() })).optional(),
    }),
    errors: { 404: apiErrorSchema },
  },
  'POST /api/servers/:name/agent/uninstall': {
    summary: 'Remove the agent from a Windows host. Operator only.',
    params: name,
    body: z.object({ removeMisao: z.boolean().optional(), evenIfUnreachable: z.boolean().optional() }).optional(),
    response: z.object({
      ok: z.boolean(),
      steps: z.array(z.object({ id: z.string(), outcome: z.enum(['done', 'absent', 'failed', 'skipped']), detail: z.string().optional(), detailCode: z.string().optional(), detailValues: z.record(z.string(), z.union([z.string(), z.number()])).optional(), detailParts: z.array(z.object({ code: z.string(), values: z.record(z.string(), z.union([z.string(), z.number()])).optional() })).optional() })),
    }),
    errors: { 400: apiErrorSchema, 404: apiErrorSchema, 409: conversationsRefusalSchema, 501: apiErrorSchema },
  },
  'GET /api/servers/:name/install-misao': {
    summary: 'How the last misao install or update of the server goes.',
    params: name,
    response: z.object({
      state: z.enum(['idle', 'running', 'done', 'failed']), action: z.enum(['install', 'update']).optional(), steps: z.array(z.string()),
      error: z.string().optional(), code: z.string().optional(),
    }),
    errors: { 404: apiErrorSchema },
  },
  'POST /api/servers/:name/install-misao': { summary: 'Put misao on an agent server. Operator only.', params: name, response: misaoRunResult, errors: misaoErrors },
  'POST /api/servers/:name/update-misao': {
    summary: "Switch the server's misao to the bundled release; every pane closes. Operator only.", params: name, response: misaoRunResult, errors: misaoErrors,
  },
} satisfies Record<string, RouteDefinition>;

