/**
 * How a terminal window on the hub's own Linux machine takes a notice without typing into its pane: Claude Code has a
 * messaging socket (the launch adds `--settings`), Codex has `codex queue` (no launch argument). Not for a task window.
 * The one decision shared by the message targets and every launch that adds the messaging settings.
 */
export type WakePath = 'claude_socket' | 'codex_queue';

export type AgentHarness = 'claude' | 'codex' | 'generic';

export interface TerminalDeliveryTarget {
  platform: NodeJS.Platform | null | undefined;
  serverType: string | null | undefined;
  workerType: string | null | undefined;
  ownerType?: string | null | undefined;
}

export function harnessOf(workerType: string | null | undefined): AgentHarness | null {
  if (workerType === 'claude' || workerType === 'codex' || workerType === 'generic') return workerType;
  return null;
}

/** Whether a window can take part in messaging at all: a terminal of an agent on the hub's own Linux machine, not a task window. */
export function canMessage({ platform, serverType, workerType, ownerType }: TerminalDeliveryTarget): boolean {
  return platform === 'linux' && serverType === 'local' && ownerType !== 'task' && harnessOf(workerType) !== null;
}

export function wakePathOf({ platform, serverType, workerType, ownerType }: TerminalDeliveryTarget): WakePath | null {
  if (platform !== 'linux' || serverType !== 'local' || ownerType === 'task') return null;
  if (workerType === 'claude') return 'claude_socket';
  if (workerType === 'codex') return 'codex_queue';
  return null;
}
