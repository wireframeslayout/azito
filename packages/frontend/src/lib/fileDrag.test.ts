import { describe, expect, it } from 'vitest';
import { isFileDrag, isStorageDrag, STORAGE_DRAG_TYPE } from './fileDrag';

describe('isFileDrag', () => {
  it('takes a drag of files and leaves a tab drag alone', () => {
    expect(isFileDrag({ types: ['Files'] })).toBe(true);
    expect(isFileDrag({ types: ['Files', 'application/x-azito-tab'] })).toBe(false);
    expect(isFileDrag({ types: ['text/plain'] })).toBe(false);
  });
});

describe('isStorageDrag', () => {
  it('tells storage entries from files and tabs', () => {
    expect(isStorageDrag({ types: [STORAGE_DRAG_TYPE] })).toBe(true);
    expect(isStorageDrag({ types: ['Files'] })).toBe(false);
    expect(isStorageDrag({ types: ['application/x-azito-tab'] })).toBe(false);
    expect(isFileDrag({ types: ['Files', STORAGE_DRAG_TYPE] })).toBe(false);
  });
});
