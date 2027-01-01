import type { KeptWorktreeCode } from '@azito/contract';

/** Why a worktree was not removed. */
export interface KeptReason {
  code: KeptWorktreeCode;
  reason: string;
  /** The file, folder or server it is about, or what git or the host said. */
  detail: string | null;
  /** With `own_window_open`: the window to close. */
  window?: { serverName: string; windowId: number };
}

export const keptFor = (code: KeptWorktreeCode, reason: string, detail: string | null = null): KeptReason => ({ code, reason, detail });
