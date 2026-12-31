/**
 * Why an `agent:activity` `running: false` transition happened. Only 'completed'
 * is an actual completion — see AgentActivityMonitor's AgentActivityStopReason
 * doc for the full rung-by-rung mapping. Consumers that render "finished" or
 * push "agent finished" MUST gate on 'completed'; the other reasons mean the
 * agent stopped being observed as running for a different cause (user interrupt,
 * window deleted, process/connection gone, or simply not attributable).
 * 'api_error' means the agent's screen shows an API failure (e.g. request
 * timed out) and it is sitting idle, not that it finished its work.
 */
export type AgentActivityStopReason = 'completed' | 'interrupted' | 'deleted' | 'offline' | 'api_error' | 'unknown';

import type { PausedReason } from '../automations/Automation';
import type { SourceKind } from '../held-answers/AnswerSource';
import type { HeldAnswerState } from '../held-answers/HeldAnswer';
import type { FirewallDiagnosis } from '../servers/agent-deploy/AgentRecoveryWatchdog';

export type NotificationEvent =
  | { type: 'server:firewall'; payload: { serverName: string; diagnosis: FirewallDiagnosis } }
  | { type: 'subagents:updated'; payload: { windowId: number; sessionId: string } }
  | { type: 'sessions:updated'; payload: { serverName: string } }
  | { type: 'thread-note:updated'; payload: { threadId: number; version: number } }
  | { type: 'task:status'; payload: { taskId: number; status: string; title?: string; projectId?: number; reason?: string; waitNo?: number } }
  | { type: 'phase:completed'; payload: { taskId: number; unitId: number; phase: string; summary: Record<string, unknown> | null } }
  | { type: 'window:created'; payload: { serverName: string; sessionName: string; windowName: string; windowId?: number } }
  | { type: 'window:destroyed'; payload: { serverName: string; sessionName: string; windowName: string; windowId?: number } }
  | { type: 'window:renamed'; payload: { serverName: string; target: string; newName: string; windowId?: number; newTarget?: string } }
  | { type: 'pane:exited'; payload: { serverName: string; sessionName: string; windowName: string; windowId?: number } }
  | { type: 'agent:activity'; payload: { serverName: string; target: string; running: boolean; source: 'operation' | 'manual' | 'supervised'; operation: boolean; taskId?: number; label?: string; labelSource?: 'auto' | 'user'; taskTitle?: string; workerType?: string; windowType?: string; paneTitle?: string; paneCommand?: string; projectId?: number; status?: 'working' | 'blocked'; paneName?: string; reason?: AgentActivityStopReason; windowId?: number } }
  | { type: 'supervisor:ready'; payload: { serverName: string; target: string; taskId?: number; windowId?: number } }
  | { type: 'browser:opened'; payload: { serverName: string; groupId: string; tabId: string; url: string | null; taskId?: number; label?: string } }
  | { type: 'agent-session:updated'; payload: { sessionId: number } }
  | { type: 'agent-session:waiting'; payload: { sessionId: number; requestId: number; number: number; projectId: number; serverName: string; title: string | null; kind: 'question' | 'permission' } }
  | { type: 'automation:paused'; payload: { automationId: number; threadId: number; projectId: number; reason: PausedReason } }
  | { type: 'automation:approval_waiting'; payload: { automationId: number; threadId: number; projectId: number; numbers: number[] } }
  | { type: 'automation:issues_unreadable'; payload: { automationId: number; threadId: number; projectId: number } }
  | { type: 'thread-references:updated'; payload: { threadId: number } }
  | { type: 'action:updated'; payload: { actionId: number; threadId: number } }
  | { type: 'thread:updated'; payload: { threadId: number } }
  | { type: 'held-answer:updated'; payload: { id: string; source: SourceKind; itemId: string; state: HeldAnswerState } }
  | { type: 'waiting-items:updated'; payload: Record<string, never> }
  | { type: 'workspace:refresh'; payload: Record<string, never> };
