/**
 * Whether a conversation can take a terminal notice: only Claude Code on the hub's own Linux machine, and not a task window.
 * The one decision shared by the message targets and every launch that adds the messaging `--settings`.
 */
export interface TerminalDeliveryTarget {
  platform: NodeJS.Platform | null | undefined;
  serverType: string | null | undefined;
  workerType: string | null | undefined;
  ownerType?: string | null | undefined;
}

export function isTerminalDeliverable({ platform, serverType, workerType, ownerType }: TerminalDeliveryTarget): boolean {
  return platform === 'linux' && serverType === 'local' && workerType === 'claude' && ownerType !== 'task';
}
