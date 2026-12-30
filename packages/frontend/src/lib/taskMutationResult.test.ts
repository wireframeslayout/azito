import { describe, it, expect } from 'vitest';
import { conversationLines, taskMutationFailure } from './taskMutationResult';

describe('taskMutationFailure', () => {
  it('is null for a 2xx answer', () => {
    expect(taskMutationFailure(200, { ok: true })).toBeNull();
  });

  it('recognises the mux daemon being down (503 mux_driver_unavailable)', () => {
    expect(taskMutationFailure(503, { error: 'mux_driver_unavailable', kind: 'misao', reason: 'daemon_unreachable' })).toEqual({ kind: 'mux_driver_unavailable' });
  });

  it('reports other non-2xx answers with the server message, or the status', () => {
    expect(taskMutationFailure(409, { error: 'conflict' })).toEqual({ kind: 'error', message: 'conflict' });
    expect(taskMutationFailure(500, null)).toEqual({ kind: 'error', message: 'HTTP 500' });
  });
});

describe('conversations of a task being archived', () => {
  const conversations = [
    { number: 3, title: 'chat', running: ['responding' as const, 'scheduled' as const] },
    { number: 4, title: null, running: ['background' as const] },
  ];

  it('tells what is at work apart from other refusals, and an archive that left conversations', () => {
    expect(taskMutationFailure(409, { error: 'at work', code: 'conversations_active', conversations })).toEqual({ kind: 'conversations_active', conversations });
    expect(taskMutationFailure(409, { error: 'left', code: 'conversations_left' })).toEqual({ kind: 'conversations_left', message: 'left' });
    expect(taskMutationFailure(409, { error: 'gone', code: 'worktree_unverifiable' })).toEqual({ kind: 'worktree_unverifiable', message: 'gone' });
  });

  it('lists each with its number, name and what it does', () => {
    expect(conversationLines(conversations, (key) => key.split('.').at(-1)!)).toBe('W-3 chat — responding / scheduled\nW-4 — background');
  });
});
