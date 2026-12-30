import type { ThreadActivityEvent } from '@azito/contract';
import { describe, expect, it } from 'vitest';
import { appendOlder, mergeHistory } from './mergeHistory';

const event = (n: number): ThreadActivityEvent => ({
  id: `thread_archived:${n}`, at: `2027-01-01T00:${String(n).padStart(2, '0')}:00.000Z`, kind: 'thread_archived', title: `e${n}`,
});
const events = (...numbers: number[]) => numbers.map(event);
const ids = (history: { events: ThreadActivityEvent[] }) => history.events.map((e) => Number(e.id.split(':')[1]));

describe('mergeHistory', () => {
  it('takes the first page as it is', () => {
    expect(mergeHistory(null, { events: events(2, 1), next: null })).toEqual({ events: events(2, 1), next: null });
  });

  it('puts what is new in front, without repeats, and keeps the older pages and their cursor', () => {
    const held = { events: events(5, 4, 3, 2), next: 'older' };
    const merged = mergeHistory(held, { events: events(6, 5, 4), next: 'page' });
    expect(ids(merged)).toEqual([6, 5, 4, 3, 2]);
    expect(merged.next).toBe('older');
  });

  it('drops what the newest page no longer has within its time', () => {
    expect(ids(mergeHistory({ events: events(5, 4, 3, 2), next: 'older' }, { events: events(5, 3), next: 'page' }))).toEqual([5, 3, 2]);
  });

  it('starts over when more than a page happened in between', () => {
    const merged = mergeHistory({ events: events(3, 2), next: 'older' }, { events: events(9, 8), next: 'page' });
    expect(merged).toEqual({ events: events(9, 8), next: 'page' });
  });

  it('takes a page that is the whole history as it is', () => {
    expect(mergeHistory({ events: events(3, 2), next: 'older' }, { events: events(3), next: null })).toEqual({ events: events(3), next: null });
  });

  it('adds an older page once', () => {
    const merged = appendOlder({ events: events(5, 4), next: 'a' }, { events: events(4, 3), next: null });
    expect(ids(merged)).toEqual([5, 4, 3]);
    expect(merged.next).toBeNull();
  });
});
