import type { MuxDriverKind, MuxRef } from '@azito/shared';

export type WindowType = 'terminal' | 'agent';
export type OwnerType = 'project' | 'task';

export interface Window {
  id: number;
  ownerType: OwnerType;
  projectId: number | null;
  taskId: number | null;
  serverName: string;
  tmuxTarget: string;
  muxRef?: MuxRef;
  label: string | null;
  labelSource: 'auto' | 'user';
  isPrimary: boolean;
  windowType: WindowType;
  workerType: string | null;
  workerModel: string | null;
  agentSessionId: string | null;
  claudeConfigDir?: string | null;
  claudeConfigDirExplicit?: boolean | null;
  claudePaneSessions?: Array<{ sessionId: string; configDir: string; configDirExplicit?: boolean }>;
  launchCommand: string | null;
  workingDirectory: string | null;
  paneLayout: PaneLayout | null;
  sleeping: boolean;
  /** Whether this window's Claude Code accepts notices from other conversations. */
  messagingEnabled: boolean;
  createdAt: string;
  /** Only where a project's windows are answered: whether "chat" moves its conversation into a chat. */
  movableToChat?: boolean;
}

/** What a SessionStart hook said of a Claude Code in the window: the only record of both that is not a guess. */
export interface ClaudeReport {
  /** The mux's handle of the pane it ran in. */
  pane: string;
  sessionId: string;
  configDir: string;
  /** When the hook ran (epoch ms). */
  atMs: number;
  /** The process that said it; absent from a harness that does not send it. */
  claude?: {
    pid: number;
    /** When the first report of this process in this pane ran (epoch ms). */
    firstAtMs: number;
  };
}

export interface NewClaudeReport extends Omit<ClaudeReport, 'claude'> {
  pid?: number;
}

export interface PaneLayout {
  layout: string;
  panes: PaneConfig[];
}

/**
 * The place of a saved pane in its layout (1-based): what names it in a window made again. `index` is tmux's number at the
 * time it was saved (from 0, or from 1 where `pane-base-index` says so), which the new window need not share; a layout saved
 * without `ordinal` is ordered by it.
 */
export function savedPaneOrdinal(layout: PaneLayout, pane: PaneConfig): number {
  return pane.ordinal ?? layout.panes.filter((other) => other.index < pane.index).length + 1;
}

export interface PaneConfig {
  index: number;
  ordinal?: number;
  command: string | null;
  workingDirectory: string | null;
  title: string | null;
  workerType?: string;
  agentSessionId?: string;
  claudeConfigDir?: string;
  claudeConfigDirExplicit?: boolean;
}

export interface TerminalWindow extends Window {
  windowType: 'terminal';
  workerType: null;
}

export interface AgentWindow extends Window {
  windowType: 'agent';
  workerType: string;
}

export function isAgentWindow(w: Window): w is AgentWindow {
  return w.windowType === 'agent' && w.workerType !== null;
}

/**
 * Single judgment point for "is `win` the task's primary worker window"
 * (Issue #28 third-party review finding — multi-window token rotation
 * collision). A task's AZITO_TASK_TOKEN is bound one-to-one to its primary
 * worker window's generation (design v3 §2: the generation IS the primary
 * window's generation — `task.tmuxWindow` names it, and `isPrimary` is set
 * `true` on exactly that row by ExecuteTaskUseCase.execute()/
 * TaskRestoreService.restore(), never on a secondary window added via
 * `POST /api/tasks/:id/windows`). A secondary window is not a caller of the
 * task's own API surface, so it must never rotate or revoke that token:
 * rotating on a secondary respawn would 401 a still-live primary pane, and
 * revoking on a secondary window's destruction would do the same.
 *
 * Every rotate/revoke decision point (WindowRespawnService.respawn(), the
 * generic tmux kill-window/kill-session routes' `onTaskWindowDestroyed`
 * callback) must call this instead of re-deriving the same check inline, so
 * the two can never independently drift (see this module's own history for
 * why: the original bug was exactly this check being ownerType/taskId-only,
 * missing the isPrimary half, in one of the call sites but not the others).
 */
