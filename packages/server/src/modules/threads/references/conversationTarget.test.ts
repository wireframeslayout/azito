import { describe, expect, it } from 'vitest';
import { conversationReferenceBody } from './conversationTarget';
import { ThreadReferenceError } from './ThreadReference';

const place = { projectId: 3, serverName: 'local', platform: 'linux' as const };
const file = (platform: 'linux' | 'win32', target: string) =>
  (conversationReferenceBody({ kind: 'file', target }, { ...place, platform }) as { target: { path: string } }).target.path;
const storage = (target: string) => conversationReferenceBody({ kind: 'storage', target }, place);

describe('conversationReferenceBody', () => {
  it('puts a storage path into the storage of the conversation\'s project', () => {
    const body = { kind: 'storage', target: { projectId: 3, key: 'projects/3/plans/a.md' }, title: undefined };
    expect(storage('plans/a.md')).toEqual(body);
    expect(storage('projects/3/plans/a.md')).toEqual(body);
  });

  it.each(['projects/4/a.md', '/a.md', 'a/../b', 'folder/', '', 'a\u202etxt.exe', 'a\nb.md'])('refuses the storage path %j', (target) => {
    expect(() => storage(target)).toThrow(ThreadReferenceError);
  });

  it('records a file path as the server\'s OS writes it, without `..`', () => {
    expect(file('linux', '/w/a/../b//c.ts')).toBe('/w/b/c.ts');
    expect(file('win32', 'C:/w/a/..\\b.ts')).toBe('C:\\w\\b.ts');
    expect(file('linux', 'w/../a')).toBe('w/../a');
  });

  it.each(['/w/a\0', '/w/a\nb', '/w/\u001b[31m', '/w/\u202etxt.exe'])('refuses the file path %j', (target) => {
    expect(() => file('linux', target)).toThrow(ThreadReferenceError);
  });
});
