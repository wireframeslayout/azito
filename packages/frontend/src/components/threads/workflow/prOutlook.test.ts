import { describe, expect, it } from 'vitest';
import { prOutlook } from './prOutlook';

type Shown = Parameters<typeof prOutlook>[0];

const shown = (codes: Shown['notices'][number]['code'][], skipPr = false): Shown => (
  { target: { skipPr } as Shown['target'], notices: codes.map((code) => ({ code, stepId: 'push' })) }
);

describe('what is said of the PR before a start', () => {
  it.each([
    ['the hub opens it', shown(['pr_by_hub']), true, 'made'],
    ['the remote cannot be judged', shown(['pr_uncertain', 'pr_by_agent']), true, 'maybe'],
    ['origin is a folder', shown(['pr_not_possible']), true, 'no'],
    ['there is no origin', shown(['push_no_remote']), true, 'no'],
    ['none is to be made', shown([], true), true, 'no'],
    ['no step pushes', shown([]), false, 'no'],
  ] as const)('where %s', (_what, preview, pushes, said) => {
    expect(prOutlook(preview, pushes)).toBe(said);
  });
});
