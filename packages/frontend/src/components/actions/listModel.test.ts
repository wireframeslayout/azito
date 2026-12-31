// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { nextKey } from './listModel';

describe('the item to go on to', () => {
  const order = ['a', 'b', 'c', 'd'];

  it('is the next one that waits, from the top again', () => {
    expect(nextKey(order, 'b', new Set(['a', 'd']))).toBe('d');
    expect(nextKey(order, 'd', new Set(['a', 'c']))).toBe('a');
  });

  it('is none where nothing else waits', () => {
    expect(nextKey(order, 'b', new Set(['b']))).toBeNull();
    expect(nextKey(order, 'b', new Set())).toBeNull();
  });

  it('is the first that waits where the order does not know the one that is gone', () => {
    expect(nextKey(order, 'x', new Set(['c', 'b']))).toBe('b');
  });
});
