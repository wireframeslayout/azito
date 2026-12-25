import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

// Whether this version's database is in use for good after an upgrade. While two databases have both moved on, another small
// server answers these paths with the question instead (app/choiceServer.ts); that one is not the hub and has no contract.

const statusFields = {
  blocked: z.enum(['upgrade_unconfirmed', 'rollback_in_progress', 'locks_lost']).nullable(),
  confirmed: z.boolean(),
  confirmedBy: z.string().nullable(),
};

export const databaseGenerationRouteContract = {
  'GET /api/system/db': {
    summary: 'Whether the upgrade is confirmed, and what holds new work back until it is.',
    response: z.object({ ...statusFields, cliWrapper: z.enum(['current', 'outdated', 'unrecognized', 'absent']) }),
    validateInput: true,
  },
  'POST /api/system/db/confirm': {
    summary: 'Use this version from now on. Operator only.',
    response: z.object(statusFields),
    errors: { 409: apiErrorSchema },
    validateInput: true,
  },
} satisfies Record<string, RouteDefinition>;
