import { describe, expect, it } from 'vitest';
import { lineDiff, wholeEndingChange } from './lineDiff';

describe('lineDiff', () => {
  it('shows unchanged, removed and added lines', () => {
    expect(lineDiff('a\nb', 'a\nc')).toEqual([{ kind: 'same', text: 'a' }, { kind: 'removed', text: 'b' }, { kind: 'added', text: 'c' }]);
  });
  it('keeps the unchanged head and tail around a change in the middle', () => {
    expect(lineDiff('a\nb\nc\nd', 'a\nx\nc\nd')).toEqual([
      { kind: 'same', text: 'a' }, { kind: 'removed', text: 'b' }, { kind: 'added', text: 'x' }, { kind: 'same', text: 'c' }, { kind: 'same', text: 'd' },
    ]);
  });
  it('compares a large file with a small change', () => {
    const lines = Array.from({ length: 10_000 }, (_, index) => `line ${index}`);
    const edited = [...lines];
    edited[5_000] = 'changed';
    const result = lineDiff(lines.join('\n'), edited.join('\n'));
    expect(result?.filter((line) => line.kind !== 'same')).toEqual([{ kind: 'removed', text: 'line 5000' }, { kind: 'added', text: 'changed' }]);
    expect(result).toHaveLength(10_001);
  });
  it('stops before the line and calculation limits', () => {
    expect(lineDiff('x\n'.repeat(20_000), '')).toBeNull();
    expect(lineDiff('x\n'.repeat(1_001), 'y\n'.repeat(1_001))).toBeNull();
  });
});

describe('lineDiff and line endings', () => {
  it('matches lines by their text and marks those whose ending differs', () => {
    expect(lineDiff('a\r\nb\nc', 'a\nb\nc')).toEqual([{ kind: 'eol', text: 'a', before: '\r\n', after: '\n' }, { kind: 'same', text: 'b' }, { kind: 'same', text: 'c' }]);
  });
  it('does not run out of budget when only the endings differ', () => {
    const lines = Array.from({ length: 5_000 }, (_, index) => `line ${index}`);
    expect(lineDiff(lines.join('\r\n'), lines.join('\n'))).toHaveLength(5_000);
  });
  it('leaves a missing final ending as the empty line it shows', () => {
    expect(lineDiff('a\nb', 'a\nb\n')).toEqual([{ kind: 'same', text: 'a' }, { kind: 'same', text: 'b' }, { kind: 'added', text: '' }]);
  });
  it('tells a change of every line\'s ending, and nothing less', () => {
    expect(wholeEndingChange('a\r\nb\r\n', 'a\nx\n')).toEqual({ before: '\r\n', after: '\n' });
    expect(wholeEndingChange('a\r\nb\n', 'a\nb\n')).toBeNull();
    expect(wholeEndingChange('a\nb', 'a\nc')).toBeNull();
    expect(wholeEndingChange('a', 'a\r\n')).toBeNull();
  });
});
