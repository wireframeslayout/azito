import { describe, expect, it } from 'vitest';
import { appendPaths, insertAtSelection } from './windowAttachment';

describe('insertAtSelection', () => {
  it('inserts into empty text without spaces', () => {
    expect(insertAtSelection('', 0, 0, '/tmp/a.png')).toEqual({ text: '/tmp/a.png', caret: 10 });
  });

  it('adds a space before a path that follows a word and after one that precedes a word', () => {
    expect(insertAtSelection('see', 3, 3, '/p')).toEqual({ text: 'see /p', caret: 6 });
    expect(insertAtSelection('ab', 1, 1, '/p')).toEqual({ text: 'a /p b', caret: 5 });
  });

  it('adds no space next to whitespace or a line break', () => {
    expect(insertAtSelection('see\n', 4, 4, '/p')).toEqual({ text: 'see\n/p', caret: 6 });
    expect(insertAtSelection('look at  this', 8, 8, '/p')).toEqual({ text: 'look at /p this', caret: 10 });
  });

  it('replaces the selection', () => {
    expect(insertAtSelection('x SEL y', 2, 5, '/p')).toEqual({ text: 'x /p y', caret: 4 });
  });

  it('separates paths inserted one after another', () => {
    const first = insertAtSelection('', 0, 0, '/a');
    const second = insertAtSelection(first.text, first.caret, first.caret, '/b');
    expect(second.text).toBe('/a /b');
  });
});

describe('appendPaths', () => {
  it('adds each path after the text, one word apart', () => {
    expect(appendPaths('', ['/a', '/b'])).toBe('/a /b');
    expect(appendPaths('see', ['/a'])).toBe('see /a');
    expect(appendPaths('see\n', ['/a'])).toBe('see\n/a');
    expect(appendPaths('x', [])).toBe('x');
  });
});
