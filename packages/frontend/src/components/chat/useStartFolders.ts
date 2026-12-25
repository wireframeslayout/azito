import type { RouteResponse } from '@azito/contract';
import { contractPathAt } from '../../api/contractClient';
import { useApi } from '../../hooks/useApi';
import { useServerStatuses } from '../../hooks/useServerStatuses';

export interface StartFolder {
  cwd: string;
  branch: string | null;
  isProjectFolder: boolean;
}

function useFolderList(projectId: number, serverName: string) {
  const { data, loading, error, refresh } = useApi<RouteResponse<'GET /api/sessions/start-folders'>>(serverName
    ? contractPathAt('GET /api/sessions/start-folders', `/sessions/start-folders?projectId=${projectId}&serverName=${encodeURIComponent(serverName)}`)
    : null);
  return { folders: Array.isArray(data) ? data : [], loading, error, refresh };
}

/** The folders of one server a conversation of this project may start in, as the hub allows them. For naming: none while unknown. */
export function useFolders(projectId: number, serverName: string): StartFolder[] {
  return useFolderList(projectId, serverName).folders;
}

/** Where a conversation of a project may start: on the hub's own machine, where the project has a folder registered. */
export function useStartFolders(projectId: number, selectedServer: string) {
  const { servers } = useServerStatuses();
  const rows = useApi<RouteResponse<'GET /api/projects/:id/servers'>>(contractPathAt('GET /api/projects/:id/servers', `/projects/${projectId}/servers`));
  const local = (Array.isArray(rows.data) ? rows.data : [])
    .filter((row) => !!row.workingDirectory && servers.some((server) => server.name === row.serverName && server.type === 'local'));
  const serverName = selectedServer || local[0]?.serverName || '';
  const list = useFolderList(projectId, serverName);
  return {
    servers: local,
    serverName,
    folders: list.folders,
    loading: rows.loading || list.loading,
    error: rows.error ?? list.error,
    refresh: () => { rows.refresh(); list.refresh(); },
  };
}

const lastSegment = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** What a folder is called: the project folder's name, or the branch of a worktree. The path is secondary. */
export function folderName(cwd: string, folders: readonly StartFolder[]): string {
  const found = folders.find((folder) => folder.cwd === cwd);
  return found && !found.isProjectFolder && found.branch ? found.branch : lastSegment(cwd);
}
