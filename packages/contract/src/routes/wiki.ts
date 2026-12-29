import { z } from 'zod';
import { apiErrorSchema, invalidRequestSchema } from '../common';
import type { RouteDefinition } from '../route';

// The wiki: pages agents read, proposals, what a person applies. Operator only (the server's preHandler), so no `access`.
// The contract checks the shape; the finer rules (one line, lengths, hidden characters, secrets) stay in the service.

/** The one list of each: the server's types and checks are made from these. */
export const WIKI_PAGE_KINDS = ['rule', 'procedure', 'fact', 'caution'] as const;
export const WIKI_CONFLICTS = ['none', 'yes', 'unknown'] as const;
export const WIKI_PROPOSAL_STATUSES = ['pending', 'applied', 'rejected', 'stale', 'failed'] as const;

const kindSchema = z.enum(WIKI_PAGE_KINDS);
const conflictSchema = z.enum(WIKI_CONFLICTS);
const proposalStatusSchema = z.enum(WIKI_PROPOSAL_STATUSES);
export const scopeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('global') }),
  z.object({ type: z.literal('project'), projectId: z.number().int().positive() }),
]);
/** A number in a query string: the server's check does not convert it. */
const number = z.string().regex(/^[1-9]\d{0,9}$/);

const provenanceSchema = z.object({
  by: z.string(),
  source: z.string(),
  sourceVersion: z.string().optional(),
  sessionId: z.string().optional(),
  external: z.boolean().optional(),
});

const diffLineSchema = z.object({
  type: z.enum(['same', 'add', 'remove']),
  text: z.string(),
  flags: z.object({
    whitespaceOnly: z.literal(true).optional(),
    unusualCharacters: z.array(z.string()).optional(),
    trailingWhitespace: z.literal(true).optional(),
  }).optional(),
});

const pageSummarySchema = z.object({
  scope: scopeSchema,
  pageId: z.string(),
  title: z.string(),
  kind: kindSchema,
  reviewedOn: z.string().nullable(),
  locked: z.boolean(),
  unreviewedAutoUpdate: z.boolean(),
  version: z.string(),
});

const searchHitSchema = pageSummarySchema.extend({ match: z.enum(['all', 'partial']), snippet: z.string() });

const pageSchema = pageSummarySchema.extend({
  source: z.string(),
  body: z.string(),
  unreviewedChanges: z.array(z.object({ operationId: z.number(), addedLines: z.array(z.string()), removedLines: z.array(z.string()) })),
  changesSinceSeen: z.array(diffLineSchema),
  autoApplyBlocked: z.boolean(),
});

