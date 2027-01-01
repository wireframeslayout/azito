export interface WindowRenamedPayload {
  serverName: string;
  target: string;
  newName: string;
  windowId?: number;
  /** The registered window's target after the rename (tmux: the name is part of it). */
  newTarget?: string;
}

export interface AgentActivityPayload {
  serverName: string;
  target: string;
  running: boolean;
  source: 'operation' | 'manual' | 'supervised';
  /**
   * True only while an execution run of a Unit owns this pane. A `windows` row
   * keeps its `task_id` after the run ends, so `taskId` alone cannot tell a
   * hand-launched agent apart from a task AZITO is driving — use this flag.
   */
  operation: boolean;
  taskId?: number;
  windowId?: number;
  label?: string;
  labelSource?: 'auto' | 'user';
  taskTitle?: string;
  workerType?: string;
  windowType?: string;
  paneTitle?: string;
  paneCommand?: string;
  projectId?: number;
  /** エージェントが承認待ち等でブロックされているか。省略時は 'working' 扱い（後方互換） */
  status?: 'working' | 'blocked';
  paneName?: string;
  /**
   * running:false の理由（P3）。'completed' だけが「エージェントが仕事を終えた」を意味する。
   * - 'completed'    supervisor の active→idle / hook の Stop / ペイン分類の working→idle /
   *                  transcript の最終応答（terminal_final）観測
   * - 'interrupted'  ユーザー中断（停止ボタン・Esc）
   * - 'deleted'      ウィンドウ（または windows 行）が消えた
   * - 'offline'      エージェントプロセス消滅・サーバー到達不能
   * - 'api_error'    Tier 2 がペイン画面に Claude API エラーメッセージを検出。
   *                  停止しているが正常完了ではない。
   * - 'unknown'      どのソースも理由を特定できない（Tier 3 のヒューリスティックの時間切れ等）
   * 完了表示・完了通知は必ず 'completed' でゲートすること。
   */
  reason?: 'completed' | 'interrupted' | 'deleted' | 'offline' | 'api_error' | 'unknown';
}

export type AppNotificationKind =
  | 'qa'
  | 'plan_approval'
  | 'execution_approval'
  | 'task_done'
  | 'task_failed'
  | 'agent_finished'
  | 'server_firewall';

export interface AppNotification {
  id: string;
  kind: AppNotificationKind;
  title?: string;
  body?: string;
  messageKey?: string;
  messageParams?: Record<string, string>;
  taskId?: number;
  projectId?: number;
  serverName?: string;
  target?: string;
  /** The window the notification is about, so a misao window opens by id instead of by a tmux-style target. */
  windowId?: number;
  /** The chat the notification is about. */
  sessionId?: number;
  /** The question or permission request of that chat. */
  requestId?: number;
  /** The number of the wait of a task this tells of. */
  waitNo?: number;
  read: boolean;
  createdAt: number;
}

export interface FirewallDiagnosis {
  state: 'blocked' | 'missing_allow' | 'unknown';
  blockedBy: string[];
  commands: string[];
  checkedAt: number;
  networkCategory: string | null;
}

export interface HeldAnswerUpdatedPayload {
  id: string;
  source: 'action' | 'session_request' | 'wiki_proposal' | 'run_decision' | 'execution_approval' | 'run_step' | 'run_item' | 'automation_fire';
  itemId: string;
  state: 'held' | 'sending' | 'sent' | 'cancelled' | 'returned' | 'closed';
}

export type NotificationEvent =
  | { type: 'server:firewall'; payload: { serverName: string; diagnosis: FirewallDiagnosis } }
  | { type: 'sessions:updated'; payload: { serverName: string } }
  | { type: 'thread-note:updated'; payload: { threadId: number; version: number } }
  | { type: 'agent-session:updated'; payload: { sessionId: number } }
  | { type: 'thread-references:updated'; payload: { threadId: number } }
  | { type: 'action:updated'; payload: { actionId: number; threadId: number } }
  | { type: 'held-answer:updated'; payload: HeldAnswerUpdatedPayload }
  | { type: 'agent-session:waiting'; payload: SessionWaitingPayload }
  | { type: 'thread:updated'; payload: { threadId: number } }
  | { type: 'automation:paused'; payload: { automationId: number; threadId: number; projectId: number; reason: 'changed' | 'failures' } }
  | { type: 'task:status'; payload: { taskId: number; status: string; title?: string; projectId?: number; reason?: string; waitNo?: number } }
  | { type: 'phase:completed'; payload: { taskId: number; unitId: number; phase: string; summary: Record<string, unknown> | null } }
  | { type: 'window:created'; payload: { serverName: string; sessionName: string; windowName: string } }
  | { type: 'window:destroyed'; payload: { serverName: string; sessionName: string; windowName: string } }
  | { type: 'window:renamed'; payload: WindowRenamedPayload }
  | { type: 'pane:exited'; payload: { serverName: string; sessionName: string; windowName: string } }
  | { type: 'agent:activity'; payload: AgentActivityPayload }
  | { type: 'browser:opened'; payload: BrowserOpenedPayload }
  | { type: 'supervisor:ready'; payload: { serverName: string; target: string; taskId?: number } }
  | { type: 'subagents:updated'; payload: { windowId: number; sessionId: string } }
  | { type: 'waiting-items:updated'; payload: Record<string, never> }
  | { type: 'workspace:refresh'; payload: Record<string, never> };

export interface SessionWaitingPayload {
  sessionId: number;
  requestId: number;
  number: number;
  projectId: number;
  serverName: string;
  title: string | null;
  kind: 'question' | 'permission';
}

export interface BrowserOpenedPayload {
  serverName: string;
  groupId: string;
  tabId: string;
  url: string | null;
  taskId?: number;
  label?: string;
}
