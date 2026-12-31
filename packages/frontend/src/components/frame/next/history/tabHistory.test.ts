// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { stepFor, type View } from './tabHistory';

const view = (shown: number[], { all = [1, 2, 3], panes = 1 } = {}): View => new Map([['upper', { shown, all: new Set(all), panes }]]);

describe('what a change does to the history', () => {
  it.each([
    ['adds an entry for a tab chosen', view([1]), view([2]), [1], 'push'],
    ['adds one for a tab opened', view([1], { all: [1] }), view([2], { all: [1, 2] }), [1], 'push'],
    ['writes over the entry where a tab was closed', view([1]), view([2], { all: [2, 3] }), [1], 'replace'],
    ['writes over it where the panes changed', view([1]), view([2, 1], { panes: 2 }), [1], 'replace'],
    ['writes over it where only the pane last touched changed', view([1, 2], { panes: 2 }), view([2, 1], { panes: 2 }), [1, 2], 'replace'],
    ['writes over it for the first tab of an empty screen', view([], { all: [] }), view([1], { all: [1] }), [], 'replace'],
    ['fills an entry that holds nothing', view([1]), view([2]), null, 'replace'],
    ['leaves an entry that says it already', view([1]), view([1]), [1], 'none'],
  ] as const)('%s', (_, prev, next, recorded, step) => {
    expect(stepFor(prev, next, recorded && [...recorded])).toBe(step);
  });
});
