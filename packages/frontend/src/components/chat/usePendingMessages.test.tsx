// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { TranscriptEntry } from '../transcript/transcriptTypes';
import type { SessionDetail } from './sessionTypes';
import { enqueue } from '../../lib/chatOutbox';
import { usePendingMessages } from './usePendingMessages';

const turns = (state: string) => [{ id: 1, commandId: 'c1', text: 'hello', state, createdAt: '2026-01-01 10:00:00' }] as SessionDetail['turns'];
const record: TranscriptEntry[] = [{ uuid: 'c1', type: 'user', timestamp: '2026-01-01T10:00:01Z', blocks: [{ kind: 'text', text: 'hello' }] }];

describe('a message of a turn that has ended', () => {
  it('stays until the record has been read again, and is then the record\'s', async () => {
    let answer!: (read: boolean) => void;
    const readNow = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    const view = renderHook((props: { state: string; entries: TranscriptEntry[] }) => usePendingMessages(1, turns(props.state), props.entries, readNow), {
      initialProps: { state: 'running', entries: [] as TranscriptEntry[] },
    });
    expect(view.result.current.entries).toHaveLength(1);
    // Ended, and the record not read since: not gone in between.
    view.rerender({ state: 'completed', entries: [] });
    expect(view.result.current.entries).toHaveLength(1);
    view.rerender({ state: 'completed', entries: record });
    await act(async () => answer(true));
    expect(view.result.current.entries).toEqual([]);
    expect(readNow).toHaveBeenCalledTimes(1);
  });

  it('goes when the record, read since, does not have it', async () => {
    const readNow = vi.fn(async () => true);
    const view = renderHook((props: { state: string }) => usePendingMessages(2, turns(props.state), [], readNow), { initialProps: { state: 'running' } });
    await act(async () => view.rerender({ state: 'failed' }));
    expect(view.result.current.entries).toEqual([]);
  });
});

it('draws the view again when a message stops being said to be on its way', async () => {
  vi.useFakeTimers();
  enqueue(9, 'left by a closed tab', crypto.randomUUID());
  const view = renderHook(() => usePendingMessages(9, [], [], async () => true));
  expect(view.result.current.entries).toHaveLength(1);
  await act(async () => { vi.advanceTimersByTime(61_000); });
  expect(view.result.current.entries).toEqual([]);
  expect(view.result.current.queued).toMatchObject([{ state: 'unconfirmed' }]);
  vi.useRealTimers();
});
