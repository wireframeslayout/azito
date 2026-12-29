import { describe, expect, it } from 'vitest';
import { conversationReferenceBody } from './conversationTarget';
import { ThreadReferenceError } from './ThreadReference';

const place = { projectId: 3, serverName: 'local' };
const storage = (target: string) => conversationReferenceBody({ kind: 'storage', target }, place);

describe('conversationReferenceBody', () => {
  it('puts a storage path into the storage of the conversation\'s project', () => {
    const body = { kind: 'storage', target: { projectId: 3, key: 'projects/3/plans/a.md' }, title: undefined };
    expect(storage('plans/a.md')).toEqual(body);
    expect(storage('projects/3/plans/a.md')).toEqual(body);
  });

  it.each(['projects/4/a.md', '/a.md', 'a/../b', 'folder/', ''])('refuses the storage path %j', (target) => {
    expect(() => storage(target)).toThrow(ThreadReferenceError);
  });
});
