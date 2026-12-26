import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TaskLogView from './TaskLogView';

const m = vi.hoisted(() => ({ api: vi.fn(), socket: null as any, params: null as any }));
vi.mock('../api/client', () => ({ api: m.api }));
vi.mock('../api/wsUrl', () => ({
  openSocket: (params: unknown, { onSocket }: { onSocket: (s: unknown) => void }) => {
    m.params = params;
    m.socket = { close: vi.fn() };
    onSocket(m.socket);
    return () => {};
  },
}));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { count?: number }) => (options?.count === undefined ? key : `${key} ${options.count}`);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../hooks/useTerminalTheme', () => ({ useTerminalTheme: () => ({ ansiPalette: {} }) }));

beforeEach(() => { m.api.mockReset(); m.api.mockImplementation(async (path: string) => (path === '/phase-prompts' ? [] : {})); });
afterEach(() => vi.useRealTimers());
const log = (type: string, content: unknown) => ({ type, content: typeof content === 'string' ? content : JSON.stringify(content), createdAt: new Date().toISOString() });

it('P0815: 届いた記録を種類ごとに時系列で出し、後から届いた記録を足す', () => {
  render(<TaskLogView taskId={4} />);
  expect(m.params).toMatchObject({ mode: 'task-logs', taskId: '4' });
  act(() => m.socket.onmessage({ data: JSON.stringify({ type: 'init', logs: [
    log('command', { type: 'worker_prompt', text: 'the instruction' }),
    log('user_comment', { text: 'my comment' }),
    log('command', { type: 'worker_launch', command: 'claude --x' }),
    log('command', { type: 'auto_approve', detected: 'y/n' }),
    log('status_change', { status: 'planning' }),
  ] }) }));
  act(() => m.socket.onmessage({ data: JSON.stringify({ type: 'log', log: log('status_change', { status: 'done' }) }) }));
  const text = document.body.textContent!;
  const order = ['the instruction', 'my comment', 'claude --x', 'y/n', 'planning', '✓done'].map((s) => text.indexOf(s));
  expect(order.every((at) => at >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
});

it('P0819: 記録の件数と接続状態を出し、切れたら接続中に戻って繋ぎ直す', () => {
  vi.useFakeTimers();
  render(<TaskLogView taskId={4} />);
  expect(screen.getByText('log.connecting')).toBeInTheDocument();
  act(() => m.socket.onopen());
  act(() => m.socket.onmessage({ data: JSON.stringify({ type: 'init', logs: [log('output', 'a'), log('output', 'b')] }) }));
  expect(screen.getByText('log.live')).toBeInTheDocument();
  expect(screen.getByText('log.entriesCount 2')).toBeInTheDocument();
  const first = m.socket;
  act(() => first.onclose());
  expect(screen.getByText('log.connecting')).toBeInTheDocument();
  act(() => { vi.advanceTimersByTime(3000); });
  expect(m.socket).not.toBe(first);
});

it('P0820: 進行中のタスクが動いていないと警告の帯を出し（60 秒ごとに確かめる）、「再試行」で retry を送る', async () => {
  vi.useFakeTimers();
  let stale = false;
  m.api.mockImplementation(async (path: string) => (path === '/phase-prompts' ? [] : path.endsWith('/health') ? { stale, staleSinceMinutes: 12, lastActivityAt: '' } : {}));
  await act(async () => { render(<TaskLogView taskId={4} taskStatus="in_progress" />); });
  expect(screen.queryByText('log.staleWarning 12')).toBeNull();
  stale = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(screen.getByText('log.staleWarning 12')).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'common:actions.retry' })); });
  expect(m.api).toHaveBeenCalledWith('/tasks/4/retry', { method: 'POST' });
});

it('P0823: 追加の指示は、選んだ工程（複数）の名前を付けて follow-up へ送る', async () => {
  m.api.mockImplementation(async (path: string) => (path === '/phase-prompts'
    ? [{ id: 1, phase: 'planning', enabled: true }, { id: 2, phase: 'reviewing', enabled: true }, { id: 3, phase: 'testing', enabled: true }] : {}));
  await act(async () => { render(<TaskLogView taskId={4} unitId={2} taskStatus="review" />); });
  fireEvent.click(screen.getByRole('button', { name: 'planning' }));
  fireEvent.click(screen.getByRole('button', { name: 'testing' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'again' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'common:actions.send' })); });
  const sent = m.api.mock.calls.find((c) => c[0] === '/units/2/follow-up')!;
  expect(JSON.parse(sent[1].body)).toEqual({ taskId: 4, comment: 'again', phaseNames: ['planning', 'testing'] });
});
