import { describe, expect, it } from 'vitest';
import type { ChatSession } from '../components/chat/sessionTypes';
import type { ProjectListItem, Window } from '../pages/workspace/types';
import { buildDirectory, findByNumber, findSender, suggestConversations } from './conversationDirectory';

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
  projects, tasks: [], chats, sessions: {}, untitled: (n) => `Chat W-${n}`, isWindowWorking: (w) => working.includes(w.id), windowRecent: (w) => recent[w.id] ?? 0,
});
const offered = (entries: ReturnType<typeof directory>, query: string, sender = { sessionId: 1 }) =>
  suggestConversations(entries, query, sender, 8).map((e) => e.number);

describe('the directory of chats and windows', () => {
  it('says the state of each, looking at the window of a chat in the CLI', () => {
    const entries = directory([chat(1, 30, { activity: 'waiting' }), chat(2, 31, { activity: 'background' }), chat(3, 32, { owner: 'cli', windowId: 12 })], [10, 12]);
    expect([10, 11, 30, 31, 32].map((n) => findByNumber(entries, n)!.state)).toEqual(['responding', 'sleeping', 'responding', 'idle', 'responding']);
  });

  it('gives the chat for the number of a window it was taken from, left open or not', () => {
    const entries = directory([chat(3, 32, { formerNumbers: [12, 99] })]);
    expect([12, 99].map((n) => findByNumber(entries, n)!.number)).toEqual([32, 32]);
    expect(offered(entries, '')).not.toContain(12);
    // What is written in the window that stayed is not written by that chat.
    expect(findSender(entries, { windowId: 12 })).toMatchObject({ kind: 'terminal', number: 12 });
  });

  it('keeps the number of a window with the chat first taken from it, while a second one is moved from there', () => {
    const entries = directory([chat(3, 32, { formerNumbers: [12] }), chat(4, 33, { owner: 'cli', windowId: 12, formerNumbers: [] })]);
    expect(findByNumber(entries, 12)).toMatchObject({ number: 32 });
    expect(findSender(entries, { windowId: 12 })).toMatchObject({ number: 33 });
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

  it('shows the name the sidebar shows, and finds a window by that and by the name it was given', () => {
    const entries = buildDirectory({
      projects: [{ id: 1, name: 'stock', windows: [window(10, { label: 'reviewer', labelSource: 'auto' }), window(11, { label: 'builder', labelSource: 'user' })] }],
      tasks: [], chats: [], untitled: (n) => `Chat W-${n}`, isWindowWorking: () => false, windowRecent: () => 0,
      sessions: { 'server-01': [{ name: 'main', windows: [10, 11].map((index) => ({
        index, name: `w${index}`, active: true, ref: `tmux:main:${index}`, windowId: index,
        panes: [{ index: 1, ordinal: 1, command: 'claude', title: `asking about ${index}`, width: 80, height: 24, active: true, pid: 1 }],
      })) }] as never },
    });
    expect(entries.map((e) => e.name)).toEqual(['asking about 10', 'builder']);
    for (const [query, number] of [['reviewer', 10], ['asking about 10', 10], ['builder', 11], ['asking about 11', 11]] as const) {
      expect(offered(entries, query)).toEqual([number]);
    }
  });
});
