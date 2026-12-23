import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { WorkspaceCatalogProvider, useWorkspaceCatalog } from './useWorkspaceCatalog';
import { useFreshWorkspaceCatalog } from './useFreshWorkspaceCatalog';
import { apiWithStatus } from '../api/client';
import { PROJECTS_CHANGED_EVENT } from '../lib/projectsChanged';

vi.mock('../api/client', () => ({ apiWithStatus: vi.fn() }));
type Handlers = { onTaskStatus?: () => void; onWorkspaceRefresh?: () => void; onSessionsUpdated?: () => void; onWindowRenamed?: (event: { serverName: string; target: string; newName: string; windowId?: number }) => void };
// One entry per subscribing component, kept across its re-renders.
const events = vi.hoisted(() => ({ subscribers: new Map<object, unknown>() }));
vi.mock('./useNotificationChannel', async () => {
  const { useEffect, useRef } = await import('react');
  return { useNotificationChannel: (handlers: unknown) => {
    const key = useRef({}).current;
    events.subscribers.set(key, handlers);
    useEffect(() => () => { events.subscribers.delete(key); }, [key]);
  } };
});
const emit = (name: 'onTaskStatus' | 'onWorkspaceRefresh' | 'onSessionsUpdated') => { for (const handlers of events.subscribers.values()) (handlers as Handlers)[name]?.(); };
const rename = (windowId?: number) => { for (const handlers of events.subscribers.values()) (handlers as Handlers).onWindowRenamed?.({ serverName: 'local', target: 's:1', newName: 'new', windowId }); };
const api = vi.mocked(apiWithStatus);
beforeEach(() => { api.mockReset(); });
function View() {
  const { allProjects, allTasks, loading, error, refresh } = useWorkspaceCatalog();
  return <><output>{loading ? 'loading' : error ? 'error' : `${allProjects.length}:${allTasks.length}`}</output><span aria-label="counts">{allProjects.length}:{allTasks.length}</span><button onClick={() => void refresh()}>Refresh</button></>;
}
it('loads both lists and retains the last success on failure', async () => {
  api.mockImplementation(async path => ({ status: 200, body: path === '/projects' ? [{ id: 1 }] : [{ id: 2 }] }));
  render(<WorkspaceCatalogProvider><View /></WorkspaceCatalogProvider>);
  await waitFor(() => expect(screen.getByLabelText('counts')).toHaveTextContent('1:1'));
  api.mockResolvedValue({ status: 500, body: { error: 'failed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('error');
  expect(screen.getByLabelText('counts')).toHaveTextContent('1:1');
  api.mockResolvedValue({ status: 200, body: [] });
  window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT));
  await waitFor(() => expect(screen.getByLabelText('counts')).toHaveTextContent('0:0'));
});
it('applies the load in flight and runs one more for the events that arrived meanwhile', async () => {
  const pending: Array<(v: { status: number; body: unknown }) => void> = [];
  api.mockImplementation(() => new Promise(resolve => pending.push(resolve)));
  render(<WorkspaceCatalogProvider><View /></WorkspaceCatalogProvider>);
  act(() => { emit('onTaskStatus'); emit('onTaskStatus'); fireEvent.click(screen.getByRole('button', { name: 'Refresh' })); });
  expect(pending).toHaveLength(2);
  await act(async () => { pending[0]({ status: 200, body: [{ id: 1 }] }); pending[1]({ status: 200, body: [{ id: 2 }] }); });
  expect(screen.getByLabelText('counts')).toHaveTextContent('1:1');
  expect(pending).toHaveLength(4);
  await act(async () => { pending[2]({ status: 200, body: [] }); pending[3]({ status: 200, body: [] }); });
  expect(screen.getByLabelText('counts')).toHaveTextContent('0:0');
  expect(pending).toHaveLength(4);
});

it('ignores session updates until something needs the catalog fresh, then reloads once per interval', async () => {
  vi.useFakeTimers();
  try {
    api.mockResolvedValue({ status: 200, body: [] });
    function Palette() { useFreshWorkspaceCatalog(); return null; }
    const app = (open: boolean) => <WorkspaceCatalogProvider><View />{open && <Palette />}</WorkspaceCatalogProvider>;
    const burst = async () => {
      act(() => { for (let i = 0; i < 5; i++) emit('onSessionsUpdated'); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    };
    const { rerender } = render(app(false));
    await act(async () => {});
    await burst();
    expect(api).toHaveBeenCalledTimes(2);
    rerender(app(true));
    await act(async () => {});
    expect(api).toHaveBeenCalledTimes(4);
    await burst();
    expect(api).toHaveBeenCalledTimes(6);
    act(() => emit('onSessionsUpdated'));
    rerender(app(false));
    await burst();
    expect(api).toHaveBeenCalledTimes(6);
  } finally {
    vi.useRealTimers();
  }
});

it('refreshes in response to task and workspace events', async () => {
  api.mockResolvedValue({ status: 200, body: [] });
  render(<WorkspaceCatalogProvider><View /></WorkspaceCatalogProvider>);
  await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
  act(() => { emit('onTaskStatus'); emit('onWorkspaceRefresh'); });
  await waitFor(() => expect(api).toHaveBeenCalledTimes(6));
});
it('refreshes the catalog when a registered window is renamed', async () => {
  api.mockResolvedValue({ status: 200, body: [] });
  render(<WorkspaceCatalogProvider><View /></WorkspaceCatalogProvider>);
  await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
  act(() => rename(1));
  await waitFor(() => expect(api).toHaveBeenCalledTimes(4));
});
it('does not refresh the catalog for an unregistered window rename', async () => {
  api.mockResolvedValue({ status: 200, body: [] });
  render(<WorkspaceCatalogProvider><View /></WorkspaceCatalogProvider>);
  await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
  act(() => rename());
  expect(api).toHaveBeenCalledTimes(2);
});
it('rejects use outside the provider', () => {
  expect(() => renderHook(() => useWorkspaceCatalog())).toThrow('useWorkspaceCatalog must be used within WorkspaceCatalogProvider');
});


it('polls every 60 seconds and stops after unmount', async () => {
  vi.useFakeTimers();
  try {
    api.mockResolvedValue({ status: 200, body: [] });
    const { unmount } = render(<WorkspaceCatalogProvider><View /></WorkspaceCatalogProvider>);
    await act(async () => {});
    expect(api).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(59999); });
    expect(api).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(api).toHaveBeenCalledTimes(4);
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(api).toHaveBeenCalledTimes(6);
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(api).toHaveBeenCalledTimes(6);
  } finally {
    vi.useRealTimers();
  }
});
