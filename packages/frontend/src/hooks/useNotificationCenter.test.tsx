import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentActivityPayload, SessionWaitingPayload } from '../types/notification';
import { watchItem } from '../lib/watchedChats';
import { NotificationCenterProvider, useNotificationCenter } from './useNotificationCenter';

type TaskStatus = { taskId: number; status: string; waitNo?: number };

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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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


/** A screen with no detail open, which is also all a `read` device has: what it is told of, counted. */
function screenOf(): (status: string, waitNo?: number) => number {
  localStorage.clear();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  render(<NotificationCenterProvider><View /></NotificationCenterProvider>);
  return (status, waitNo) => {
    act(() => state.status!({ taskId: 3, status, waitNo }));
    return Number(document.querySelector('output')!.textContent);
  };
}

it.each<[string, string]>([
  ['the same question asked three times', 'waiting_for_human'],
  ['the same plan sent back and written again', 'phase_review'],
])('tells of each wait, while the earlier notices are unread: %s', (_name, status) => {
  const told = screenOf();
  expect([told(status, 11), told(status, 12), told(status, 13)]).toEqual([1, 2, 3]);
});

it('tells of every request whose wait has no number, as a step of a workflow', () => {
  const told = screenOf();
  expect([told('phase_review'), told('phase_review'), told('waiting_for_human'), told('waiting_for_human')]).toEqual([1, 2, 3, 4]);
});

it('tells of a wait whose number an old notice has: a database put back gives numbers again', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
  try {
    const tell = screenOf();
    expect(tell('phase_review', 21)).toBe(1);
    now.mockReturnValue(1_800_000_000_000 + 6 * 60_000);
    expect(tell('phase_review', 21)).toBe(2);
  } finally {
    now.mockRestore();
  }
});

it('keeps one notice of a wait that is told twice, also after it was read', () => {
  const told = screenOf();
  expect([told('pending_approval', 21), told('pending_approval', 21)]).toEqual([1, 1]);
  cleanup();
  render(<NotificationCenterProvider><View /></NotificationCenterProvider>);
  act(() => state.status!({ taskId: 3, status: 'pending_approval', waitNo: 21 }));
  expect(document.querySelector('output')!.textContent).toBe('1');
});

it('tells nothing of the wait whose detail is open, and tells of the next one and of one without a number', () => {
  localStorage.clear();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  render(<NotificationCenterProvider><View /></NotificationCenterProvider>);
  const close = watchItem('wait:31', Object.assign(document.createElement('div'), { checkVisibility: () => true }));
  const told = (waitNo?: number) => {
    act(() => state.status!({ taskId: 3, status: 'phase_review', waitNo }));
    return Number(document.querySelector('output')!.textContent);
  };
  expect([told(31), told(32), told()]).toEqual([0, 1, 2]);
  close();
});
