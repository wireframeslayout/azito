import { describe, expect, it, vi } from 'vitest';
import { threadDeletion } from './threadDeletion';

function setup(parentId: number | null) {
  let there = true;
  const emit = vi.fn();
  const deletion = threadDeletion(
    { deleteThread: async (_id, _running, _actor, remove) => remove() },
    { find: () => (there ? { parentId } as never : null) },
    { emit },
  );
  const run = (removes: boolean) => deletion(7, undefined, { class: 'operator' }, async () => { there = !removes; });
  return { emit, run };
}

describe('deletion of a thread', () => {
  it('says of the parent that a sub-thread is gone', async () => {
    const { emit, run } = setup(3);
    expect(await run(true)).toBeNull();
    expect(emit).toHaveBeenCalledWith({ type: 'thread:updated', payload: { threadId: 3 } });
  });

  it('says nothing where the thread stayed, or had no parent', async () => {
    const stayed = setup(3);
    await stayed.run(false);
    const top = setup(null);
    await top.run(true);
    expect(stayed.emit).not.toHaveBeenCalled();
    expect(top.emit).not.toHaveBeenCalled();
  });
});
