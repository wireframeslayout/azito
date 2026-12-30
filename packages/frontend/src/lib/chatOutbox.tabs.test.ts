// @vitest-environment jsdom
// Two tabs of one conversation: the module twice (each with its own memory), one localStorage.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Outbox from './chatOutbox';

type Tab = typeof Outbox;
const tab = async (): Promise<Tab> => { vi.resetModules(); return import('./chatOutbox'); };

interface Sent { from: string; id: string; text: string; answer: (posted: Outbox.Posted) => void }
let sent: Sent[];

const connect = (outbox: Tab, from: string) => {
  const unsubscribe = outbox.subscribeOutbox(1, () => {});
  outbox.connectOutbox(1, { refused: () => {}, post: ({ id, text }) => new Promise((answer) => sent.push({ from, id, text, answer })) });
  return unsubscribe;
};
/** What a browser tells the other tabs after a write. */
const tellTabs = () => window.dispatchEvent(new StorageEvent('storage', { key: Object.keys(localStorage).find((name) => name.startsWith('azito:chat-outbox:1:')) ?? 'azito:chat-outbox:1:' }));
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

/** `navigator.locks` for two tabs: one holder of a name at a time; `close` gives up what a tab holds, as closing it does. */
function fakeLocks() {
  let tail: Promise<unknown> = Promise.resolve();
  let release: (() => void) | null = null;
  return {
    locks: { request: (_name: string, work: () => Promise<unknown>) => {
      const run = tail.then(() => new Promise<void>((done) => { release = done; void work().then(() => done()); }));
      tail = run;
      return run;
    } },
    close: () => release?.(),
  };
}

beforeEach(() => { localStorage.clear(); sent = []; });
afterEach(() => vi.unstubAllGlobals());

describe('two tabs writing at once', () => {
  it('lose nothing of one another', async () => {
    const [a, b] = [await tab(), await tab()];
    a.enqueue(1, 'from a', crypto.randomUUID());
    b.enqueue(1, 'from b', crypto.randomUUID());
    a.enqueue(1, 'from a again', crypto.randomUUID());
    const third = await tab();
    const kept = third.outgoingOf(1).map((message) => message.text);
    expect([...kept].sort()).toEqual(['from a', 'from a again', 'from b']);
    // Two tabs may write in the same millisecond: only the order within a tab is told.
    expect(kept.filter((text) => text !== 'from b')).toEqual(['from a', 'from a again']);
  });

  it('do not bring back what the other has finished with, when an answer comes late', async () => {
    const [a, b] = [await tab(), await tab()];
    a.enqueue(1, 'hello', crypto.randomUUID());
    connect(a, 'a');
    await turn();
    b.forgetListed(1, new Set([sent[0].id]));
    sent[0].answer({ unknown: 'lost' });
    await turn();
    expect(Object.keys(localStorage)).toEqual([]);
  });
});

describe('which tab sends', () => {
  it('is one at a time, and another takes over under the same ID when it is closed', async () => {
    const lock = fakeLocks();
    vi.stubGlobal('navigator', { locks: lock.locks });
    const [a, b] = [await tab(), await tab()];
    const closeA = connect(a, 'a');
    connect(b, 'b');
    a.enqueue(1, 'hello', crypto.randomUUID());
    void a.submit(1, 'and more', 'no room');
    tellTabs();
    await turn();
    expect(sent.map((message) => [message.from, message.text])).toEqual([['a', 'hello']]);
    closeA();
    lock.close();
    await turn();
    expect(sent.map((message) => [message.from, message.text])).toEqual([['a', 'hello'], ['b', 'hello']]);
    expect(sent[1].id).toBe(sent[0].id);
    sent[1].answer({ accepted: true });
    await turn();
    expect(sent[2]).toMatchObject({ from: 'b', text: 'and more' });
  });

  it('is either of them where the browser has no locks, under the same ID; word of a write alone sends nothing', async () => {
    vi.stubGlobal('navigator', {});
    const [a, b] = [await tab(), await tab()];
    connect(a, 'a');
    void a.submit(1, 'hello', 'no room');
    await turn();
    b.subscribeOutbox(1, () => {});
    tellTabs();
    expect(sent).toHaveLength(1);
    connect(b, 'b');
    await turn();
    expect(sent.map((message) => [message.from, message.id])).toEqual([['a', sent[0].id], ['b', sent[0].id]]);
  });
});

describe('giving back what was never sent', () => {
  it('is done by one of the tabs that find out at once', async () => {
    vi.stubGlobal('navigator', { locks: fakeLocks().locks });
    const [a, b] = [await tab(), await tab()];
    a.enqueue(1, 'hello', crypto.randomUUID());
    const given: string[] = [];
    a.returnAllUnsent('older hub', (_id, restore) => given.push(...restore.map((text) => `a ${text}`)));
    b.returnAllUnsent('older hub', (_id, restore) => given.push(...restore.map((text) => `b ${text}`)));
    await turn();
    await turn();
    expect(given).toEqual(['a hello']);
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it('waits for the tab that is sending it, and leaves alone what may have arrived', async () => {
    vi.stubGlobal('navigator', { locks: fakeLocks().locks });
    const [a, b] = [await tab(), await tab()];
    a.enqueue(1, 'first', crypto.randomUUID());
    a.enqueue(1, 'second', crypto.randomUUID());
    const given: string[] = [];
    // Found out in the moment before the other tab begins to send.
    connect(a, 'a');
    b.returnAllUnsent('older hub', (_id, restore) => given.push(...restore));
    await turn();
    expect(given).toEqual([]);
    sent[0].answer({ unknown: 'lost' });
    await turn();
    await turn();
    expect(given).toEqual(['second']);
    expect((await tab()).outgoingOf(1)).toMatchObject([{ id: sent[0].id, text: 'first', attempts: 1, error: 'lost' }]);
    expect(sent).toHaveLength(1);
  });
});
