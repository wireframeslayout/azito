import type { RouteResponse } from '@azito/contract';

/**
 * A question or permission request of a conversation. The shapes of this block are those of the hub's questions API (S2), written
 * here until its contract is in this branch: then they are `RouteResponse` types like the rest.
 */
export interface SessionRequest {
  id: number;
  turnId: number | null;
  kind: 'question' | 'permission';
  tool: string;
  /** Null once closed. */
  input: Record<string, unknown> | null;
  state: 'open' | 'answered' | 'delivered' | 'expired';
  reason: string | null;
  canAllowForSession: boolean;
  createdAt: string;
  answeredAt: string | null;
}

export type RequestAnswer =
  | { action: 'answer'; answers: { selected: string[]; text?: string }[] }
  | { action: 'allow'; scope: 'once' | 'session' }
  | { action: 'deny'; message?: string };

type Listed = RouteResponse<'GET /api/sessions'>[number];
/** `waiting`: a question or permission request is for the user. */
export type ChatSession = Omit<Listed, 'activity'> & { activity: Listed['activity'] | 'waiting' };
type Detail = RouteResponse<'GET /api/sessions/:id'>;
export type SessionDetail = Omit<Detail, 'session'> & { session: ChatSession; requests?: SessionRequest[] };
export type SessionTurn = SessionDetail['turns'][number];
export type PermissionMode = ChatSession['permissionMode'];
export type Effort = NonNullable<ChatSession['effort']>;

export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
