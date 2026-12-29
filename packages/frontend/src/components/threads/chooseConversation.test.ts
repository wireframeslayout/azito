import { describe, expect, it } from 'vitest';
import { chooseConversation } from './chooseConversation';
import type { ThreadConversation } from './threadTypes';

const chat = (id: number, updatedAt: string, archived = false): ThreadConversation => ({
  id, number: id, title: null, projectId: 1, activity: 'idle', archivedAt: archived ? updatedAt : null, updatedAt,
});
const list = [chat(1, '2026-01-01 00:00:00'), chat(2, '2026-01-03 00:00:00'), chat(3, '2026-01-02 00:00:00'), chat(4, '2026-01-04 00:00:00', true)];
const open = { archivedAt: null, conversationList: list, mainSessionId: 1 };

describe('the conversation a thread opens with', () => {
  it('is the remembered one, also when archived', () => {
    expect(chooseConversation(open, 3)).toBe(3);
    expect(chooseConversation(open, 4)).toBe(4);
  });

  it('is else the main one, when that is open', () => {
    expect(chooseConversation(open)).toBe(1);
  });

  it('is else the open one updated last', () => {
    expect(chooseConversation({ ...open, mainSessionId: 4 })).toBe(2);
    expect(chooseConversation({ ...open, mainSessionId: null })).toBe(2);
  });

  it('is none without an open one', () => {
    expect(chooseConversation({ ...open, conversationList: [] })).toBeNull();
    expect(chooseConversation({ ...open, conversationList: [list[3]], mainSessionId: 4 })).toBeNull();
  });

  it('is in an archived thread its main one, else the one updated last', () => {
    const conversationList = [chat(1, '2026-01-01 00:00:00', true), chat(2, '2026-01-02 00:00:00', true)];
    expect(chooseConversation({ archivedAt: 'x', conversationList, mainSessionId: 1 })).toBe(1);
    expect(chooseConversation({ archivedAt: 'x', conversationList, mainSessionId: null })).toBe(2);
  });

  it('is not one of another thread', () => {
    expect(chooseConversation(open, 99)).toBe(1);
  });
});
