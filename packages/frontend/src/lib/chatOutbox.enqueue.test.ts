// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectOutbox, enqueue, outgoingOf, resetOutbox } from './chatOutbox';

afterEach(() => { localStorage.clear(); resetOutbox(); });

describe('a message kept under an ID that is there already', () => {
  it('is kept and sent once', async () => {
    expect([enqueue(1, 'go', 'a'), enqueue(1, 'go', 'a')]).toEqual([true, true]);
    const post = vi.fn(async () => ({ accepted: true as const }));
    await connectOutbox(1, { post, refused: () => {} });
    expect(post).toHaveBeenCalledTimes(1);
    expect(outgoingOf(1)).toHaveLength(1);
  });

  it('ends its sending also when two tabs kept it at once', async () => {
    enqueue(1, 'go', 'a');
    const [key] = Object.keys(localStorage);
    const later = '2999-01-01T00:00:00.000Z';
    localStorage.setItem(`azito:chat-outbox:1:${later}:a`, localStorage.getItem(key)!.replace(/"at":"[^"]*"/, `"at":"${later}"`));
    let posts = 0;
    // A loop over the second one would not end by itself.
    await connectOutbox(1, { post: async () => ((posts += 1) > 3 ? { unknown: 'again and again' } : { accepted: true }), refused: () => {} });
    expect(posts).toBe(1);
    expect(outgoingOf(1).every((message) => message.accepted)).toBe(true);
  });
});
