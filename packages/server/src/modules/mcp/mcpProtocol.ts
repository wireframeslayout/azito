// The part of MCP this hub speaks: the handshake-based protocol, one JSON answer per request, no streams and no protocol
// sessions. A request that names another protocol version (the newer protocol asks first, with `server/discover`) is
// answered 400, on which a client falls back to `initialize`.
import { z } from 'zod';
import { MessageError } from '../messages/ConversationMessage';
import { WikiError } from '../wiki/wikiTypes';
import { StepReportError } from '../workflows/steps/errors';
import { MESSAGE_TOOLS, type MessageToolServices } from './messageTools';
import { STEP_REPORT_TOOL, type StepToolServices } from './stepTools';
import { MCP_SERVER_NAME, WIKI_TOOLS, type SessionAccess, type WikiToolServices } from './wikiTools';

/** Newest first: the one offered to a client that asks for a version not here. */
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18'] as const;

export const JSON_RPC = { invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602 } as const;

export interface McpAnswer {
  status: 200 | 202 | 400;
  body?: Record<string, unknown>;
}

export interface McpDeps {
  wiki: WikiToolServices;
  messages: MessageToolServices;
  steps: StepToolServices;
  /** What a conversation is told when it starts: how to use the wiki, and its table of contents. */
  instructions(access: SessionAccess): Promise<string>;
  warn(message: string): void;
}

const messageSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});

const isSupported = (version: string): boolean => (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version);

const rpcError = (status: McpAnswer['status'], id: string | number | null, code: number, message: string): McpAnswer =>
  ({ status, body: { jsonrpc: '2.0', id, error: { code, message } } });

const result = (id: string | number, value: Record<string, unknown>): McpAnswer =>
  ({ status: 200, body: { jsonrpc: '2.0', id, result: value } });

const textResult = (text: string, isError = false): Record<string, unknown> =>
  ({ content: [{ type: 'text', text }], ...(isError && { isError: true }) });

export class McpProtocol {
  constructor(private readonly deps: McpDeps) {}

  /** `version`: the `MCP-Protocol-Version` header; the first request of a handshake has none. */
  async handle(access: SessionAccess, raw: unknown, version: string | undefined): Promise<McpAnswer> {
    if (version !== undefined && !isSupported(version)) {
      return rpcError(400, null, JSON_RPC.invalidRequest, `Unsupported protocol version; this server speaks ${MCP_PROTOCOL_VERSIONS.join(', ')}`);
    }
    const parsed = messageSchema.safeParse(raw);
    if (!parsed.success) return rpcError(400, null, JSON_RPC.invalidRequest, 'Not a single JSON-RPC 2.0 message');
    const { id, method, params = {} } = parsed.data;
    // A notification, or an answer to something we never asked: taken, with nothing to say.
    if (id === undefined || method === undefined) return { status: 202 };
    switch (method) {
      case 'initialize': return this.initialize(access, id, params);
      case 'ping': return result(id, {});
      case 'tools/list': return result(id, { tools: listTools(this.deps.steps.hasRunningStep(access.sessionId)) });
      case 'tools/call': return this.call(access, id, params);
      default: return rpcError(200, id, JSON_RPC.methodNotFound, 'Method not found');
    }
  }

  private async initialize(access: SessionAccess, id: string | number, params: Record<string, unknown>): Promise<McpAnswer> {
    const asked = String(params.protocolVersion);
    return result(id, {
      protocolVersion: isSupported(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: MCP_SERVER_NAME, version: '1.0.0' },
      instructions: await this.deps.instructions(access),
    });
  }

  private async call(access: SessionAccess, id: string | number, params: Record<string, unknown>): Promise<McpAnswer> {
    const wiki = WIKI_TOOLS.find((t) => t.name === params.name);
    const messages = MESSAGE_TOOLS.find((t) => t.name === params.name);
    // Answered for a conversation without a step too: it is told why nothing is recorded.
    const step = params.name === STEP_REPORT_TOOL.name ? STEP_REPORT_TOOL : undefined;
    const found = wiki ?? messages ?? step;
    if (!found) return rpcError(200, id, JSON_RPC.invalidParams, 'Unknown tool');
    // What is wrong with the arguments is for the model to read and put right: a tool result, not a protocol error.
    const args = found.input.safeParse(params.arguments ?? {});
    if (!args.success) {
      const issue = args.error.issues[0];
      return result(id, textResult(`invalid_input: ${issue.path.join('.') || 'arguments'}: ${issue.message}`, true));
    }
    try {
      const value = wiki ? await wiki.run(this.deps.wiki, access, args.data)
        : messages ? await messages.run(this.deps.messages, access, args.data)
          : await step!.run(this.deps.steps, access, args.data as Parameters<typeof STEP_REPORT_TOOL.run>[2]);
      return result(id, textResult(JSON.stringify(value)));
    } catch (err) {
      if (err instanceof WikiError || err instanceof MessageError || err instanceof StepReportError) return result(id, textResult(`${err.code}: ${err.message}`, true));
      this.deps.warn(`[mcp] ${found.name} failed for conversation ${access.sessionId}: ${err instanceof Error ? err.message : String(err)}`);
      return result(id, textResult('internal_error: the hub could not do this (see its log)', true));
    }
  }
}

function listTools(withStep: boolean): Array<Record<string, unknown>> {
  return [...WIKI_TOOLS, ...MESSAGE_TOOLS, ...(withStep ? [STEP_REPORT_TOOL] : [])].map(({ name, description, input }) => ({
    name,
    description,
    inputSchema: z.toJSONSchema(input, { io: 'input' }),
    // Claude Code otherwise holds MCP tools back until the model searches for them.
    _meta: { 'anthropic/alwaysLoad': true },
  }));
}
