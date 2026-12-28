import { describe, expect, it } from 'vitest';
import type { ChatSession } from '../components/chat/sessionTypes';
import type { ProjectListItem, Window } from '../pages/workspace/types';
import { buildDirectory, findByNumber, suggestConversations } from './conversationDirectory';

const window = (id: number, extra: Partial<Window> = {}): Window => ({
  id, ownerType: 'project', serverName: 'server-01', tmuxTarget: `main:${id}`, label: `window ${id}`, labelSource: 'user', isPrimary: false, windowType: 'agent', ...extra,
});
const chat = (id: number, number: number, extra: Partial<ChatSession> = {}) => ({
  id, number, projectId: 1, serverName: 'server-02', title: `chat ${number}`, activity: 'idle', owner: 'chat', windowId: null, updatedAt: '2026-01-02 00:00:00', ...extra,
}) as ChatSession;
const projects: ProjectListItem[] = [
  { id: 1, name: 'stock', windows: [window(10), window(11, { sleeping: true }), window(12)] },
  { id: 2, name: 'shop', windows: [window(20, { label: 'window 10' })] },
];

const directory = (chats: ChatSession[] = [], working: number[] = [], recent: Record<number, number> = {}) => buildDirectory({
  projects, tasks: [], chats, untitled: (n) => `Chat W-${n}`, isWindowWorking: (w) => working.includes(w.id), windowRecent: (w) => recent[w.id] ?? 0,
});
const offered = (entries: ReturnType<typeof directory>, query: string, sender = { sessionId: 1 }) =>
  suggestConversations(entries, query, sender, 8).map((e) => e.number);

describe('the directory of chats and windows', () => {
  it('says the state of each, looking at the window of a chat in the CLI', () => {
    const entries = directory([chat(1, 30, { activity: 'waiting' }), chat(2, 31, { activity: 'background' }), chat(3, 32, { owner: 'cli', windowId: 12 })], [10, 12]);
    expect([10, 11, 30, 31, 32].map((n) => findByNumber(entries, n)!.state)).toEqual(['responding', 'sleeping', 'responding', 'idle', 'responding']);
  });

  it('gives the chat for the number of its CLI window, and does not offer that window', () => {
    const entries = directory([chat(3, 32, { owner: 'cli', windowId: 12 })]);
    expect(findByNumber(entries, 12)).toMatchObject({ kind: 'chat', number: 32 });
    expect(offered(entries, '')).not.toContain(12);
    expect(findByNumber(entries, 99)).toBeNull();
  });

  it('offers the sender\'s project first, then the latest used, without the sender', () => {
    const entries = directory([chat(1, 30), chat(2, 31, { title: null })], [], { 11: Date.parse('2026-01-03T00:00:00Z') });
    expect(offered(entries, '')).toEqual([11, 31, 12, 10, 20]);
    expect(suggestConversations(entries, '', { windowId: 20 }, 8).map((e) => e.number)).not.toContain(20);
  });

  it('finds by number, name and project', () => {
    const entries = directory([chat(1, 30), chat(2, 31, { title: '在庫の調査' })]);
    expect(offered(entries, 'W-20')).toEqual([20]);
    expect(offered(entries, '20')).toEqual([20]);
    expect(offered(entries, '在庫')).toEqual([31]);
    expect(offered(entries, 'shop')).toEqual([20]);
    expect(offered(entries, 'window 10')).toEqual([10, 20]);
  });
});
