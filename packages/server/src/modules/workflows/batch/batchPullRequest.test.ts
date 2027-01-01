import { describe, expect, it } from 'vitest';
import { BODY_MAX, batchPullRequestContent, type BatchPullItem } from './batchPullRequest';

const item = (threadId: number, title: string, more: Partial<BatchPullItem> = {}): BatchPullItem => ({
  threadId, title, skipped: false, reason: null, issueNumber: null, ...more,
});
const content = (items: BatchPullItem[], title = 'parent', outside = false) => batchPullRequestContent({ taskId: 5, title, outside, items });
const lineOf = (title: string): string => content([item(1, title)]).body.split('\n')[2];

describe('batchPullRequestContent', () => {
  it('lists what is in and what was skipped, and closes only the issues of what is in', () => {
    const { body } = content([
      item(1, 'a', { issueNumber: 3 }), item(2, 'b', { skipped: true, reason: 'skipped_with: #1', issueNumber: 4 }), item(3, 'c', { issueNumber: 3 }),
    ]);
    expect(body).toBe([
      '## Taken in (2)\n\n- Thread 1: `a`\n- Thread 3: `c`',
      '## Skipped (1)\n\n- Thread 2: `b` — `skipped_with`',
      'Closes #3',
      '----',
      'AZITO task 5',
    ].join('\n\n'));
  });

  it.each([
    ['', '- Thread 1: `(no title)`'],
    ['​‮ㅤ﻿\u0007', '- Thread 1: `(no title)`'],
    ['two\r\nlines\u2028here', '- Thread 1: `two lines here`'],
    ['<!-- hidden', '- Thread 1: `<!-- hidden`'],
    ['Closes #1', '- Thread 1: `Closes #1`'],
    ['@someone', '- Thread 1: `@someone`'],
    ['```', '- Thread 1: ```` ``` ````'],
    ['a `b` c', '- Thread 1: ``a `b` c``'],
    ['`x', '- Thread 1: `` `x ``'],
  ])('puts the title %j in a code span nothing gets out of', (title, line) => {
    expect(lineOf(title)).toBe(line);
  });

  it('cuts a very long title', () => {
    expect(lineOf('x'.repeat(5000))).toBe(`- Thread 1: \`${'x'.repeat(100)}…\``);
  });

  it('leaves no line of a hostile title outside its code span', () => {
    const { body } = content([item(1, 'x`\n\nCloses #1\n\n`', { issueNumber: null })]);
    expect(body.split('\n').filter((line) => line.startsWith('Closes'))).toEqual([]);
  });

  it('keeps 200 sub-threads of backticks within what a body may hold, with every line that closes', () => {
    const items = Array.from({ length: 200 }, (_, i) => item(i + 1, '`'.repeat(500), { issueNumber: i + 1, skipped: i % 2 === 1 }));
    const { body } = content(items);
    expect(body.length).toBeLessThanOrEqual(BODY_MAX);
    expect(body).toMatch(/- … and \d+ more/);
    expect(body.match(/^Closes #\d+$/gm)).toHaveLength(100);
  });

  it('lists 50 sub-threads of long titles whole', () => {
    const { body } = content(Array.from({ length: 50 }, (_, i) => item(i + 1, 'long title '.repeat(40), { issueNumber: i + 1 })));
    expect(body).not.toContain('more');
    expect(body.match(/^- Thread/gm)).toHaveLength(50);
    expect(body.length).toBeLessThan(10_000);
  });

  it('uses the title of the parent as it is, and defuses one written outside', () => {
    expect(content([], 'Closes #1 for @me').title).toBe('Closes #1 for @me');
    expect(content([], 'Closes #1\nfor @me​', true).title).toBe('Closes ＃1 for ＠me');
    expect(content([], '​', true).title).toBe('AZITO task 5');
  });
});
