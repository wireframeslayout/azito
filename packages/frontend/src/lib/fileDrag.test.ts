import { describe, expect, it } from 'vitest';
import { isFileDrag } from './fileDrag';

describe('isFileDrag', () => {
  it('takes a drag of files and leaves a tab drag alone', () => {
    expect(isFileDrag({ types: ['Files'] })).toBe(true);
    expect(isFileDrag({ types: ['Files', 'application/x-azito-tab'] })).toBe(false);
    expect(isFileDrag({ types: ['text/plain'] })).toBe(false);
  });
});
