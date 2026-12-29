import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AgentActivityProvider, useAgentActivity } from './useAgentActivity';
import { ChatSessionsProvider, RETRY_DELAYS_MS } from './useChatSessions';
import { ClientRefusedError } from '../api/operatorRequired';
import { notifyProjectsChanged } from '../lib/projectsChanged';
import { useActiveWindowRows } from './useActiveWindowRows';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  handlers: [] as { onAgentSessionUpdated?: (id: number) => void }[],
  targets: { activeTabId: null as string | null, focusedTarget: null as string | null },
}));
vi.mock('../api/contractClient', () => ({
  callApi: vi.fn(async () => []),
  callApiWithStatus: mocks.list,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, values?: { number?: number }) => (key === 'untitled' ? `チャット W-${values?.number}` : key) }) }));
vi.mock('./useNotificationChannel', () => ({ useNotificationChannel: (handlers: (typeof mocks.handlers)[number]) => { mocks.handlers.push(handlers); } }));
vi.mock('./useWorkspaceTargets', () => ({ useWorkspaceTargets: () => mocks.targets }));

const chat = (over: object = {}) => ({ id: 1, number: 90, projectId: 3, serverName: 'local', title: '調べもの', owner: 'chat', windowId: null, activity: 'idle', lastTurn: 'completed', lastTurnId: 1, lastTurnEndedAt: ended(), problem: null, ...over });
/** Now, as the hub writes a time. */
function ended() { return new Date().toISOString().slice(0, 19).replace('T', ' '); }
const running = (over: object = {}) => chat({ activity: 'running', lastTurn: 'running', lastTurnEndedAt: null, ...over });
const data = { windowById: new Map(), taskById: new Map() };
let listed: unknown[] = [];

function Rows() {
  const { rows, totalCount, blockedCount } = useActiveWindowRows(data);
  const { markFinishedSeen } = useAgentActivity();
  return (
    <>
      <output>{JSON.stringify({ totalCount, blockedCount, rows: rows.map((r) => [r.title, r.status, r.activityStatus ?? (r.seenAt == null ? 'unread' : 'seen'), r.chatMark ?? null, r.sessionId]) })}</output>
      <button onClick={() => markFinishedSeen('local', '', undefined, 1)}>seen</button>
    </>
  );
}
const state = () => JSON.parse(screen.getByRole('status').textContent!);
const mount = async () => { await act(async () => { render(<AgentActivityProvider><ChatSessionsProvider><Rows /></ChatSessionsProvider></AgentActivityProvider>); }); };
/** The hub says the conversation changed; the list is read again. */
const changed = async (next: unknown[]) => {
  listed = next;
  await act(async () => { for (const h of mocks.handlers) h.onAgentSessionUpdated?.(1); });
};

beforeEach(() => {
  localStorage.clear();
  mocks.handlers.length = 0;
  mocks.targets.activeTabId = null;
  listed = [running()];
  mocks.list.mockReset().mockImplementation(async () => ({ status: 200, body: listed }));
});

it('lists a conversation while it works and while it waits, and keeps it as finished until seen', async () => {
  await mount();
  expect(state().rows).toEqual([['調べもの · W-90', 'running', 'working', 'running', 1]]);

  await changed([running({ activity: 'waiting' })]);
  expect(state()).toMatchObject({ blockedCount: 1, rows: [['調べもの · W-90', 'running', 'blocked', 'waiting', 1]] });

  await changed([chat()]);
  expect(state()).toMatchObject({ totalCount: 1, rows: [['調べもの · W-90', 'finished', 'unread', null, 1]] });

  await act(async () => { screen.getByRole('button', { name: 'seen' }).click(); });
  expect(state()).toMatchObject({ totalCount: 0, rows: [['調べもの · W-90', 'finished', 'seen', null, 1]] });

  // At work again: one row, not two. Archived: none.
  await changed([running({ lastTurnId: 2 })]);
  expect(state().rows).toHaveLength(1);
  await changed([]);
  expect(state().rows).toEqual([]);
});

it('shows a failed turn as such, and nothing for a conversation its CLI window shows', async () => {
  await mount();
  await changed([chat({ lastTurn: 'failed' })]);
  expect(state().rows).toEqual([['調べもの · W-90', 'finished', 'unread', 'error', 1]]);
  await changed([chat({ owner: 'cli', windowId: 9 })]);
  expect(state().rows).toEqual([]);
});

