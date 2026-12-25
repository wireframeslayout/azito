import type { Session } from './Session';

/** What one start of `claude` is given to reach the hub's tools. */
export interface ToolsGrant {
  /** The content of `--mcp-config`. Holds no secret: it names the variables of `env`. */
  mcpConfig: string;
  env: Record<string, string>;
  /** Tools `claude` may use without asking: it has no one to ask. */
  allowedTools: string[];
  /** The hub's host, which a proxy of the user must be told to leave out: the requests carry the key. */
  directHost: string;
}

/** The hub's tools as the conversations see them (implemented by modules/mcp). */
export interface ConversationTools {
  /** For the runner about to start. */
  grant(session: Session, runnerInstance: number): ToolsGrant;
  /** That runner's `claude` is gone (or never came). */
  runnerEnded(sessionId: number, runnerInstance: number): void;
  archived(sessionId: number): void;
  /** The hub is connected to that runner of the conversation. */
  runnerAlive(sessionId: number, generation: number, runnerInstance: number): void;
}
