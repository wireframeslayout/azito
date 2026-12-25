import type { RouteBody, RouteResponse } from '@azito/contract';

export type ChatSession = RouteResponse<'GET /api/sessions'>[number];
export type SessionDetail = RouteResponse<'GET /api/sessions/:id'>;
export type SessionTurn = SessionDetail['turns'][number];
/** A question or permission request of a conversation. */
export type SessionRequest = SessionDetail['requests'][number];
export type RequestAnswer = RouteBody<'POST /api/sessions/:id/requests/:requestId/answer'>;
export type PermissionMode = ChatSession['permissionMode'];
export type Effort = NonNullable<ChatSession['effort']>;

export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
