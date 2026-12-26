// @vitest-environment jsdom
// A read still waiting its turn when the conversation is switched asks nothing of the old one, and nothing of it is shown.
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTranscriptFeed, type TranscriptSource } from './useTranscriptFeed';

const entry = (uuid: string) => ({ uuid, type: 'user', timestamp: null, blocks: [] });
const page = (ids: string[], nextOffset: number) => ({ status: 200, body: { entries: ids.map(entry), nextOffset, truncated: false, startOffset: 0, hasOlder: false } });

function conversation(name: string) {
  const asked: string[] = [];
  const answers: ((value: unknown) => void)[] = [];
  const source = {
    read: (query: string) => {
      asked.push(query);
      if (query === '') return Promise.resolve(page([`${name}-first`], 10));
      return new Promise((resolve) => answers.push(resolve));
    },
  } as unknown as TranscriptSource;
  return { source, asked, answer: (value: unknown) => answers.shift()!(value) };
}

afterEach(() => vi.restoreAllMocks());

describe('reads waiting their turn when the conversation is switched', () => {
  it('are not made, and what the old one answers late is not shown', async () => {
    const a = conversation('a');
    const b = conversation('b');
    const view = { current: null };
    const noop = () => {};
    const hook = renderHook((source: TranscriptSource) => useTranscriptFeed(source, view, noop), { initialProps: a.source });
    await act(async () => {});
    await act(async () => { void hook.result.current.readNow(); void hook.result.current.readNow(); });
    hook.rerender(b.source);
    await act(async () => {});
    await act(async () => { a.answer(page(['a-late'], 99)); });
    expect(a.asked).toEqual(['', 'offset=10']);
    expect(hook.result.current.entries.map((e) => e.uuid)).toEqual(['b-first']);
    await act(async () => { void hook.result.current.readNow(); });
    expect(b.asked).toEqual(['', 'offset=10']);
  });
});