const proposalSchema = z.object({
  id: z.number(),
  scope: scopeSchema,
  pageId: z.string(),
  title: z.string(),
  status: proposalStatusSchema,
  isNewPage: z.boolean(),
  provenance: provenanceSchema,
  external: z.boolean(),
  manualReasons: z.array(z.string()),
  conflict: conflictSchema,
  secretFindings: z.array(z.object({ field: z.string(), line: z.number(), type: z.string(), certainty: z.enum(['certain', 'possible']) })),
  revision: z.number(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
});

export const proposalDetailSchema = proposalSchema.extend({
  diff: z.array(diffLineSchema), requiresUnseenConfirmation: z.boolean(), unseenChanges: z.array(diffLineSchema),
});

const historyEntrySchema = z.object({
  operationId: z.number(),
  scope: scopeSchema,
  pageId: z.string(),
  title: z.string(),
  kind: z.enum(['apply', 'revert', 'review']),
  status: z.enum(['done', 'conflict']),
  auto: z.boolean(),
  reverted: z.boolean(),
  reviewed: z.boolean(),
  commit: z.string().nullable(),
  createdAt: z.string(),
  proposalId: z.number().nullable(),
  provenance: provenanceSchema.nullable(),
});

const settingsSchema = z.object({ autoApplyEnabled: z.boolean(), autoApplyMaxLines: z.number().int().min(1).max(100) });
const operationSchema = z.object({ operationId: z.number() });
const okSchema = z.object({ ok: z.literal(true) });
const versionSchema = z.object({ version: z.string().min(1) });

/** `projectId` names a project page; without it the page is a global one. */
const scopeQuery = z.object({ projectId: number.optional() });
const pageParams = z.object({ pageId: z.string() });
const idParams = z.object({ id: z.string() });
/** A shape refusal is `invalid_request`; a refusal of the service carries its own `code`. */
const badRequest = z.union([invalidRequestSchema, apiErrorSchema]);
const errors = { 400: badRequest, 404: apiErrorSchema, 409: apiErrorSchema };

export const wikiRouteContract = {
  'GET /api/wiki/status': {
    summary: 'Whether the wiki can be used, and why not.',
    response: z.object({ available: z.boolean(), reason: z.string().optional() }),
    validateInput: true,
  },
  'GET /api/wiki/pages': {
    summary: 'The pages: global ones and, with projectId, that project (without it, every project).',
    query: scopeQuery,
    response: z.array(pageSummarySchema),
    errors,
    validateInput: true,
  },
  'GET /api/wiki/pages/:pageId': {
    summary: 'One page with what automatic updates nobody has seen changed.',
    params: pageParams,
    query: scopeQuery,
    response: pageSchema,
    errors,
    validateInput: true,
  },
  'POST /api/wiki/pages/:pageId/review': {
    summary: 'A person saw this version of the page. allowAuto lets automatic updates in again after a refusal.',
    params: pageParams,
    query: scopeQuery,
    body: versionSchema.extend({ allowAuto: z.boolean().optional() }),
    response: okSchema,
    errors,
    validateInput: true,
  },
  'POST /api/wiki/pages/:pageId/revert-to-seen': {
    summary: 'Undo every automatic update since a person last saw the page.',
    params: pageParams,
    query: scopeQuery,
    body: versionSchema,
    response: operationSchema,
    errors,
    validateInput: true,
  },
  'GET /api/wiki/search': {
    summary: 'Search titles and bodies. A sentence that matches nowhere as a whole gets partial matches.',
    query: z.object({ q: z.string(), projectId: number.optional(), limit: number.optional() }),
    response: z.array(searchHitSchema),
    errors,
    validateInput: true,
  },
  'POST /api/wiki/proposals': {
    summary: 'Propose a page or a change. A small fact update may be applied at once.',
    body: z.object({
      scope: scopeSchema,
      pageId: z.string().optional(),
      baseVersion: z.string().optional(),
      title: z.string().optional(),
      kind: kindSchema.optional(),
      source: z.string().optional(),
      locked: z.boolean().optional(),
      body: z.string(),
      conflict: conflictSchema,
      autoApply: z.boolean().optional(),
      provenance: provenanceSchema,
    }),
    status: 201,
    response: z.object({
      proposalId: z.number(),
      pageId: z.string(),
      autoApplied: z.boolean(),
      operationId: z.number().nullable(),
      manualReasons: z.array(z.string()),
    }),
    errors,
    validateInput: true,
  },
  'GET /api/wiki/proposals': {
    summary: 'The proposals, newest first.',
    query: z.object({ projectId: number.optional(), status: proposalStatusSchema.optional() }),
    response: z.array(proposalSchema),
    errors,
    validateInput: true,
  },
  'GET /api/wiki/proposals/:id': {
    summary: 'One proposal with its difference.',
    params: idParams,
    response: proposalDetailSchema,
    errors,
    validateInput: true,
  },
  'POST /api/wiki/proposals/:id/apply': {
    summary: 'Apply the revision of the proposal that was looked at.',
    params: idParams,
    body: z.object({ revision: z.number().int().positive(), acknowledgeSecrets: z.boolean().optional(), confirmUnseen: z.boolean().optional() }),
    response: operationSchema,
    errors,
    validateInput: true,
  },
  'POST /api/wiki/proposals/:id/reject': {
    summary: 'Reject a proposal. Automatic updates of the page stop until a person allows them.',
    params: idParams,
    response: okSchema,
    errors,
    validateInput: true,
  },
  'GET /api/wiki/history': {
    summary: 'What changed the pages, newest first.',
    query: z.object({ projectId: number.optional(), pageId: z.string().optional() }),
    response: z.array(historyEntrySchema),
    errors,
    validateInput: true,
  },
  'GET /api/wiki/operations/:id/diff': {
    summary: 'What taking this change back would remove and bring back.',
    params: idParams,
    response: z.object({ revertible: z.boolean(), diff: z.array(diffLineSchema) }),
    errors,
    validateInput: true,
  },
  'POST /api/wiki/operations/:id/revert': {
    summary: 'Take one applied change back, when nothing changed the page since.',
    params: idParams,
    response: operationSchema,
    errors,
    validateInput: true,
  },
  'GET /api/wiki/settings': {
    summary: 'The automatic update settings.',
    response: settingsSchema,
    validateInput: true,
  },
  'PUT /api/wiki/settings': {
    summary: 'Change the automatic update settings.',
    body: settingsSchema,
    response: settingsSchema,
    errors,
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
