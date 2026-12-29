import type { RouteResponse } from '@azito/contract';

export type MessagesOverview = RouteResponse<'GET /api/messages/overview'>;
export type MessagePeerSummary = MessagesOverview['peers'][number];
export type ConversationMessage = RouteResponse<'GET /api/messages'>[number];
