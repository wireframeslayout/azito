import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useWorkspaceData } from './useWorkspaceData';

vi.mock('../api/client', () => ({
  api: vi.fn(async (path: string) => (path.endsWith('/servers') && path.startsWith('/projects/')
    ? [{ serverName: 'a', workingDirectory: '/a' }, { serverName: 'b', workingDirectory: '/b' }]
    : path.startsWith('/projects/') ? { id: 1, windows: [] } : [])),
  apiWithStatus: vi.fn(async () => ({ status: 200, body: [] })),
}));
vi.mock('./useWorkspaceCatalog', () => ({ useWorkspaceCatalog: () => ({ allProjects: [], allTasks: [], projectsLoaded: true, refresh: vi.fn() }) }));
vi.mock('./useNotificationChannel', () => ({ useNotificationChannel: () => {} }));

it('P1119: ファイルを見るサーバーはプロジェクトごとに覚える', async () => {
  localStorage.clear();
  const open = async (projectId: string) => {
    const view = renderHook(() => useWorkspaceData(projectId, [] as never, 'files' as never));
    await act(async () => {});
    return view;
  };
  const first = await open('1');
  expect(first.result.current.selectedFileServer).toBe('a');
  act(() => first.result.current.setSelectedFileServer('b'));
  first.unmount();
  expect((await open('1')).result.current.selectedFileServer).toBe('b');
  expect((await open('2')).result.current.selectedFileServer).toBe('a');
});
