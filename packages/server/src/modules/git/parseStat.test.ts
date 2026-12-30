import { describe, expect, it } from 'vitest';
import { parseNumstat, parseStatus } from './parseStat';

describe('parseNumstat (-z)', () => {
  it('sums entries, counting a binary file with no lines and a rename once', () => {
    const output = '2\t1\ta.txt\0-\t-\timage.png\0' + '0\t0\t\0old name\0new name\0';
    expect(parseNumstat(output)).toEqual({ files: 3, additions: 2, deletions: 1, binary: ['image.png'] });
  });

  it('takes a name with a newline or a tab as one file', () => {
    expect(parseNumstat('1\t0\ta\nb\tc\0')).toEqual({ files: 1, additions: 1, deletions: 0, binary: [] });
  });

  it('counts nothing in an empty output and refuses another form', () => {
    expect(parseNumstat('')).toEqual({ files: 0, additions: 0, deletions: 0, binary: [] });
    expect(() => parseNumstat('warning: something\0')).toThrow();
  });
});

describe('parseStatus (porcelain -z)', () => {
  it('counts the ?? entries, not a rename\'s old path or a nested repository, and names both sides of a rename', () => {
    const output = '?? new\nfile\0 M a\0R  renamed\0?? looks untracked\0?? .worktrees/g2-1/\0?? b\0';
    const { untracked, changed } = parseStatus(output);
    expect(untracked).toBe(2);
    expect([...changed]).toEqual(['a', 'renamed', '?? looks untracked']);
  });
});
