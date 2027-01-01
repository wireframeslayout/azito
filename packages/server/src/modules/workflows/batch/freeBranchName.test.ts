import { describe, expect, it } from 'vitest';
import { freeBranchName } from './batchWorkspace';

const BRANCH = 'task/g2-17-test';

describe('the name a held branch is moved to', () => {
  it('is one level, outside what an attempt’s branches are looked for by', () => {
    expect(freeBranchName(BRANCH, [BRANCH, 'main'])).toBe('saved-g2-17-test');
  });

  it('is not stopped by branches named like folders', () => {
    // Under either of these git could make no branch deeper down.
    for (const folder of ['saved', 'saved/task', 'task']) expect(freeBranchName(BRANCH, [BRANCH, folder])).toBe('saved-g2-17-test');
  });

  it('is numbered past the names that are taken, also by a branch under it', () => {
    expect(freeBranchName(BRANCH, ['saved-g2-17-test', 'saved-g2-17-test-2/old'])).toBe('saved-g2-17-test-3');
  });

  it('gives up where dozens are taken', () => {
    const taken = ['saved-g2-17-test', ...Array.from({ length: 60 }, (_, index) => `saved-g2-17-test-${index + 2}`)];
    expect(freeBranchName(BRANCH, taken)).toBeNull();
    expect(freeBranchName(BRANCH, taken.slice(0, 40))).toBe('saved-g2-17-test-41');
  });
});
