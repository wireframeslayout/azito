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
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const push = (event: unknown) => act(() => { opened.at(-1)?.onmessage?.({ data: JSON.stringify({ type: 'partial', event }) }); });
const pushOn = (index: number, event: unknown) => act(() => { opened[index]?.onmessage?.({ data: JSON.stringify({ type: 'partial', event }) }); });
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

it('does not join text across a hidden interval when a reply continues', () => {
  const owner = renderHook(({ enabled, running }) => useSessionStream(1, running, undefined, enabled), { initialProps: { enabled: true, running: true } });
  const shown = renderHook(() => useStreaming(owner.result.current));
  push({ type: 'message_start', message: { id: 'm1' } });
  delta('AAA');
  frame();
  expect(shown.result.current.text).toBe('AAA');

  owner.rerender({ enabled: false, running: true });
  expect(shown.result.current.text).toBe('');
  expect(opened[0].close).toHaveBeenCalledOnce();
  pushOn(0, { type: 'content_block_delta', delta: { type: 'text_delta', text: 'BBB' } });
  expect(shown.result.current.text).toBe('');

  owner.rerender({ enabled: true, running: true });
  expect(opened).toHaveLength(2);
  delta('CCC');
  frame();
  expect(shown.result.current.text).toBe('');
  push({ type: 'message_start', message: { id: 'm2' } });
  delta('new reply');
  frame();
  expect(shown.result.current.text).toBe('new reply');
});

it('ignores later-message deltas when that message starts while hidden', () => {
  const owner = renderHook(({ enabled, running }) => useSessionStream(1, running, undefined, enabled), { initialProps: { enabled: true, running: true } });
  const shown = renderHook(() => useStreaming(owner.result.current));
  push({ type: 'message_start', message: { id: 'm1' } });
  delta('first reply');
  frame();
  expect(shown.result.current.text).toBe('first reply');

  owner.rerender({ enabled: false, running: true });
  pushOn(0, { type: 'message_start', message: { id: 'm2' } });
  pushOn(0, { type: 'content_block_delta', delta: { type: 'text_delta', text: 'second reply' } });
  expect(shown.result.current.text).toBe('');

  owner.rerender({ enabled: true, running: true });
  delta(' continuation');
  frame();
  expect(shown.result.current.text).toBe('');
  push({ type: 'message_start', message: { id: 'm3' } });
  delta('third reply');
  frame();
  expect(shown.result.current.text).toBe('third reply');
});

it('drops a partial reply when the turn finishes while hidden', () => {
  const owner = renderHook(({ enabled, running }) => useSessionStream(1, running, undefined, enabled), { initialProps: { enabled: true, running: true } });
  const shown = renderHook(() => useStreaming(owner.result.current));
  push({ type: 'message_start', message: { id: 'm1' } });
  delta('partial reply');
  frame();

  owner.rerender({ enabled: false, running: true });
  owner.rerender({ enabled: false, running: false });
  expect(shown.result.current.text).toBe('');

  owner.rerender({ enabled: true, running: false });
  expect(shown.result.current.text).toBe('');
});

it('goes on receiving while another tab of the browser is looked at, so that nothing of the reply is missing', () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const owner = renderHook(() => useSessionStream(1, true));
  const shown = renderHook(() => useStreaming(owner.result.current));
  push({ type: 'message_start', message: { id: 'm1' } });
  delta('AAA');
  visibility.mockReturnValue('hidden');
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  delta('BBB');
  visibility.mockReturnValue('visible');
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  delta('CCC');
  frame();
  expect(shown.result.current.text).toBe('AAABBBCCC');
  expect(opened).toHaveLength(1);
  expect(opened[0].close).not.toHaveBeenCalled();
  owner.unmount();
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
