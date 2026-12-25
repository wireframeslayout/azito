import type { RouteResponse } from '@azito/contract';

export type ChatSession = RouteResponse<'GET /api/sessions'>[number];
export type SessionDetail = RouteResponse<'GET /api/sessions/:id'>;
export type SessionTurn = SessionDetail['turns'][number];
export type PermissionMode = ChatSession['permissionMode'];
export type Effort = NonNullable<ChatSession['effort']>;

export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
