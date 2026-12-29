// The part of MCP this hub speaks: the handshake-based protocol, one JSON answer per request, no streams and no protocol
// sessions. A request that names another protocol version (the newer protocol asks first, with `server/discover`) is
// answered 400, on which a client falls back to `initialize`.
import { z } from 'zod';
import { ActionError } from '../actions/Action';
import { MessageError } from '../messages/ConversationMessage';
import { ThreadToolError } from '../threads/ConversationThreadTools';
import { ThreadNoteError } from '../threads/notes/ThreadNote';
import { ThreadReferenceError } from '../threads/references/ThreadReference';
import { ThreadError } from '../threads/Thread';
import { WikiError } from '../wiki/wikiTypes';
import { StepReportError } from '../workflows/steps/errors';
import { MESSAGE_TOOLS, type MessageToolServices } from './messageTools';
import { STEP_REPORT_TOOL, type StepToolServices } from './stepTools';
import { THREAD_TOOL_NAMES, THREAD_TOOLS, type ThreadToolServices } from './threadTools';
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
  threads: ThreadToolServices;
  /** What a conversation is told when it starts: how to use the wiki, and its table of contents. */
  instructions(access: SessionAccess): Promise<string>;
  warn(message: string): void;
}

/** A tool with the services it works on already given to it. */
interface BoundTool {
  name: string;
  description: string;
  input: z.ZodType;
  run(access: SessionAccess, args: unknown): unknown;
}

function bound<S, A>(
  services: S,
  tools: ReadonlyArray<{ name: string; description: string; input: z.ZodType; run(services: S, access: SessionAccess, args: A): unknown }>,
): BoundTool[] {
  return tools.map(({ name, description, input, run }) => ({ name, description, input, run: (access, args) => run(services, access, args as A) }));
}

/** What a tool may answer a conversation with when it does not do what was asked. */
const REFUSALS = [WikiError, MessageError, StepReportError, ActionError, ThreadError, ThreadToolError, ThreadReferenceError, ThreadNoteError];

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
  private readonly tools: BoundTool[];

  constructor(private readonly deps: McpDeps) {
    this.tools = [
      ...bound(deps.wiki, WIKI_TOOLS),
      ...bound(deps.messages, MESSAGE_TOOLS),
      ...bound(deps.threads, THREAD_TOOLS),
      ...bound(deps.steps, [STEP_REPORT_TOOL]),
    ];
  }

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
      case 'tools/list': return result(id, { tools: this.list(access.sessionId) });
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

  private list(sessionId: number): Array<Record<string, unknown>> {
    const withThreads = this.deps.threads.isOffered(sessionId);
    const withStep = this.deps.steps.hasRunningStep(sessionId);
    return this.tools
      .filter(({ name }) => (THREAD_TOOL_NAMES.includes(name) ? withThreads : name !== STEP_REPORT_TOOL.name || withStep))
      .map(({ name, description, input }) => ({
        name,
        description,
        inputSchema: z.toJSONSchema(input, { io: 'input' }),
        // Claude Code otherwise holds MCP tools back until the model searches for them.
        _meta: { 'anthropic/alwaysLoad': true },
      }));
  }

  private async call(access: SessionAccess, id: string | number, params: Record<string, unknown>): Promise<McpAnswer> {
    // A tool that was not listed for this conversation is found too: it answers why it does nothing.
    const found = this.tools.find((t) => t.name === params.name);
    if (!found) return rpcError(200, id, JSON_RPC.invalidParams, 'Unknown tool');
    // What is wrong with the arguments is for the model to read and put right: a tool result, not a protocol error.
    const args = found.input.safeParse(params.arguments ?? {});
    if (!args.success) {
      const issue = args.error.issues[0];
      return result(id, textResult(`invalid_input: ${issue.path.join('.') || 'arguments'}: ${issue.message}`, true));
    }
    try {
      return result(id, textResult(JSON.stringify(await found.run(access, args.data))));
    } catch (err) {
      if (REFUSALS.some((refusal) => err instanceof refusal)) {
        const { code, message } = err as InstanceType<(typeof REFUSALS)[number]>;
        return result(id, textResult(`${code}: ${message}`, true));
      }
      this.deps.warn(`[mcp] ${found.name} failed for conversation ${access.sessionId}: ${failureOf(found.name, err)}`);
      return result(id, textResult('internal_error: the hub could not do this (see its log)', true));
    }
  }
}

/** For the log. A failure of a thread tool is named only: its message may carry what was written. */
function failureOf(tool: string, err: unknown): string {
  if (!(err instanceof Error)) return THREAD_TOOL_NAMES.includes(tool) ? typeof err : String(err);
  if (!THREAD_TOOL_NAMES.includes(tool)) return err.message;
  return `${err.name} ${(err as { code?: string }).code ?? ''}`.trimEnd();
}
