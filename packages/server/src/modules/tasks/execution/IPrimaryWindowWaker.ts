import type { MuxDriverKind } from '@azito/shared';
import type { ServerConfig } from '../../servers/Server';

export interface IPrimaryWindowWaker {
  /** Called while the caller holds the task's thread gate, so the respawn it starts does not take the gate again. */
  wake(windowId: number, serverName: string, opts?: {
    skipAgentLaunch?: boolean;
    gateAlreadyEnforced?: boolean;
    inLockGate?: (freshServer: ServerConfig) => void;
  }): Promise<{ tmuxTarget: string }>;

  findRunningSession(
    taskId: number,
    agentSessionId: string,
    serverName: string,
  /** `kind` is the mux the window lives in. */
  ): Promise<{ windowId: number; tmuxTarget: string; kind: MuxDriverKind } | null>;
}
