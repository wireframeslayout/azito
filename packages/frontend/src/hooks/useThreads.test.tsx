import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MIN_READ_INTERVAL_MS, READ_EVERY_MS, ThreadsProvider, useThreads } from './useThreads';
import { aThread } from '../components/threads/testThreads';
import type { NotificationHandlers } from './useNotificationChannel';

const mocks = vi.hoisted(() => ({ call: vi.fn(), handlers: {} as NotificationHandlers, readOnly: false }));
vi.mock('../api/contractClient', () => ({ callApiWithStatus: mocks.call }));
vi.mock('./useNotificationChannel', () => ({ useNotificationChannel: (handlers: NotificationHandlers) => { mocks.handlers = handlers; } }));
vi.mock('./useAuthSelf', () => ({ useIsReadOnly: () => mocks.readOnly }));

let all: ReturnType<typeof aThread>[] = [];
const answer = async (_route: string, { query }: { query: { offset: string; limit: string } }) => ({
  status: 200,
  body: { threads: all.slice(Number(query.offset), Number(query.offset) + Number(query.limit)), total: all.length },
});
const threads = (count: number) => Array.from({ length: count }, (_, i) => aThread(i + 1));

function Probe() {
  const { threads: list, loaded, complete, stale, error } = useThreads();
  return <output>{JSON.stringify({ count: list.length, first: list[0]?.title, loaded, complete, stale, error })}</output>;
}
const state = () => JSON.parse(screen.getByRole('status').textContent!);
const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const mount = async (enabled = true) => {
  const view = render(<ThreadsProvider enabled={enabled}><Probe /></ThreadsProvider>);
  await wait();
  return view;
};
const hide = (value: 'hidden' | 'visible') => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(value);
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  vi.useFakeTimers();
  all = threads(2);
  mocks.readOnly = false;
  mocks.call.mockReset().mockImplementation(answer);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('reads up to 500 in one request, and the rest after them', async () => {
  all = threads(500);
  const view = await mount();
  expect(mocks.call).toHaveBeenCalledTimes(1);
  view.unmount();
  mocks.call.mockClear();
  all = threads(501);
  await mount();
  expect(mocks.call).toHaveBeenCalledTimes(2);
  expect(state()).toMatchObject({ count: 501, loaded: true, complete: true });
});

it('reads once more from the start when the pages do not add up, and says it is not complete if they still do not', async () => {
  mocks.call.mockImplementation(async () => ({ status: 200, body: { threads: all, total: 3 } }));
  await mount();
  expect(mocks.call).toHaveBeenCalledTimes(2);
  expect(state()).toMatchObject({ count: 2, loaded: true, complete: false });
});

it('reads a burst of notices apart, and ends with what was last said', async () => {
  await mount();
  for (let i = 1; i <= 50; i++) {
    all = [aThread(1, { title: `n${i}` })];
    mocks.handlers.onThreadUpdated?.(1);
    await wait(100);
  }
  await wait(MIN_READ_INTERVAL_MS);
  expect(mocks.call.mock.calls.length).toBeLessThanOrEqual(8);
  expect(state().first).toBe('n50');
});

it('reads on reconnecting and every minute', async () => {
  await mount();
  await wait(MIN_READ_INTERVAL_MS);
  mocks.handlers.onConnected?.();
  await wait();
  expect(mocks.call).toHaveBeenCalledTimes(2);
  await wait(READ_EVERY_MS);
  expect(mocks.call).toHaveBeenCalledTimes(3);
});

it('reads nothing in a hidden tab, and once when it is seen again', async () => {
  await mount();
  await act(async () => hide('hidden'));
  mocks.handlers.onThreadUpdated?.(1);
  await wait(READ_EVERY_MS * 3);
  expect(mocks.call).toHaveBeenCalledTimes(1);
  await act(async () => hide('visible'));
  await wait();
  expect(mocks.call).toHaveBeenCalledTimes(2);
});

it('reads again once a tab hidden in the middle of a read is seen, without reporting a failure', async () => {
  mocks.call.mockImplementationOnce((_route: string, _input: unknown, options: { signal: AbortSignal }) => new Promise((_, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('aborted')));
  }));
  await mount();
  await act(async () => hide('hidden'));
  await wait(READ_EVERY_MS);
  expect(state()).toMatchObject({ loaded: false, error: null });
  await act(async () => hide('visible'));
  await wait(MIN_READ_INTERVAL_MS);
  expect(mocks.call).toHaveBeenCalledTimes(2);
  expect(state()).toMatchObject({ loaded: true, error: null });
});

it('keeps the list when a later read fails, and tries again', async () => {
  await mount();
  mocks.call.mockResolvedValueOnce({ status: 500, body: { error: 'broken' } });
  await wait(MIN_READ_INTERVAL_MS);
  mocks.handlers.onThreadUpdated?.(1);
  await wait();
  expect(state()).toMatchObject({ count: 2, stale: true, error: 'broken' });
  await wait(2_000);
  expect(state()).toMatchObject({ stale: false, error: null });
});

it('says why when it has never been read', async () => {
  mocks.call.mockRejectedValue(new Error('offline'));
  await mount();
  expect(state()).toMatchObject({ loaded: false, stale: false, error: 'offline' });
});

it.each([
  ['the screen is switched', (view: ReturnType<typeof render>) => view.rerender(<ThreadsProvider enabled={false}><Probe /></ThreadsProvider>), true],
  ['the browser tab is hidden', () => hide('hidden'), true],
])('asks for no further page once %s', async (_name, leave, aborted) => {
  all = threads(1_200);
  let release!: () => void;
  let signal!: AbortSignal;
  mocks.call.mockImplementationOnce((route: string, input: { query: { offset: string; limit: string } }, options: { signal: AbortSignal }) => {
    signal = options.signal;
    return new Promise((resolve) => { release = () => resolve(answer(route, input)); });
  });
  const view = await mount();
  await act(async () => { leave(view); });
  expect(signal.aborted).toBe(aborted);
  await act(async () => release());
  await wait();
  expect(mocks.call).toHaveBeenCalledTimes(1);
});

it.each([['the current screen', false, false], ['a read-only device', true, true]])('asks nothing on %s', async (_name, enabled, readOnly) => {
  mocks.readOnly = readOnly;
  await mount(enabled);
  mocks.handlers.onConnected?.();
  await wait(READ_EVERY_MS);
  expect(mocks.call).not.toHaveBeenCalled();
});
