import { describe, expect, it } from 'vitest';
import { keepRow, moveRow } from './rowFocus';

describe('moving', () => {
  it.each<[string, 1 | -1, string]>([['b', 1, 'c'], ['b', -1, 'a'], ['a', -1, 'a'], ['c', 1, 'c']])('from %s by %i is %s', (from, step, to) => {
    expect(moveRow(['a', 'b', 'c'], from, step)).toBe(to);
  });
});

describe('after the rows changed', () => {
  const before = ['a', 'b', 'c', 'd'];
  it.each<[string, string[], string | null, string | null]>([
    ['a row above is gone: the same row', ['b', 'c', 'd'], 'c', 'c'],
    ['the row is gone: the next one', ['a', 'c', 'd'], 'b', 'c'],
    ['the rows from it on are gone: the one before', ['a', 'b'], 'c', 'b'],
    ['there was none: the first', ['a', 'b'], null, 'a'],
    ['all are gone: none', [], 'b', null],
  ])('%s', (_name, order, current, expected) => {
    expect(keepRow(before, order, current)).toBe(expected);
  });
});