it('takes an answer that finishes in front of the person as seen', async () => {
  mocks.targets.activeTabId = 'chat:1';
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  await mount();
  await changed([chat()]);
  expect(state()).toMatchObject({ totalCount: 0, rows: [['調べもの · W-90', 'finished', 'seen', null, 1]] });
});

it('reads once at a time, and once more for what arrived meanwhile', async () => {
  let release!: () => void;
  mocks.list.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ status: 200, body: [] }); }));
  await mount();
  await changed([chat()]);
  await changed([chat()]);
  expect(mocks.list).toHaveBeenCalledTimes(1);
  await act(async () => { release(); });
  expect(mocks.list).toHaveBeenCalledTimes(2);
});

it('stays empty where the list may not be read', async () => {
  mocks.list.mockRejectedValue(new ClientRefusedError('refused'));
  await mount();
  expect(state().rows).toEqual([]);
});

it('counts an answer that came and went between two reads, and not one that only became reachable again', async () => {
  listed = [chat()];
  await mount();
  await changed([chat({ lastTurnId: 2 })]);
  expect(state().rows).toEqual([['調べもの · W-90', 'finished', 'unread', null, 1]]);
  await act(async () => { screen.getByRole('button', { name: 'seen' }).click(); });
  await changed([chat({ lastTurnId: 2, activity: 'unreachable' })]);
  await changed([chat({ lastTurnId: 2 })]);
  expect(state()).toMatchObject({ totalCount: 0, rows: [['調べもの · W-90', 'finished', 'seen', null, 1]] });
});

const kept = (sessionId: number) => ({ sessionId, turnId: 1, serverName: 'local', target: '', projectId: 3, label: '前の会話', finishedAt: Date.now() });

it('drops a row kept from before a reload when its conversation is no longer listed', async () => {
  localStorage.setItem('active-windows-finished', JSON.stringify([kept(1), kept(2)]));
  listed = [chat()];
  await mount();
  expect(state().rows.map((r: unknown[]) => r[4])).toEqual([1]);
});

it('gives a row kept from before this version its W-number from the listed conversation', async () => {
  localStorage.setItem('active-windows-finished', JSON.stringify([kept(1)]));
  listed = [chat()];
  await mount();
  expect(state().rows.map((r: unknown[]) => r[0])).toEqual(['前の会話 · W-90']);
});

it('shows an untitled conversation as a chat with its W-number', async () => {
  listed = [running({ title: null })];
  await mount();
  expect(state().rows).toEqual([['チャット W-90', 'running', 'working', 'running', 1]]);
});

it('counts what finished while the page was closed, from what the device had seen', async () => {
  localStorage.setItem('active-windows-chat-endings', JSON.stringify({ 1: '1' }));
  listed = [chat({ lastTurnId: 2 })];
  await mount();
  expect(state().rows).toEqual([['調べもの · W-90', 'finished', 'unread', null, 1]]);
});

it('reads again when a project is removed on this screen', async () => {
  listed = [chat()];
  await mount();
  listed = [];
  await act(async () => { notifyProjectsChanged(); });
  expect(mocks.list).toHaveBeenCalledTimes(2);
});

it('does the read it was asked for while reading, also when that reading fails', async () => {
  let fail!: () => void;
  mocks.list.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('down')); }));
  await mount();
  await changed([chat()]);
  await act(async () => { fail(); });
  expect(mocks.list).toHaveBeenCalledTimes(2);
});

it('reads again later after a failure, and not after a refusal', async () => {
  vi.useFakeTimers();
  try {
    mocks.list.mockResolvedValueOnce({ status: 500, body: {} });
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]!); });
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(state().rows).toHaveLength(1);

    mocks.list.mockReset().mockRejectedValue(new ClientRefusedError('refused'));
    await changed([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
    expect(mocks.list).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('asks nothing more once it is gone, also when the read in flight then fails', async () => {
  vi.useFakeTimers();
  try {
    let fail!: () => void;
    mocks.list.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('down')); }));
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<AgentActivityProvider><ChatSessionsProvider><Rows /></ChatSessionsProvider></AgentActivityProvider>); });
    await changed([chat()]);
    view.unmount();
    await act(async () => { fail(); await vi.advanceTimersByTimeAsync(10 * 60_000); });
    expect(mocks.list).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
