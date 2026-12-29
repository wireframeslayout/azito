import type { RouteResponse } from '@azito/contract';

export type ThreadDetail = RouteResponse<'GET /api/threads/:id'>;
export type ThreadConversation = ThreadDetail['conversationList'][number];