export function isPrimaryTaskWindow(win: Pick<Window, 'ownerType' | 'isPrimary'>): boolean {
  return win.ownerType === 'task' && win.isPrimary;
}

export interface IWindowRepository {
  add(window: Omit<Window, 'id' | 'createdAt' | 'labelSource' | 'messagingEnabled'>): number;
  findAll(): Window[];
  findById(id: number): Window | undefined;
  findByProject(projectId: number): Window[];
  findByTask(taskId: number): Window[];
  /** The number of the chat whose CLI this window is or was, also once its row is gone; null when it was no chat's. */
  findChatNumber(windowId: number): number | null;
  /** Batch form of findByTask — one query for many tasks, keyed by task id.
   *  Task ids with no windows are absent from the map. */
  findByTaskIds(taskIds: number[]): Map<number, Window[]>;
  findAgentSessionIdsByServer(serverName: string): Set<string>;
  /**
   * Every window row (any ownerType) registered on `serverName`, regardless
   * of tmuxTarget/session — used by the isolation_intent false->true gate
   * (Issue #29 review, Critical finding 1) to detect windows that may have
   * been handed a credential-bearing environment (window_type='agent', or
   * any task-owned window) before declaring the server isolated. DB-registered
   * presence is treated as "may still be live" regardless of actual tmux
   * process liveness (a strict tmux-alive check is cost-prohibitive here and
   * would risk a false "safe" on a stale check — see the route's own comment).
   */
  findByServer(serverName: string): Window[];
  /** Window-granularity lookup (pane suffix stripped on both sides — see paneTarget.ts). */
  findByServerAndTarget(serverName: string, tmuxTarget: string): Window | undefined;
  /**
   * Every window row (any ownerType) whose tmuxTarget belongs to
   * `sessionName` on `serverName` — used by the session-delete route
   * (Issue #28 third-party review finding 4) to resolve which windows a
   * whole-session kill is about to take down BEFORE the kill runs (once the
   * session is gone, tmux itself can no longer answer "which windows did it
   * hold"). Only rows of `kind` (a tmux and a misao session can share a name).
   */
  findByServerAndSession(serverName: string, sessionName: string, kind: MuxDriverKind): Window[];
  /**
   * The DB's own current timestamp, in the exact same string format as
   * `created_at` on every row (Issue #28 third-party review finding: the
   * session-delete route's post-kill safety-net cleanup — see
   * `tmux/routes/sessions.ts`'s `DELETE /api/servers/:name/sessions/:session`
   * handler — needs a cutoff instant to bound "was this row created before
   * the kill started", and comparing against a Node-side `Date.now()`/ISO
   * string risks both clock skew against the DB process and a format
   * mismatch with `created_at`'s `datetime('now')` format). Never cached —
   * always a fresh read.
   */
  now(): string;
  findByServerAndRef(serverName: string, ref: MuxRef): Window | undefined;
  /**
   * Re-own an existing (project-owned) window row for a task. Since migration 068 one
   * physical window is one row, so "attach this window to task N" must convert the row
   * instead of inserting a second one. Keeps project_id (allowed for task rows since 068).
   */
  adoptForTask(id: number, taskId: number): void;
  update(id: number, data: Partial<Pick<Window,
    'tmuxTarget' | 'muxRef' | 'label' | 'labelSource' | 'agentSessionId' | 'launchCommand' | 'paneLayout' | 'workerModel' | 'workingDirectory' | 'windowType' | 'workerType' | 'sleeping' | 'projectId'
  >>): void;
  updateAgentSessionIdByWindow(serverName: string, tmuxTarget: string, sessionId: string): void;
  updateClaudeSessionByPane(serverName: string, tmuxTarget: string, paneOrdinal: number | null, sessionId: string, configDir: string, configDirExplicit: boolean): void;
  /** Kept for its pane; one older than what is there is dropped. */
  recordClaudeReport(windowId: number, report: NewClaudeReport): void;
  /** The latest of each pane. */
  findClaudeReports(windowId: number): ClaudeReport[];
  remove(id: number): void;
  removeByServerAndTarget(serverName: string, tmuxTarget: string): number;
  updatePaneLayout(id: number, layout: PaneLayout): void;
}
