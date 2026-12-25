import { useApi } from '../../hooks/useApi';
import { useServerStatuses } from '../../hooks/useServerStatuses';
import type { WorktreeItem } from '../files/RootSwitcher';

interface ProjectServerRow {
  serverName: string;
  workingDirectory?: string | null;
}

/** Where a conversation of a project may start: the hub's own machine, the registered folder or one of its worktrees. */
export function useStartFolders(projectId: number, selectedServer: string) {
  const { servers } = useServerStatuses();
  const rows = useApi<ProjectServerRow[]>(`/projects/${projectId}/servers`);
  const local = (Array.isArray(rows.data) ? rows.data : [])
    .filter((row) => !!row.workingDirectory && servers.some((server) => server.name === row.serverName && server.type === 'local'));
  const serverName = selectedServer || local[0]?.serverName || '';
  const worktrees = useApi<{ worktrees?: WorktreeItem[] }>(serverName ? `/servers/${encodeURIComponent(serverName)}/git/worktrees?project_id=${projectId}` : null);
  return {
    loading: rows.loading,
    servers: local,
    serverName,
    folder: local.find((row) => row.serverName === serverName)?.workingDirectory ?? '',
    worktrees: (worktrees.data?.worktrees ?? []).filter((worktree) => !worktree.isMain && !worktree.orphaned),
  };
}
