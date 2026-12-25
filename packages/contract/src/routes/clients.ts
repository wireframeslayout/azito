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

export const clientRouteContract = {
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
