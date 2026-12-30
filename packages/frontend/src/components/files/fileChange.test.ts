import { describe, expect, it } from 'vitest';
import { changeOf } from './fileChange';

describe('what a change in a list does to a file', () => {
  it('follows a renamed or deleted file, and leaves every other one', () => {
    expect(changeOf('/w/a.ts', { from: '/w/a.ts', to: '/w/b.ts', isFolder: false })).toEqual({ removed: false, path: '/w/b.ts' });
    expect(changeOf('/w/a.ts', { from: '/w/a.ts', to: null, isFolder: false })).toEqual({ removed: true });
    expect(changeOf('/w/a.ts.bak', { from: '/w/a.ts', to: null, isFolder: false })).toBeNull();
  });

  it('follows the folder a file is in, on a server of either kind and in the storage', () => {
    expect(changeOf('/w/src/a.ts', { from: '/w/src', to: '/w/lib', isFolder: true })).toEqual({ removed: false, path: '/w/lib/a.ts' });
    expect(changeOf('C:\\w\\src\\a.ts', { from: 'C:\\w\\src', to: 'C:\\w\\lib', isFolder: true })).toEqual({ removed: false, path: 'C:\\w\\lib\\a.ts' });
    expect(changeOf('docs/a.md', { from: 'docs/', to: 'old/docs/', isFolder: true })).toEqual({ removed: false, path: 'old/docs/a.md' });
    expect(changeOf('docs/a.md', { from: 'docs/', to: null, isFolder: true })).toEqual({ removed: true });
    expect(changeOf('/w/src-old/a.ts', { from: '/w/src', to: null, isFolder: true })).toBeNull();
  });
});
