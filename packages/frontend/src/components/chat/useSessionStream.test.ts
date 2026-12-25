// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSessionStream, useStreaming } from './useSessionStream';

const opened: { onmessage?: (m: { data: string }) => void; close(): void }[] = [];
vi.mock('../../api/wsUrl', () => ({
  openSocket: (_params: unknown, { onSocket }: { onSocket: (s: unknown) => void }) => {
    const socket = { close: vi.fn() };
    opened.push(socket);
    onSocket(socket);
    return () => {};
  },
}));
beforeEach(() => { opened.length = 0; vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());

const push = (event: unknown) => act(() => { opened[0].onmessage?.({ data: JSON.stringify({ type: 'partial', event }) }); });
const delta = (text: string) => push({ type: 'content_block_delta', delta: { type: 'text_delta', text } });
const frame = () => act(() => { vi.advanceTimersByTime(100); });

it('is already listening when a turn starts, and leaves nothing for the next one', () => {
  const owner = renderHook(({ running }) => useSessionStream(1, running), { initialProps: { running: false } });
  // The message starts before the screen has learnt that the turn is running.
  push({ type: 'message_start', message: { id: 'm1' } });
  delta('Hi');
  const shown = renderHook(() => useStreaming(owner.result.current));
  frame();
  expect(shown.result.current.text).toBe('Hi');
  owner.rerender({ running: true });
  owner.rerender({ running: false });
  frame();
  expect(shown.result.current.text).toBe('');
  expect(opened).toHaveLength(1);
});

it('does not render the whole conversation for each piece of text, and shows several pieces at once', () => {
  let owners = 0;
  let readers = 0;
  const owner = renderHook(() => { owners++; return useSessionStream(1, true); });
  const shown = renderHook(() => { readers++; return useStreaming(owner.result.current); });
  const before = { owners, readers };
  push({ type: 'message_start', message: { id: 'm1' } });
  for (let i = 0; i < 20; i++) delta('a');
  frame();
  expect(shown.result.current.text).toBe('a'.repeat(20));
  expect(owners).toBe(before.owners);
  expect(readers - before.readers).toBeLessThanOrEqual(2);
});
