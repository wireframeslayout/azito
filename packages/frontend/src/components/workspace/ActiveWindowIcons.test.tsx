import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import ActiveWindowIcons from './ActiveWindowIcons';

const rows = vi.hoisted(() => [
  { key: 'w', title: '窓', serverName: 'local', target: 's:1', status: 'running', activityStatus: 'working' },
  { key: 'chat:1', title: '待ちの会話', serverName: 'local', target: '', projectId: 1, sessionId: 1, chatMark: 'waiting', status: 'running', activityStatus: 'blocked' },
  { key: 'chat:2', title: '失敗の会話', serverName: 'local', target: '', projectId: 1, sessionId: 2, chatMark: 'error', status: 'finished', finishedAt: 1 },
  { key: 'chat:3', title: '終わった会話', serverName: 'local', target: '', projectId: 1, sessionId: 3, status: 'finished', finishedAt: 1 },
]);
vi.mock('react-i18next', async (importOriginal) => ({ ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../hooks/useActiveWindowRows', () => ({ useActiveWindowRows: () => ({ rows }) }));
vi.mock('../../hooks/useAgentActivity', () => ({ useAgentActivity: () => ({ markFinishedSeen: vi.fn() }) }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: vi.fn() }) }));
vi.mock('../../hooks/useTerminalTargetOpener', () => ({ useOpenTerminalTarget: () => vi.fn() }));

/** Room for one icon, so that the other rows are in the overflow menu. */
class OneRow {
  constructor(private readonly report: ResizeObserverCallback) {}
  observe() { this.report([{ contentRect: { height: 48 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
  disconnect() {}
}

it('says the state of every conversation in the overflow menu, and marks a failed one apart', async () => {
  vi.stubGlobal('ResizeObserver', OneRow);
  render(<ActiveWindowIcons titleData={{ windowById: new Map(), taskById: new Map() }} connectPane={vi.fn()} openTask={vi.fn()} taskWindows={[]} />);
  await act(async () => { fireEvent.click(screen.getByText('+3')); });
  const failed = screen.getByRole('menuitem', { name: '失敗の会話 (chat:activity.error)' });
  expect(screen.getByRole('menuitem', { name: '待ちの会話 (chat:activity.waiting)' })).toHaveTextContent('chat:activity.waiting');
  const done = screen.getByRole('menuitem', { name: '終わった会話 (activeWindows.done)' });
  expect(failed).toHaveTextContent('chat:activity.error');
  // The failure is not drawn as the green check of an answer that came.
  expect(failed.querySelector('circle')).toBeNull();
  expect(done.querySelector('circle')).not.toBeNull();
  vi.unstubAllGlobals();
});
