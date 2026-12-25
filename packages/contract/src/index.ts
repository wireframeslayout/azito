import type { RouteDefinition, WebSocketDefinition } from './route';
import { chatCommandRouteContract } from './routes/chatCommands';
import { clientRouteContract } from './routes/clients';
import { databaseGenerationRouteContract } from './routes/databaseGeneration';
import { healthRouteContract } from './routes/health';
import { mediaRouteContract } from './routes/media';
import { notificationRouteContract } from './routes/notifications';
import { phasePromptRouteContract } from './routes/phasePrompts';
import { serverResourceRouteContract } from './routes/serverResources';
import { wikiRouteContract } from './routes/wiki';
export { WIKI_CONFLICTS, WIKI_PAGE_KINDS, WIKI_PROPOSAL_STATUSES } from './routes/wiki';
import { windowAttachmentRouteContract } from './routes/windowAttachments';

export { apiErrorSchema, fileField, invalidRequestSchema, type ApiError, type InvalidRequest } from './common';
export { buildOpenApi, renderOpenApi } from './openapi';
export {
  parseRouteKey, successStatuses,
  type HttpMethod, type RouteAccess, type RouteDefinition, type RouteKey, type SuccessStatus, type WebSocketDefinition,
} from './route';
export type * from './types';

/** Raised when a change breaks an existing client (adding routes or fields does not). */
export const API_VERSION = 1;

/** Names of optional capabilities a client may look for in `GET /api/health`. A feature adds its name here when it ships. */
export const API_FEATURES: readonly string[] = [];

export const contract = {
  ...healthRouteContract,
  ...chatCommandRouteContract,
  ...clientRouteContract,
  ...databaseGenerationRouteContract,
  ...mediaRouteContract,
  ...notificationRouteContract,
  ...phasePromptRouteContract,
  ...serverResourceRouteContract,
  ...wikiRouteContract,
  ...windowAttachmentRouteContract,
} satisfies Record<string, RouteDefinition>;

/** The WebSockets written in the contract so far: none yet (they are added with the areas that move onto it). */
export const webSockets = {} satisfies Record<string, WebSocketDefinition>;
