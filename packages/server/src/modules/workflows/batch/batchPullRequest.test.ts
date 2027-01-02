import { describe, expect, it } from 'vitest';
import { BODY_MAX, batchPullRequestContent, isAsTheHubWroteIt, type BatchPullItem } from './batchPullRequest';

const item = (threadId: number, title: string, more: Partial<BatchPullItem> = {}): BatchPullItem => ({
  threadId, title, skipped: false, reason: null, issueNumber: null, leftFiles: 0, ...more,
});
const content = (items: BatchPullItem[], title = 'parent', outside = false) => batchPullRequestContent({ taskId: 5, title, outside, items });
const lineOf = (title: string): string => content([item(1, title)]).body.split('\n')[2];
/** The body without the mark of the hub. */
const written = (body: string): string => body.slice(0, body.lastIndexOf('\n\n<!-- azito-batch: '));

describe('batchPullRequestContent', () => {
  it('lists what is in and what was skipped, and closes only the issues of what is in', () => {
    const { body } = content([
      item(1, 'a', { issueNumber: 3 }), item(2, 'b', { skipped: true, reason: 'skipped_with: #1', issueNumber: 4 }), item(3, 'c', { issueNumber: 3 }),
    ]);
    expect(written(body)).toBe([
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

  it('uses the title of the parent as it is', () => {
    expect(content([], 'Closes #1 for @me').title).toBe('Closes #1 for @me');
  });

  it.each(['Closes #1 for @me', 'GH-1 https://github.com/o/r/issues/1', 'x`\nCloses #1\n`'])(
    'keeps the title %j, written outside, out of the PR title and in a code span of the body', (title) => {
      const made = content([], title, true);
      expect(made.title).toBe('AZITO task 5');
      const [first] = made.body.split('\n');
      expect(first.startsWith('From the thread: `')).toBe(true);
      expect(made.body.split('\n').filter((line) => /^(Closes|GH-|https?:)/.test(line))).toEqual([]);
    },
  );

  it('knows a body it wrote from one that has been edited', () => {
    const { body } = content([item(1, 'a', { issueNumber: 2 })]);
    expect(isAsTheHubWroteIt(body)).toBe(true);
    expect(isAsTheHubWroteIt(`${body.replaceAll('\n', '\r\n')}\r\n`)).toBe(true);
    expect(isAsTheHubWroteIt(body.replace('Closes #2', 'Closes #3'))).toBe(false);
    expect(isAsTheHubWroteIt(`${body}\nA note of mine.`)).toBe(false);
    expect(isAsTheHubWroteIt('A body an agent wrote.')).toBe(false);
  });
});
