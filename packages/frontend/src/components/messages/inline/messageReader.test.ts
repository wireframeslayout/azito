// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMessageReader } from './messageReader';
import type { InlineMessage, InlineMessages } from './placeMessages';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sent = (n: number, over: Partial<InlineMessage> = {}): InlineMessage => ({
  id: id(n), direction: 'out', from: { number: 'W-5', name: 'a' }, to: { number: 'W-6', name: 'b' },
  threadId: id(n), replyTo: null, text: `text ${n}`, state: 'pending', reason: null, createdAt: '2026-01-16 02:00:00', notifiedAt: null, readAt: null, ...over,
});

let urls: string[];
let answer: (url: string) => { status?: number; body: unknown };
/** Held requests answer when released. */
let held: (() => void)[] | null;
let published: InlineMessages | undefined;
let notices: string[];
let active: boolean;

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  urls = [];
  held = null;
  published = undefined;
  notices = [];
  active = true;
  answer = () => ({ body: [] });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url);
    if (held) await new Promise<void>((resolve) => { held!.push(resolve); });
    const { status = 200, body } = answer(url);
    return new Response(JSON.stringify(body), { status });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const reader = () => createMessageReader(5, { noticeIds: () => notices, isActive: () => active, publish: (messages) => { published = messages; } });
const release = async () => {
  const waiting = held!;
  held = null;
  waiting.forEach((resolve) => resolve());
  await pass();
};
const byIdUrls = () => urls.filter((url) => url.includes('ids='));

describe('message reader', () => {
  it('makes one more read of all that grew during a slow one, ten seconds after it began', async () => {
    const r = reader();
    r.recordEndsAt('a');
    held = [];
    r.read();
    for (const uuid of ['b', 'c', 'd']) {
      r.recordEndsAt(uuid);
      await pass(4000);
    }
    await release();
    expect(urls).toHaveLength(2);
    r.recordEndsAt('e');
    await pass(9999);
    expect(urls).toHaveLength(2);
    await pass(1);
    expect(urls).toHaveLength(3);
    await pass(60_000);
    expect(urls).toHaveLength(3);
  });

  it('reads by ID a message on its way that the list no longer holds', async () => {
    answer = () => ({ body: [sent(1)] });
    const r = reader();
    r.read();
    await pass();
    answer = (url) => ({ body: url.includes('ids=') ? [sent(1, { state: 'read' })] : [sent(2, { state: 'read' })] });
    r.read();
    await pass();
    expect(byIdUrls()).toEqual([`/api/messages?number=W-5&ids=${id(1)}`]);
    expect(published!.sent.map((m) => m.state)).toEqual(['read', 'read']);
  });

  it('does not let an ID of the wrong form refuse the others', async () => {
    const wrong = '1'.repeat(36);
    notices = [wrong, id(1)];
    answer = (url) => (url.includes('ids=') ? { body: [sent(1, { direction: 'in' })] } : { body: [] });
    const r = reader();
    r.read();
    await pass();
    expect(byIdUrls()).toEqual([`/api/messages?number=W-5&ids=${id(1)}`]);
    expect([...published!.unavailable]).toEqual([wrong]);
    r.read();
    await pass();
    expect(byIdUrls()).toHaveLength(1);
  });

  it('does not ask again for what a 400 refused', async () => {
    notices = [id(1)];
    answer = (url) => (url.includes('ids=') ? { status: 400, body: { error: 'x' } } : { body: [] });
    const r = reader();
    r.read();
    await pass();
    r.read();
    await pass();
    expect(byIdUrls()).toHaveLength(1);
    expect([...published!.unavailable]).toEqual([id(1)]);
  });

  it('gives the sent messages of one second in the order they were sent', async () => {
    answer = () => ({ body: [sent(1)] });
    const r = reader();
    r.read();
    await pass();
    answer = () => ({ body: [sent(2), sent(1)] });
    r.read();
    await pass();
    expect(published!.sent.map((m) => m.text)).toEqual(['text 1', 'text 2']);
  });

  it('asks nothing while the conversation is not in front, and catches up when it is again', async () => {
    const r = reader();
    r.recordEndsAt('a');
    r.read();
    await pass();
    r.recordEndsAt('b');
    active = false;
    r.hold();
    await pass(60_000);
    expect(urls).toHaveLength(1);
    active = true;
    r.resume();
    await pass();
    expect(urls).toHaveLength(2);
  });

  it('looks again, when a scheduled read is due, whether the conversation is in front', async () => {
    const r = reader();
    r.recordEndsAt('a');
    r.read();
    await pass();
    r.recordEndsAt('b');
    active = false;
    await pass(60_000);
    expect(urls).toHaveLength(1);
  });
});
