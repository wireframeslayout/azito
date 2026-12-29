// @vitest-environment jsdom
// A conversation's text comes from its server: why it cannot be read is said, it comes back by itself, and nothing of one
// conversation is said of another.
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionTranscript } from './useSessionTranscript';

const answers = vi.hoisted(() => ({ read: (_path: string): unknown => null, paths: [] as string[] }));
vi.mock('../transcript/readTranscript', () => ({
  readSessionTranscript: async (path: string) => {
    answers.paths.push(path);
    return answers.read(path);
  },
}));

const entry = (uuid: string) => ({ uuid, type: 'user', timestamp: null, blocks: [] });
const page = (ids: string[], nextOffset: number) => ({ status: 200, body: { entries: ids.map(entry), nextOffset, truncated: false, startOffset: 0, hasOlder: false } });
const unreachable = { status: 503, body: { error: 'agent_unreachable' } };

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const open = (conversation = 'a') => renderHook((id: string) => useSessionTranscript(1, id, false), { initialProps: conversation });
const ids = (hook: ReturnType<typeof open>) => hook.result.current.feed.entries.map((e) => e.uuid);

beforeEach(() => {
  vi.useFakeTimers();
  answers.paths = [];
});
afterEach(() => vi.useRealTimers());

describe('useSessionTranscript', () => {
  it('asks the conversation\'s own route', async () => {
    answers.read = () => page(['one'], 10);
    open();
    await wait(0);
    await wait(2000);
    expect(answers.paths).toEqual(['/sessions/1/transcript?conversation=a', '/sessions/1/transcript?conversation=a&offset=10']);
  });

  it('tries a failed first read again, more and more seldom, and shows the text once it can', async () => {
    let up = false;
    answers.read = () => (up ? page(['one'], 10) : unreachable);
    const hook = open();
    await wait(0);
    expect(hook.result.current.failure).toBe('agent_unreachable');
    expect(hook.result.current.feed.error).toBe('agent_unreachable');
    for (const [delay, reads] of [[2000, 2], [4000, 3], [8000, 4], [15_000, 5], [15_000, 6]]) {
      await wait(delay - 1);
      expect(answers.paths).toHaveLength(reads - 1);
      await wait(1);
      expect(answers.paths).toHaveLength(reads);
    }
    up = true;
    await wait(15_000);
    expect(ids(hook)).toEqual(['one']);
    expect(hook.result.current.feed.error).toBeNull();
    expect(hook.result.current.failure).toBeNull();
  });

  it('stops trying when the screen is left', async () => {
    answers.read = () => unreachable;
    const hook = open();
    await wait(0);
    hook.unmount();
    await wait(60_000);
    expect(answers.paths).toHaveLength(1);
  });

  it('does not repeat a failure that does not pass by itself', async () => {
    answers.read = () => ({ status: 404, body: { error: 'gone', code: 'session_not_found' } });
    const hook = open();
    await wait(60_000);
    expect(answers.paths).toHaveLength(1);
    expect(hook.result.current.feed.notFound).toBe(true);
  });

  const missing = { status: 404, body: { error: 'gone', code: 'conversation_missing' } };

  it('looks for a record that is not there every 15 s, and shows it once it is back', async () => {
    answers.read = () => missing;
    const hook = open();
    await wait(0);
    expect([hook.result.current.failure, hook.result.current.feed.notFound]).toEqual(['conversation_missing', true]);
    await wait(14_999);
    expect(answers.paths).toHaveLength(1);
    await wait(1);
    expect(answers.paths).toHaveLength(2);
    answers.read = () => page(['back'], 10);
    await wait(15_000);
    expect([ids(hook), hook.result.current.feed.notFound, hook.result.current.failure]).toEqual([['back'], false, null]);
  });

  it('keeps the text shown when the record goes, and goes on when it is back', async () => {
    answers.read = () => page(['one'], 10);
    const hook = open();
    await wait(0);
    answers.read = () => missing;
    await wait(2000);
    await wait(10_000);
    expect([ids(hook), hook.result.current.feed.notFound, hook.result.current.failure]).toEqual([['one'], false, 'conversation_missing']);
    expect(answers.paths).toHaveLength(2);
    answers.read = () => page(['two'], 20);
    await wait(4000);
    expect([ids(hook), hook.result.current.failure]).toEqual([['one', 'two'], null]);
  });

  it('holds back every read until the wait is over, also the ones asked for now, but not "try again"', async () => {
    answers.read = () => page(['one'], 10);
    const hook = open();
    await wait(0);
    answers.read = () => missing;
    await wait(2000);
    for (let i = 0; i < 5; i += 1) {
      await act(async () => { expect(await hook.result.current.feed.readNow()).toBe(false); });
      await wait(1000);
    }
    expect(answers.paths).toHaveLength(2);
    answers.read = () => page(['again'], 10);
    await act(async () => { hook.result.current.feed.retry(); });
    await wait(0);
    expect(ids(hook)).toEqual(['again']);
  });

  it('keeps the text while what follows cannot be read, and goes on when it can', async () => {
    answers.read = () => page(['one'], 10);
    const hook = open();
    await wait(0);
    answers.read = () => unreachable;
    await wait(2000);
    expect([ids(hook), hook.result.current.failure]).toEqual([['one'], 'agent_unreachable']);
    answers.read = () => page(['two'], 20);
    await wait(2000);
    expect([ids(hook), hook.result.current.failure]).toEqual([['one', 'two'], null]);
  });

  it('spaces the reads that follow out while they keep failing, from 2 s up to 15 s', async () => {
    answers.read = () => page(['one'], 10);
    open();
    await wait(0);
    answers.read = () => unreachable;
    await wait(2000);
    for (const delay of [2000, 4000, 8000, 14_000]) {
      const before = answers.paths.length;
      await wait(delay - 1);
      expect(answers.paths).toHaveLength(before);
      await wait(1);
      expect(answers.paths).toHaveLength(before + 1);
    }
  });

  it('keeps why the conversation on screen cannot be read when the one before it answers late', async () => {
    let answer: (value: unknown) => void = () => {};
    answers.read = (path) => (path.includes('conversation=a')
      ? new Promise((resolve) => { answer = resolve; })
      : { status: 404, body: { error: 'gone', code: 'conversation_missing' } });
    const hook = open('a');
    hook.rerender('b');
    await wait(0);
    await act(async () => { answer(page(['a-one'], 10)); });
    expect(hook.result.current.failure).toBe('conversation_missing');
  });

  it('reads from the start again when the file is shorter than what was read', async () => {
    answers.read = () => page(['old'], 100);
    const hook = open();
    await wait(0);
    answers.read = (path) => (path.includes('offset=100') ? page([], 40) : page(['new'], 40));
    await wait(2000);
    expect(ids(hook)).toEqual(['new']);
  });

  it('says nothing of one conversation about the next, however late it answers', async () => {
    let answer: (value: unknown) => void = () => {};
    answers.read = (path) => (path.includes('conversation=a') ? new Promise((resolve) => { answer = resolve; }) : page(['b-one'], 10));
    const hook = open('a');
    hook.rerender('b');
    await wait(0);
    await act(async () => { answer(unreachable); });
    expect([ids(hook), hook.result.current.failure, hook.result.current.feed.error]).toEqual([['b-one'], null, null]);
  });
});
