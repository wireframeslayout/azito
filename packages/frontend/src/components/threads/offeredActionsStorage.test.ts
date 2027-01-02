// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { confirmation } from '../actions/testing';
import type { WaitingRead } from '../actions/actionTypes';
import { offerOf, readOffered, writeOffered } from './offeredActionsStorage';
import { KEPT_THREADS } from './threadTabsStorage';

const list = (items: ReturnType<typeof confirmation>[], over: Partial<WaitingRead> = {}): WaitingRead => (
  { items, held: [], unavailable: [], total: items.length, receivedAt: 0, ...over }
);

describe('what a thread has not offered yet', () => {
  it('names the kinds with something new, of the thread and its sub-threads', () => {
    const items = [
      confirmation(1, { kind: 'todo', choices: [] }),
      confirmation(2, { threadId: 2, thread: { id: 2, title: 'Sub', parent: { id: 1, title: 'Thread one' } } }),
      confirmation(3, { threadId: 9, thread: null }),
    ];
    expect(offerOf(list(items), 1, [])).toEqual({ lists: ['confirm', 'todo'], seen: ['action:1', 'action:2'] });
    expect(offerOf(list(items), 1, ['action:1', 'action:2']).lists).toEqual([]);
  });

  it('forgets what left, so that it is new again, but not what the list cannot tell of', () => {
    expect(offerOf(list([]), 1, ['action:1']).seen).toEqual([]);
    expect(offerOf(list([], { unavailable: ['action'] }), 1, ['action:1']).seen).toEqual(['action:1']);
    expect(offerOf(list([], { total: 501 }), 1, ['run_step:4']).seen).toEqual(['run_step:4']);
  });

  it('is kept for the threads looked at last', () => {
    for (let id = 1; id <= KEPT_THREADS + 1; id += 1) writeOffered(id, [`action:${id}`]);
    expect(readOffered(KEPT_THREADS + 1)).toEqual([`action:${KEPT_THREADS + 1}`]);
    expect(readOffered(1)).toEqual([]);
  });
});
