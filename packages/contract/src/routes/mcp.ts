import { z } from 'zod';
import { apiErrorSchema } from '../common';
import type { RouteDefinition } from '../route';

// The MCP endpoint (Streamable HTTP, without streams) an agent's conversation calls with its own key. The body is one
// JSON-RPC message; the server checks it and answers errors as JSON-RPC, so there is no `validateInput` here.

const id = z.union([z.string(), z.number(), z.null()]);

const jsonRpcMessageSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: id.optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});

const jsonRpcErrorSchema = z.object({ jsonrpc: z.literal('2.0'), id, error: z.object({ code: z.number(), message: z.string() }) });

export const mcpRouteContract = {
  'GET /api/mcp': {
    // Answers 405 only: the success status is here because every route declares one.
    summary: 'MCP: there is no server-to-client stream',
    responseType: 'empty',
    status: 204,
    errors: { 403: apiErrorSchema, 405: null },
  },
  'POST /api/mcp': {
    summary: 'MCP: one JSON-RPC message of a conversation',
    body: jsonRpcMessageSchema,
    // 200: one JSON-RPC response; 202 (a notification): no body, which a JSON answer cannot declare.
    responseType: 'text',
    contentType: 'application/json',
    status: [200, 202],
    errors: { 400: jsonRpcErrorSchema, 403: apiErrorSchema },
  },
} satisfies Record<string, RouteDefinition>;
