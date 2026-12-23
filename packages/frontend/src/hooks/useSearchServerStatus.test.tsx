import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useSearchServerStatus } from './useSearchServerStatus';
import { REQUEST_TIMEOUT_MS } from '../lib/requestTimeout';
import type { Session, Window } from '../pages/workspace/types';

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), updated: (_serverName: string) => {} }));
vi.mock('../lib/fetchServerSessions', () => ({ fetchSessionListing: mocks.fetch, keepUnavailableKinds: (_previous: unknown, listing: { sessions: unknown[] }) => listing.sessions }));
vi.mock('./useNotificationChannel', () => ({ useNotificationChannel: (handlers: { onSessionsUpdated: (serverName: string) => void }) => { mocks.updated = handlers.onSessionsUpdated; } }));

const windows: Window[] = ['a', 'b'].map((serverName, i) => ({ id: i + 1, ownerType: 'project', serverName, tmuxTarget: 's:1', isPrimary: true, windowType: 'terminal' }));
let pending: Array<{ name: string; resolve: (name: string) => void; reject: () => void }>;
const listing = (name: string) => ({ sessions: [{ name, windows: [] }] as unknown as Session[], unavailable: [] });
beforeEach(() => {
  pending = [];
  mocks.fetch.mockReset().mockImplementation((name: string) => new Promise((resolve, reject) => {
    pending.push({ name, resolve: (session) => resolve(listing(session)), reject: () => reject(new Error('down')) });
  }));
});
const asked = () => pending.map(request => request.name);

it('fetches only the notified server and applies a slow reply of another', async () => {
  const { result } = renderHook(() => useSearchServerStatus(windows));
  expect(asked()).toEqual(['a', 'b']);
  await act(async () => pending[0].resolve('first'));
  for (let i = 0; i < 3; i++) {
    act(() => mocks.updated('a'));
    await act(async () => pending[pending.length - 1].resolve(`update-${i}`));
  }
  expect(asked()).toEqual(['a', 'b', 'a', 'a', 'a']);
  await act(async () => pending[1].resolve('slow-b'));
  expect(result.current.sessions.b[0].name).toBe('slow-b');
  expect(result.current.sessions.a[0].name).toBe('update-2');
});

it('applies the reply in flight and asks once more when the same server keeps notifying', async () => {
  const { result } = renderHook(() => useSearchServerStatus(windows));
  act(() => { mocks.updated('a'); mocks.updated('a'); mocks.updated('unknown'); });
  expect(asked()).toEqual(['a', 'b']);
  await act(async () => pending[0].resolve('old'));
  expect(result.current.sessions.a[0].name).toBe('old');
  expect(asked()).toEqual(['a', 'b', 'a']);
  await act(async () => pending[2].resolve('new'));
  expect(result.current.sessions.a[0].name).toBe('new');
});

it('retries every server and ignores the superseded replies', async () => {
  const { result } = renderHook(() => useSearchServerStatus(windows));
  act(() => result.current.retry());
  expect(asked()).toEqual(['a', 'b', 'a', 'b']);
  await act(async () => { pending[2].resolve('retried'); pending[3].reject(); });
  await act(async () => { pending[0].resolve('stale'); pending[1].resolve('stale'); });
  expect(result.current.sessions.a[0].name).toBe('retried');
  expect(result.current.failed).toEqual(['b']);
  expect(result.current.unreachable).toEqual(['b']);
});

it('reports a server that never answers as unreachable, and can retry it', async () => {
  vi.useFakeTimers();
  try {
    mocks.fetch.mockImplementation((name: string, { signal }: RequestInit) => new Promise((resolve, reject) => {
      pending.push({ name, resolve: (session) => resolve(listing(session)), reject: () => reject(new Error('down')) });
      signal!.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const { result } = renderHook(() => useSearchServerStatus(windows));
    await act(async () => pending[0].resolve('a'));
    await act(async () => { await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS); });
    expect(result.current.failed).toEqual(['b']);
    expect(result.current.unreachable).toEqual(['b']);
    act(() => result.current.retry());
    await act(async () => { pending[2].resolve('a'); pending[3].resolve('b'); });
    expect(result.current.failed).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});
