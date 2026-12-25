export type PermissionMode = 'bypassPermissions' | 'default';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type SessionOwner = 'chat' | 'cli' | 'none';

export interface Session {
  id: number;
  taskId: number | null;
  projectId: number;
  serverName: string;
  harness: 'claude';
  harnessSessionId: string;
  cwd: string;
  /** `CLAUDE_CONFIG_DIR` of the conversation; null: the harness's default. */
  configDir: string | null;
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
  owner: SessionOwner;
  generation: number;
  runnerInstance: number;
  title: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export type TurnState = 'accepted' | 'running' | 'completed' | 'interrupted' | 'broken' | 'failed';

/** A turn in one of these states is over and never changes state again. */
export const FINISHED_TURN_STATES: readonly TurnState[] = ['completed', 'interrupted', 'broken', 'failed'];

/** A request of the agent that could not be answered and was refused, kept so that the screen can say so. */
export interface TurnNotice {
  kind: 'request_refused';
  requestId: string;
  tool: string;
}

export interface SessionTurn {
  id: number;
  sessionId: number;
  commandId: string;
  state: TurnState;
  reason: string | null;
  /** What the user chose for a broken turn. */
  resolution: 'continued' | 'ended' | null;
  usage: Record<string, unknown> | null;
  notices: TurnNotice[];
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

export type CommandState = 'recorded' | 'sent' | 'received';

export interface SessionCommand {
  id: string;
  sessionId: number;
  generation: number;
  kind: 'user' | 'interrupt';
  /** The text, kept only while it may still have to be sent (the transcript is the record of the conversation). */
  body: string | null;
  bodyHash: string | null;
  state: CommandState;
}

/** A refusal the API answers with: `code` is what the screen branches on, `details` goes into the body. */
export class SessionError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 502,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
