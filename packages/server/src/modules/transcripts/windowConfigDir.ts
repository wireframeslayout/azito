import type { Window } from '../windows/Window';

function recordedConfigDir(window: Window, sessionId: string | null | undefined): { configDir: string | null; explicit: boolean } | null {
  if (!sessionId) return null;
  const live = window.claudePaneSessions?.find((item) => item.sessionId === sessionId);
  if (live) return { configDir: live.configDir, explicit: live.configDirExplicit === true };
  const pane = window.paneLayout?.panes.find((item) => item.agentSessionId === sessionId);
  if (pane) return { configDir: pane.claudeConfigDir ?? null, explicit: pane.claudeConfigDirExplicit === true };
  if (window.agentSessionId === sessionId) return { configDir: window.claudeConfigDir ?? null, explicit: window.claudeConfigDirExplicit === true };
  return null;
}

export function configDirForSession(window: Window, sessionId: string | null | undefined): string | null {
  return recordedConfigDir(window, sessionId)?.configDir ?? null;
}

/**
 * The session's recorded config folder only when the user named it (`explicit === true`). Naming the default folder is
 * not the same as naming none (see `sessions/terminal/cliLaunch.ts`): Claude Code then reads another `.claude.json`.
 */
export function explicitConfigDirForSession(window: Window, sessionId: string | null | undefined): string | null {
  const recorded = recordedConfigDir(window, sessionId);
  return recorded?.explicit ? recorded.configDir : null;
}
