import type { ThreadSummary } from '../../hooks/useThreads';
import type { ChatSession } from '../chat/sessionTypes';

/** A time of the hub's, `n` minutes into a day. */
export const at = (n: number): string => `2027-01-01 ${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}:00`;

export const aThread = (id: number, over: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id, title: `thread ${id}`, projectId: 1, parentId: null, mainSessionId: null, archivedAt: null, archivedWithParent: false,
  createdAt: at(0), updatedAt: at(0), lastActivityAt: at(id), conversations: { open: 0, working: 0, waiting: 0 }, openSubthreads: 0,
  openActions: { confirm: 0, todo: 0 }, run: null, automation: null, automationFire: null, ...over,
});

export const aChat = (id: number, taskId: number, over: Partial<ChatSession> = {}): ChatSession => ({
  id, taskId, number: id, title: `chat ${id}`, projectId: 1, serverName: 'local', owner: 'chat', windowId: null, activity: 'idle',
  lastTurn: 'completed', lastTurnId: 1, lastTurnEndedAt: at(0), problem: null, archivedAt: null, updatedAt: at(id), ...over,
} as ChatSession);
