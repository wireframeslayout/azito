import { act, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ServerStatusProvider } from './useServerStatuses';

const m = vi.hoisted(() => ({ lists: 0 }));
vi.mock('../api/client', () => ({
  api: vi.fn(async () => ({ status: 'online' })),
  apiWithStatus: vi.fn(async () => { m.lists += 1; return { status: 200, body: [] }; }),
}));
afterEach(() => vi.useRealTimers());

const hidden = (value: boolean) => Object.defineProperty(document, 'hidden', { value, configurable: true });

it('P0979: 接続状態は 30 秒ごとと画面に戻ったときに取り直し、隠れている間は止まる', async () => {
  vi.useFakeTimers();
  sessionStorage.clear();
  hidden(false);
  await act(async () => { render(<ServerStatusProvider>x</ServerStatusProvider>); });
  expect(m.lists).toBe(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(m.lists).toBe(2);
  hidden(true);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(90_000); });
  expect(m.lists).toBe(2);
  hidden(false);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(m.lists).toBe(3);
});
