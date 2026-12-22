import { describe, expect, it } from 'vitest';
import { itemsFromFolderInput } from './storageDrop';
import { arrangeEntries, moveBlock, parentPath, untakenName } from './storageList';

const file = (path: string) => ({ name: path.split('/').pop()!, path, type: 'file' as const });
const folder = (path: string) => ({ name: path.slice(0, -1).split('/').pop()!, path, type: 'directory' as const });

describe('storage list rules', () => {
  it('finds the folder an entry is in', () => {
    expect(['a.txt', 'x/a.txt', 'x/', 'x/y/'].map(parentPath)).toEqual(['', 'x/', '', 'x/']);
  });
  it('blocks a move into itself, under itself, or to the same place', () => {
    expect(moveBlock([folder('x/')], 'x/')).toBe('inside');
    expect(moveBlock([folder('x/')], 'x/y/')).toBe('inside');
    expect(moveBlock([folder('x/')], 'xy/')).toBeNull();
    expect(moveBlock([file('x/a'), file('x/b')], 'x/')).toBe('same');
    expect(moveBlock([file('x/a')], '')).toBeNull();
  });
  it('keeps folders first and filters without regard to case', () => {
    expect(arrangeEntries([file('B.txt'), folder('z/'), file('a.txt')], '', { key: 'name', direction: 'desc' }).map((entry) => entry.name)).toEqual(['z', 'B.txt', 'a.txt']);
    expect(arrangeEntries([file('B.txt'), file('a.txt')], 'b', { key: 'name', direction: 'asc' })).toHaveLength(1);
  });
  it('finds a free name', () => {
    expect(untakenName('無題', '.md', [])).toBe('無題.md');
    expect(untakenName('無題', '.md', ['無題.md', '無題 2.md'])).toBe('無題 3.md');
  });
  it('turns a chosen folder into its folders and files', () => {
    const at = (path: string) => Object.defineProperty(new File([''], path.split('/').pop()!), 'webkitRelativePath', { value: path });
    expect(itemsFromFolderInput([at('top/sub/a.txt'), at('top/b.txt')]).map((item) => `${item.type}:${item.path}`)).toEqual(['directory:top/', 'directory:top/sub/', 'file:top/sub/a.txt', 'file:top/b.txt']);
  });
});
