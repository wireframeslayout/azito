// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { confirmation } from '../actions/testing';
import type { WaitingRead } from '../actions/actionTypes';
import { offerOf, readOffered, writeOffered } from './offeredActionsStorage';
import { KEPT_THREADS } from './threadTabsStorage';

const list = (items: ReturnType<typeof confirmation>[], over: Partial<WaitingRead> = {}): WaitingRead => (
  { items, held: [], unavailable: [], total: items.length, receivedAt: 0, ...over }
);

const todo = (id: number) => confirmation(id, { kind: 'todo', choices: [] });
const ask = (id: number) => confirmation(id);
const card = (id: number, sessionId: number) => confirmation(id, { source: 'session_request', sessionId });

describe('what a thread is to put beside its conversations, and remember', () => {
  /** One read after another: what waits, and what is then put and remembered (the tabs are put at once). */
  const steps = (reads: [items: ReturnType<typeof confirmation>[], put: string[], remembered: string[]][]) => {
    let offered: string[] = [];
    for (const [items, lists, remembered] of reads) {
      const offer = offerOf(list(items), 1, offered);
      expect(offer.lists).toEqual(lists);
      offered = offer.lists.length > 0 ? offer.put : offer.kept;
      expect(offered).toEqual(remembered);
    }
  };

  it('puts what is added, once', () => steps([
    [[ask(1)], ['confirm'], ['action:1']],
    [[ask(1)], [], ['action:1']],
    [[ask(1), todo(2), ask(3)], ['confirm', 'todo'], ['action:1', 'action:2', 'action:3']],
  ]));

  it('forgets what leaves, one after another, and puts it again when it comes back', () => steps([
    [[ask(1), ask(2)], ['confirm'], ['action:1', 'action:2']],
    [[ask(2)], [], ['action:2']],
    [[], [], []],
    [[ask(2)], ['confirm'], ['action:2']],
    [[ask(1), ask(2)], ['confirm'], ['action:2', 'action:1']],
  ]));

  it('puts what takes the place of another in one read', () => steps([
    [[ask(1)], ['confirm'], ['action:1']],
    [[todo(2)], ['todo'], ['action:2']],
    [[ask(1)], ['confirm'], ['action:1']],
  ]));

  it('neither puts nor remembers what the thread itself asks on the spot, and puts what a sub-thread does', () => {
    steps([
      [[card(1, 5)], [], []],
      [[card(1, 5), ask(2)], ['confirm'], ['action:2']],
    ]);
    const below = confirmation(3, { source: 'session_request', threadId: 2, thread: { id: 2, title: 'Sub', parent: { id: 1, title: 'Thread one' } } });
    expect(offerOf(list([below]), 1, []).put).toEqual(['session_request:3']);
  });

  it('counts what the thread and its sub-threads ask, and nothing else', () => {
    const items = [
      confirmation(2, { threadId: 2, thread: { id: 2, title: 'Sub', parent: { id: 1, title: 'Thread one' } } }),
      confirmation(3, { threadId: 9, thread: null }),
    ];
    expect(offerOf(list(items), 1, []).put).toEqual(['action:2']);
  });

  it('keeps what the list cannot tell has left', () => {
    expect(offerOf(list([], { unavailable: ['action'] }), 1, ['action:1']).kept).toEqual(['action:1']);
    expect(offerOf(list([], { total: 501 }), 1, ['run_step:4']).kept).toEqual(['run_step:4']);
  });

  it('is kept for the threads looked at last', () => {
    for (let id = 1; id <= KEPT_THREADS + 1; id += 1) writeOffered(id, [`action:${id}`]);
    expect(readOffered(KEPT_THREADS + 1)).toEqual([`action:${KEPT_THREADS + 1}`]);
    expect(readOffered(1)).toEqual([]);
  });
});
