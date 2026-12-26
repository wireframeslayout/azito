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

/** The same for the CLI in a window. Its command is typed into a shell, so the key is in the config file itself. */
export interface CliGrant {
  /** The content of `--mcp-config`, with the key: written where only the owner reads it. */
  mcpConfig: string;
  allowedTools: string[];
  directHost: string;
}

/** Where a `claude` on another machine reaches the hub. */
export interface HubEndpoint {
  url: string;
  /** The host alone, as `NO_PROXY` names it. */
  host: string;
}

/** The hub's tools as the conversations see them (implemented by modules/mcp). */
export interface ConversationTools {
  /** For the runner about to start. */
  /**
   * `at`: the runner is on an agent server and reaches the hub there. The key is then in the config file itself and not in
   * the environment (`env` is empty).
   */
  grant(session: Session, runnerInstance: number, at?: HubEndpoint): ToolsGrant;
  /** That runner's `claude` is gone (or never came). */
  runnerEnded(sessionId: number, runnerInstance: number): void;
  archived(sessionId: number): void;
  /** The hub is connected to that runner of the conversation. */
  runnerAlive(sessionId: number, generation: number, runnerInstance: number): void;
  /** For the CLI about to be started in the conversation's window: good while that window has the conversation. */
  cliGrant(session: Session, at?: HubEndpoint): CliGrant;
  /** A window still has the conversation. */
  cliAlive(sessionId: number, generation: number): void;
  /** The chat has the conversation again. */
  handedBack(sessionId: number): void;
}
