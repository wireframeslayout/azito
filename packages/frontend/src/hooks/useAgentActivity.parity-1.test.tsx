import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentActivityProvider, useAgentActivity } from './useAgentActivity';

const events = vi.hoisted(() => ({ handlers: {} as { onAgentActivity: (p: unknown) => void } }));
vi.mock('../api/client', () => ({ api: vi.fn(async () => []) }));
vi.mock('./useNotificationChannel', () => ({ useNotificationChannel: (handlers: typeof events.handlers) => { events.handlers = handlers; } }));
vi.mock('./useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ activeTabId: null, focusedTarget: null }) }));

function View() {
  const a = useAgentActivity();
  return <>
    <output>{a.finishedEntries.map((e) => `${e.target}${e.seenAt ? '*' : ''}`).sort().join(',')}</output>
    <button onClick={() => a.markFinishedSeen('local', 's:1')}>seen</button>
    <button onClick={() => a.dismissFinished('local', 's:2')}>dismiss</button>
    <button onClick={() => a.clearSeenFinished()}>clear</button>
    <button onClick={() => a.setRetention({ maxCount: 50, retentionMs: 1800000 })}>half-hour</button>
  </>;
}
const finished = () => screen.getByRole('status').textContent;
const click = (name: string) => act(() => screen.getByText(name).click());
const complete = (target: string) => act(() => events.handlers.onAgentActivity({ serverName: 'local', target, running: false, source: 'manual', operation: false, reason: 'completed' }));

beforeEach(() => { localStorage.clear(); vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());

async function mount() {
  await act(async () => { render(<AgentActivityProvider><View /></AgentActivityProvider>); });
}

it('P0633: 保持期間を過ぎた完了の記録は自動で消える', async () => {
  await mount();
  click('half-hour');
  complete('s:1');
  await act(async () => { await vi.advanceTimersByTimeAsync(29 * 60000); });
  expect(finished()).toBe('s:1');
  await act(async () => { await vi.advanceTimersByTimeAsync(2 * 60000); });
  expect(finished()).toBe('');
});

it('P0634: 完了の記録を確認済みにする・個別に消す・確認済みをまとめて消す', async () => {
  await mount();
  complete('s:1');
  complete('s:2');
  complete('s:3');
  click('seen');
  expect(finished()).toBe('s:1*,s:2,s:3');
  click('dismiss');
  expect(finished()).toBe('s:1*,s:3');
  click('clear');
  expect(finished()).toBe('s:3');
});
