import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentActivityPayload, SessionWaitingPayload, TaskWait } from '../types/notification';
import { watchItem } from '../lib/watchedChats';
import { NotificationCenterProvider, useNotificationCenter } from './useNotificationCenter';

type TaskStatus = { taskId: number; status: string; wait?: TaskWait };

const state = vi.hoisted(() => ({
  handler: undefined as ((payload: AgentActivityPayload) => void) | undefined,
  waiting: undefined as ((payload: SessionWaitingPayload) => void) | undefined,
  status: undefined as ((payload: TaskStatus) => void) | undefined,
  watched: vi.fn(),
}));
vi.mock('./useAgentActivity', () => ({ useAgentActivity: () => ({ isWatched: state.watched }) }));
vi.mock('./useNotificationChannel', () => ({
  useNotificationChannel: (handlers: {
    onAgentActivity: (payload: AgentActivityPayload) => void;
    onAgentSessionWaiting: (payload: SessionWaitingPayload) => void;
    onTaskStatus: (payload: TaskStatus) => void;
  }) => {
    state.status = handlers.onTaskStatus;
    state.handler = handlers.onAgentActivity;
    state.waiting = handlers.onAgentSessionWaiting;
  },
}));
vi.mock('./useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openTask: vi.fn(), openTaskInProject: vi.fn(), openTerminal: vi.fn() }) }));

afterEach(cleanup);

function View() { const { notifications } = useNotificationCenter(); return <output>{notifications.length}</output>; }

it('suppresses a watched completion and passes its window ID to the focus check', () => {
  localStorage.clear();
  state.watched.mockReturnValue(true);
  render(<NotificationCenterProvider><View /></NotificationCenterProvider>);
  act(() => state.handler!({ serverName: 'local', target: 's:w', windowId: 42, running: false, source: 'manual', operation: false, reason: 'completed' }));
  expect(state.watched).toHaveBeenCalledWith('local', 's:w', 42);
  expect(screen.getByRole('status').textContent).toBe('0');
});

it('tells nothing of the request that is open on screen, and takes its toast down; another of the same conversation is told', async () => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const element = Object.assign(document.createElement('div'), { checkVisibility: () => true });
  render(<NotificationCenterProvider><View /></NotificationCenterProvider>);
  const ask = async (requestId: number) => {
    act(() => state.waiting!({ sessionId: 1, requestId, number: 7, projectId: 1, serverName: 'local', title: 'Talk', kind: 'permission' }));
    await act(() => vi.advanceTimersByTimeAsync(1600));
  };
  const toasts = () => document.querySelectorAll('.notification-toast').length;
  await ask(5);
  expect(toasts()).toBe(1);
  let close!: () => void;
  act(() => { close = watchItem('session_request:5', element); });
  expect(toasts()).toBe(0);
  close();

  localStorage.clear();
  act(() => { close = watchItem('session_request:6', element); });
  await ask(6);
  expect(toasts()).toBe(0);
  act(() => { close(); close = watchItem('session_request:4', element); });
  await ask(7);
  expect(toasts()).toBe(1);
  close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});


it('tells of the next request of a task while the answered one is still on screen', () => {
  localStorage.clear();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const element = Object.assign(document.createElement('div'), { checkVisibility: () => true });
  render(<NotificationCenterProvider><View /></NotificationCenterProvider>);
  const close = watchItem('run_decision:9:plan', element);
  const told = (wait?: TaskWait) => {
    act(() => state.status!({ taskId: 3, status: 'phase_review', wait }));
    return Number(document.querySelector('output')!.textContent);
  };
  expect(told({ source: 'run_decision', itemId: '9', rev: 'plan' })).toBe(0);
  // The same run with another plan, a later run, and a notice that does not say which.
  expect(told({ source: 'run_decision', itemId: '9', rev: 'next plan' })).toBe(1);
  expect(told({ source: 'run_decision', itemId: '10', rev: 'plan' })).toBe(2);
  expect(told()).toBe(3);
  close();
  vi.restoreAllMocks();
});
