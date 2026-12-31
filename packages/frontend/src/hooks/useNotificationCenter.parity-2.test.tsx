import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NotificationCenterProvider, useNotificationCenter } from './useNotificationCenter';

const m = vi.hoisted(() => ({ handlers: {} as any, openTask: vi.fn(), openTaskInProject: vi.fn(), openTerminal: vi.fn(), openChat: vi.fn() }));
vi.mock('./useAgentActivity', () => ({ useAgentActivity: () => ({ isWatched: () => false }) }));
vi.mock('./useNotificationChannel', () => ({ useNotificationChannel: (handlers: unknown) => { m.handlers = handlers; } }));
vi.mock('./useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => m }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

let kinds: string[] = [];
let center: ReturnType<typeof useNotificationCenter>;
function View() { center = useNotificationCenter(); kinds = center.notifications.map((n) => `${n.kind} ${n.messageKey}`); return null; }
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); localStorage.clear(); render(<NotificationCenterProvider><View /></NotificationCenterProvider>); });
afterEach(() => vi.useRealTimers());

const task = (status: string, taskId = 1, projectId?: number) => act(() => m.handlers.onTaskStatus({ taskId, status, title: `task ${taskId}`, projectId }));
const activity = (reason: string, windowId = 4) => act(() => m.handlers.onAgentActivity({ serverName: 'local', target: `s:w${windowId}`, windowId, running: false, operation: false, source: 'manual', reason }));
const toasts = () => screen.queryAllByRole('status');

it('P0646: 右下の知らせは 5 秒で消え、同時に 3 件まで', () => {
  for (const id of [1, 2, 3, 4]) task('done', id);
  expect(toasts()).toHaveLength(3);
  expect(toasts()[0].parentElement!.style.position).toBe('fixed');
  act(() => { vi.advanceTimersByTime(4999); });
  expect(toasts()).toHaveLength(3);
  act(() => { vi.advanceTimersByTime(1); });
  expect(toasts()).toHaveLength(0);
});

it('P0647: 知らせを押すと該当を開き、✕ では開かずに閉じる', () => {
  task('done', 1, 9);
  fireEvent.click(toasts()[0]);
  expect(m.openTaskInProject).toHaveBeenCalledWith(1, 9);
  expect(toasts()).toHaveLength(0);
  task('error', 2);
  fireEvent.click(screen.getByRole('button', { name: 'notifications:toast.dismissAriaLabel' }));
  expect(toasts()).toHaveLength(0);
  expect(m.openTask).not.toHaveBeenCalled();
});

it('P0648: タスクの質問・プラン承認待ち・実行承認待ちを知らせる', () => {
  task('waiting_for_human', 1);
  task('phase_review', 2);
  task('pending_approval', 3);
  expect(kinds.sort()).toEqual(['execution_approval notifications:kinds.executionApproval', 'plan_approval notifications:kinds.planApproval', 'qa notifications:kinds.qa']);
  expect(toasts()).toHaveLength(3);
});

it('P0649: タスクの完了・失敗・worker が起動しないことを知らせる', () => {
  task('done', 1);
  task('error', 2);
  task('worker_launch_failed', 3);
  expect(kinds.sort()).toEqual(['task_done notifications:kinds.taskDone', 'task_failed notifications:kinds.taskFailed', 'task_failed notifications:kinds.taskLaunchFailed']);
});

it('P0650: 手で起動したエージェントが終わったら知らせる', () => {
  activity('completed');
  expect(kinds).toEqual(['agent_finished notifications:kinds.agentFinished']);
  expect(toasts()).toHaveLength(1);
});

it('P0651: エージェントが API エラーで止まったら知らせる', () => {
  activity('api_error');
  expect(kinds).toEqual(['agent_finished notifications:kinds.agentApiError']);
  expect(toasts()).toHaveLength(1);
});

it('P0652: チャットが質問で待ち、題名が無ければ W-番号で知らせる', () => {
  act(() => m.handlers.onAgentSessionWaiting({ sessionId: 7, number: 1025, projectId: 3, serverName: 'local', title: null, kind: 'question' }));
  act(() => { vi.advanceTimersByTime(1500); });
  expect(toasts()).toHaveLength(1);
  fireEvent.click(toasts()[0]);
  expect(m.openChat).toHaveBeenCalledWith(3, 7, 'chat:untitled');
});

it('P0653: 旧形式のチャット通知を開くときは #番号 の題名を渡さない', () => {
  localStorage.setItem('azito-notifications', JSON.stringify([{
    id: 'old', kind: 'qa', messageKey: 'notifications:kinds.chatQuestion', messageParams: { title: '#7' },
    sessionId: 7, projectId: 3, read: false, createdAt: Date.now(),
  }]));
  cleanup();
  render(<NotificationCenterProvider><View /></NotificationCenterProvider>);
  act(() => center.openNotification(center.notifications[0]));
  expect(m.openChat).toHaveBeenCalledWith(3, 7, null);
});

it('P0654: 題名が #番号 でも会話 ID と違えばその題名を渡す', () => {
  localStorage.setItem('azito-notifications', JSON.stringify([{
    id: 'titled', kind: 'qa', messageKey: 'notifications:kinds.chatQuestion', messageParams: { title: '#899' },
    sessionId: 7, projectId: 3, read: false, createdAt: Date.now(),
  }]));
  cleanup();
  render(<NotificationCenterProvider><View /></NotificationCenterProvider>);
  act(() => center.openNotification(center.notifications[0]));
  expect(m.openChat).toHaveBeenCalledWith(3, 7, '#899');
});

it('adds nothing to the list for a workflow run that failed or was stopped', () => {
  task('failed');
  expect(kinds).toEqual([]);
});
