import { useEffect, useRef } from 'react';
import type { AgentActivityPayload, BrowserOpenedPayload, FirewallDiagnosis, HeldAnswerUpdatedPayload, NotificationEvent, WindowRenamedPayload, SessionWaitingPayload } from '../types/notification';
import { openSocket } from '../api/wsUrl';

export interface NotificationHandlers {
  onServerFirewall?: (payload: { serverName: string; diagnosis: FirewallDiagnosis }) => void;
  onWindowRenamed?: (payload: WindowRenamedPayload) => void;
  onSessionsUpdated?: (serverName: string) => void;
  /** A headless conversation changed (its state, turns or name). */
  onAgentSessionUpdated?: (sessionId: number) => void;
  onAgentSessionWaiting?: (payload: SessionWaitingPayload) => void;
  /** What waits for the user is no longer what it was. */
  onWaitingItemsUpdated?: () => void;
  /** A held answer changed its state. */
  onHeldAnswerUpdated?: (payload: HeldAnswerUpdatedPayload) => void;
  /** A thread was made, renamed, archived or given a conversation. */
  onThreadUpdated?: (threadId: number) => void;
  /** The hub turned an automation of the thread off. */
  onAutomationPaused?: (threadId: number) => void;
  onThreadReferencesUpdated?: (threadId: number) => void;
  onThreadNoteUpdated?: (threadId: number) => void;
  /** A confirmation or a to-do of a thread was made or changed. */
  onActionUpdated?: (payload: { actionId: number; threadId: number }) => void;
  onTaskStatus?: (payload: { taskId: number; status: string; title?: string; projectId?: number; reason?: string; waitNo?: number }) => void;
  onPaneExited?: (serverName: string) => void;
  onAgentActivity?: (payload: AgentActivityPayload) => void;
  onBrowserOpened?: (payload: BrowserOpenedPayload) => void;
  onSupervisorReady?: (payload: { serverName: string; target: string; taskId?: number }) => void;
  onWorkspaceRefresh?: () => void;
  onSubagentsUpdated?: (payload: { windowId: number; sessionId: string }) => void;
  /** Fired on every WebSocket (re)connect — use to re-fetch snapshot state. */
  onConnected?: () => void;
}

type Listener = (event: NotificationEvent) => void;

let sharedWs: WebSocket | null = null;
/** Set while a ticket for the next connection is being fetched. */
let cancelOpening: (() => void) | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let retryCount = 0;
let refCount = 0;
const listeners = new Set<Listener>();
const connectedListeners = new Set<() => void>();

function dispatch(event: NotificationEvent): void {
  for (const fn of listeners) fn(event);
}

function scheduleReconnect(): void {
  if (refCount <= 0) return;
  const delay = Math.min(1000 * Math.pow(2, retryCount), 30000);
  retryCount++;
  console.log('[NotificationChannel] reconnecting in', delay, 'ms (attempt', retryCount, ')');
  reconnectTimer = setTimeout(connect, delay);
}

function attach(ws: WebSocket): void {
  cancelOpening = null;
  sharedWs = ws;

  ws.onopen = () => {
    retryCount = 0;
    console.log('[NotificationChannel] WebSocket connected');
    for (const fn of connectedListeners) fn();
  };

  ws.onmessage = (e) => {
    try {
      const event: NotificationEvent = JSON.parse(e.data);
      console.log('[NotificationChannel] event received:', event.type, JSON.stringify(event.payload));
      dispatch(event);
    } catch { /* ignore */ }
  };

  ws.onclose = (ev) => {
    console.log('[NotificationChannel] WebSocket closed, code:', ev.code, 'reason:', ev.reason);
    sharedWs = null;
    scheduleReconnect();
  };

  ws.onerror = () => { /* close will follow */ };
}

function connect(): void {
  if (cancelOpening) return;
  if (sharedWs && (sharedWs.readyState === WebSocket.CONNECTING || sharedWs.readyState === WebSocket.OPEN)) return;

  cancelOpening = openSocket({ mode: 'events' }, {
    onSocket: attach,
    onFailure: () => { cancelOpening = null; scheduleReconnect(); },
  });
}

function subscribe(listener: Listener): void {
  listeners.add(listener);
  refCount++;
  console.log('[NotificationChannel] subscribe, refCount:', refCount, 'listeners:', listeners.size);
  if (refCount === 1) connect();
}

function unsubscribe(listener: Listener): void {
  listeners.delete(listener);
  refCount--;
  console.log('[NotificationChannel] unsubscribe, refCount:', refCount, 'listeners:', listeners.size);
  if (refCount <= 0) {
    refCount = 0;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    cancelOpening?.();
    cancelOpening = null;
    if (sharedWs) { sharedWs.onclose = null; sharedWs.close(); sharedWs = null; }
    retryCount = 0;
  }
}

export function useNotificationChannel(handlers: NotificationHandlers): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    const listener: Listener = (event) => {
      const h = handlersRef.current;
      switch (event.type) {
        case 'server:firewall':
          h.onServerFirewall?.(event.payload);
          break;
        case 'window:renamed':
          h.onWindowRenamed?.(event.payload);
          break;
        case 'sessions:updated':
          h.onSessionsUpdated?.(event.payload.serverName);
          break;
        case 'agent-session:updated':
          h.onAgentSessionUpdated?.(event.payload.sessionId);
          break;
        case 'agent-session:waiting':
          h.onAgentSessionWaiting?.(event.payload);
          break;
        case 'action:updated':
          h.onActionUpdated?.(event.payload);
          break;
        case 'waiting-items:updated':
          h.onWaitingItemsUpdated?.();
          break;
        case 'held-answer:updated':
          h.onHeldAnswerUpdated?.(event.payload);
          break;
        case 'thread-references:updated':
          h.onThreadReferencesUpdated?.(event.payload.threadId);
          break;
        case 'thread-note:updated':
          h.onThreadNoteUpdated?.(event.payload.threadId);
          break;
        case 'thread:updated':
          h.onThreadUpdated?.(event.payload.threadId);
          break;
        case 'automation:paused':
          h.onAutomationPaused?.(event.payload.threadId);
          break;
        case 'task:status':
          h.onTaskStatus?.(event.payload);
          break;
        case 'pane:exited':
          h.onPaneExited?.(event.payload.serverName);
          break;
        case 'agent:activity':
          h.onAgentActivity?.(event.payload);
          break;
        case 'browser:opened':
          h.onBrowserOpened?.(event.payload);
          break;
        case 'supervisor:ready':
          h.onSupervisorReady?.(event.payload);
          break;
        case 'subagents:updated':
          h.onSubagentsUpdated?.(event.payload);
          break;
        case 'workspace:refresh':
          h.onWorkspaceRefresh?.();
          break;
      }
    };
    const connectedListener = () => handlersRef.current.onConnected?.();

    subscribe(listener);
    connectedListeners.add(connectedListener);
    return () => {
      unsubscribe(listener);
      connectedListeners.delete(connectedListener);
    };
  }, []);
}
