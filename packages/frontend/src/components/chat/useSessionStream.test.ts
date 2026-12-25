// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useSessionStream } from './useSessionStream';

const opened: { onmessage?: (m: { data: string }) => void; close(): void }[] = [];
vi.mock('../../api/wsUrl', () => ({
  openSocket: (_params: unknown, { onSocket }: { onSocket: (s: unknown) => void }) => {
    const socket = { close: vi.fn() };
    opened.push(socket);
    onSocket(socket);
    return () => {};
  },
}));
beforeEach(() => { opened.length = 0; });

const push = (event: unknown) => act(() => { opened[0].onmessage?.({ data: JSON.stringify({ type: 'partial', event }) }); });

it('is already listening when a turn starts, so that the start of the message is not missed', () => {
  const view = renderHook(({ running }) => useSessionStream(1, running), { initialProps: { running: false } });
  // The message starts before the screen has learnt that the turn is running.
  push({ type: 'message_start', message: { id: 'm1' } });
  push({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } });
  expect(view.result.current.text).toBe('');
  view.rerender({ running: true });
  expect(view.result.current.text).toBe('Hi');
  view.rerender({ running: false });
  view.rerender({ running: true });
  expect(view.result.current.text).toBe('');
  expect(opened).toHaveLength(1);
});
