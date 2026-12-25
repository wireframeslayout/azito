// The shapes accepted from outside (routes and MCP share them; the contract package can take them over).
import { z } from 'zod';
import { WIKI_CONFLICTS, WIKI_PAGE_KINDS, WIKI_PROPOSAL_STATUSES, WikiError } from './wikiTypes';

export const BODY_MAX_CHARS = 200_000;
const LINE_MAX_CHARS = 200;

/** One line without control characters: it goes into a page's front matter. */
const line = z.string().trim().min(1).max(LINE_MAX_CHARS).regex(/^[^\p{Cc}\u2028\u2029]*$/u, 'must be a single line');
const projectId = z.number().int().positive();

export const scopeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('global') }),
  z.object({ type: z.literal('project'), projectId }),
]);

export const proposalInputSchema = z.object({
  scope: scopeSchema,
  pageId: z.string().optional(),
  baseVersion: z.string().max(64).optional(),
  title: line.optional(),
  kind: z.enum(WIKI_PAGE_KINDS).optional(),
  source: line.optional(),
  locked: z.boolean().optional(),
  body: z.string().max(BODY_MAX_CHARS).refine((s) => !s.includes('\0'), 'must not contain NUL'),
  conflict: z.enum(WIKI_CONFLICTS),
  autoApply: z.boolean().optional(),
  provenance: z.object({
    by: line,
    source: line,
    sourceVersion: line.optional(),
    sessionId: line.optional(),
    external: z.boolean().optional(),
  }),
});

export const settingsSchema = z.object({
  autoApplyEnabled: z.boolean(),
  autoApplyMaxLines: z.number().int().min(1).max(100),
});

export const applySchema = z.object({ revision: z.number().int().positive(), acknowledgeSecrets: z.boolean().optional(), confirmUnseen: z.boolean().optional() });
export const reviewSchema = z.object({ version: z.string().min(1).max(64), allowAuto: z.boolean().optional() });
export const revertToSeenSchema = z.object({ version: z.string().min(1).max(64) });

const queryProjectId = z.coerce.number().int().positive().optional();
export const projectQuerySchema = z.object({ projectId: queryProjectId });
export const searchQuerySchema = z.object({ q: z.string().max(200).refine((s) => !s.includes('\0'), 'must not contain NUL'), projectId: queryProjectId, limit: z.coerce.number().int().min(1).max(50).optional() });
export const proposalsQuerySchema = z.object({ projectId: queryProjectId, status: z.enum(WIKI_PROPOSAL_STATUSES).optional() });
export const historyQuerySchema = z.object({ projectId: queryProjectId, pageId: z.string().max(64).optional() });
export const idSchema = z.coerce.number().int().positive();

export function parseWikiInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new WikiError(400, 'invalid_input', `${issue.path.join('.') || 'input'}: ${issue.message}`);
}
