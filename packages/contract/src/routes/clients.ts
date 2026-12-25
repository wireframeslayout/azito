import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

// Registered devices and their tokens. Every route takes the UI token itself (the server's preHandler): no registered
// client, whatever its scope, may manage clients. No `access`: tasks have none either.

const kindSchema = z.enum(['browser', 'mobile', 'desktop', 'cli', 'other']);
const scopeSchema = z.enum(['operator', 'read']);
/** The server stores it trimmed: the check looks at the trimmed text, the value itself is not replaced. */
const nameSchema = z.string().trim().min(1).max(64);

const clientSchema = z.object({
  id: z.number(),
  name: z.string(),
  kind: kindSchema,
  scope: scopeSchema,
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});

/** `token` is only ever returned here: the hub keeps a hash. */
const issuedSchema = z.object({ client: clientSchema, token: z.string() });

const params = z.object({ id: z.string() });

const codeStatusSchema = z.enum(['pending', 'used', 'replaced', 'exhausted', 'expired']);

export const clientRouteContract = {
  'GET /api/auth/me': {
    summary: 'Whose token this is. Any signed-in caller, `read` devices included.',
    response: z.union([
      // `readableRoutes`: only for a `read` device, the route patterns it may GET.
      z.object({ kind: z.literal('client'), client: clientSchema, readableRoutes: z.array(z.string()).optional() }),
      z.object({ kind: z.enum(['operator', 'task', 'trigger', 'runtime', 'agent']) }),
    ]),
    access: { classes: ['client'], operation: 'auth.me' },
    validateInput: true,
  },
  'POST /api/pairing-codes': {
    summary: 'Issue a one-time pairing code; the previous one stops working. UI token only.',
    body: z.strictObject({ scope: scopeSchema }),
    response: z.object({ id: z.number(), code: z.string(), scope: scopeSchema, ttlSeconds: z.number() }),
    validateInput: true,
  },
  'GET /api/pairing-codes/:id': {
    summary: 'What became of a pairing code. UI token only.',
    params,
    response: z.object({ status: codeStatusSchema, clientId: z.number().nullable() }),
    errors: { 404: apiErrorSchema },
    validateInput: true,
  },
  'POST /api/pairing/claim': {
    selfAuthenticated: true,
    summary: 'Register this device with a pairing code and get its token. No authentication: the code is the credential.',
    body: z.strictObject({ code: z.string().min(1).max(32), name: nameSchema, kind: kindSchema }),
    response: issuedSchema,
    errors: { 400: apiErrorSchema, 429: apiErrorSchema.extend({ retryAfterSeconds: z.number() }) },
    validateInput: true,
  },
  'POST /api/ws-ticket': {
    summary: 'A one-time ticket for one `/ws` connection of the given mode (null: the terminal). `read` devices: `events` only.',
    body: z.strictObject({ mode: z.string().max(32).nullable() }),
    response: z.object({ ticket: z.string() }),
    access: { classes: ['client'], operation: 'ws.ticket' },
    validateInput: true,
  },
  'GET /api/clients': {
    summary: 'The registered clients. UI token only.',
    response: z.array(clientSchema),
    validateInput: true,
  },
  'POST /api/clients': {
    summary: 'Register a client and issue its token. UI token only.',
    body: z.strictObject({ name: nameSchema, kind: kindSchema, scope: scopeSchema }),
    response: issuedSchema,
    validateInput: true,
  },
  'PATCH /api/clients/:id': {
    summary: 'Rename a client. UI token only.',
    params,
    body: z.strictObject({ name: nameSchema }),
    response: clientSchema,
    errors: { 404: apiErrorSchema },
    validateInput: true,
  },
  'POST /api/clients/:id/revoke': {
    summary: 'Revoke a client: its token stops working and its connections are cut. UI token only.',
    params,
    response: clientSchema,
    errors: { 404: apiErrorSchema },
    validateInput: true,
  },
  'POST /api/clients/:id/token': {
    summary: "Replace a client's token. UI token only.",
    params,
    response: issuedSchema,
    errors: { 404: apiErrorSchema, 409: apiErrorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
