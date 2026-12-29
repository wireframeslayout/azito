import { describe, it, expect, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { webSockets } from '@azito/contract';
import { handleNotificationStream } from './notificationHandler';
import { NotificationBus } from '../NotificationBus';
import type { NotificationEvent } from '../NotificationEvent';
import { webSocketMessageIssues } from '../../../shared/http/contractIssues';

const window = { serverName: 's', sessionName: 'w', windowName: 'n', windowId: 1 };

/** One of each type, every optional field given. */
const EVENTS: NotificationEvent[] = [
  { type: 'server:firewall', payload: { serverName: 's', diagnosis: { state: 'blocked', blockedBy: ['a'], commands: ['c'], checkedAt: 1, networkCategory: null } } },
  { type: 'subagents:updated', payload: { windowId: 1, sessionId: 'x' } },
  { type: 'sessions:updated', payload: { serverName: 's' } },
  { type: 'task:status', payload: { taskId: 1, status: 'running', title: 't', projectId: 1, reason: 'r' } },
  { type: 'phase:completed', payload: { taskId: 1, unitId: 1, phase: 'planning', summary: { any: 1 } } },
  { type: 'window:created', payload: window },
  { type: 'window:destroyed', payload: window },
  { type: 'window:renamed', payload: { serverName: 's', target: 'a:1', newName: 'n', windowId: 1, newTarget: 'a:2' } },
  { type: 'pane:exited', payload: window },
  {
    type: 'agent:activity',
    payload: {
      serverName: 's', target: 'a:1', running: false, source: 'manual', operation: false, taskId: 1, label: 'l', labelSource: 'user', taskTitle: 't',
      workerType: 'claude', windowType: 'w', paneTitle: 'p', paneCommand: 'c', projectId: 1, status: 'working', paneName: 'n', reason: 'completed', windowId: 1,
    },
  },
  { type: 'supervisor:ready', payload: { serverName: 's', target: 'a:1', taskId: 1, windowId: 1 } },
  { type: 'browser:opened', payload: { serverName: 's', groupId: 'g', tabId: 't', url: null, taskId: 1, label: 'l' } },
  { type: 'workspace:refresh', payload: {} },
];

describe('handleNotificationStream', () => {
  it('sends every event as the contract of the events WebSocket describes it', () => {
    const sent: string[] = [];
    const ws = { OPEN: 1, readyState: 1, send: (frame: string) => sent.push(frame), on: () => {} };
    const bus = new NotificationBus();
    handleNotificationStream(ws as unknown as WebSocket, bus, (event) => event);
    vi.useFakeTimers();
    for (const event of EVENTS) bus.emit(event);
    vi.runAllTimers(); // `sessions:updated` is debounced
    vi.useRealTimers();
    expect(sent).toHaveLength(EVENTS.length);
    expect(sent.flatMap((frame) => webSocketMessageIssues(webSockets.events, 'serverMessage', frame))).toEqual([]);
  });
});
