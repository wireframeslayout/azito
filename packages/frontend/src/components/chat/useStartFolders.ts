import { useApi } from '../../hooks/useApi';
import { useServerStatuses } from '../../hooks/useServerStatuses';

export interface StartFolder {
  cwd: string;
  branch: string | null;
  isProjectFolder: boolean;
}

/** The folders of one server a conversation of this project may start in, as the hub allows them. */
export function useFolders(projectId: number, serverName: string): StartFolder[] {
  const { data } = useApi<StartFolder[]>(serverName ? `/sessions/start-folders?projectId=${projectId}&serverName=${encodeURIComponent(serverName)}` : null);
  return Array.isArray(data) ? data : [];
}

/** Where a conversation of a project may start: on the hub's own machine, where the project has a folder registered. */
export function useStartFolders(projectId: number, selectedServer: string) {
  const { servers } = useServerStatuses();
  const rows = useApi<{ serverName: string; workingDirectory?: string | null }[]>(`/projects/${projectId}/servers`);
  const local = (Array.isArray(rows.data) ? rows.data : [])
    .filter((row) => !!row.workingDirectory && servers.some((server) => server.name === row.serverName && server.type === 'local'));
  const serverName = selectedServer || local[0]?.serverName || '';
  return { loading: rows.loading, servers: local, serverName, folders: useFolders(projectId, serverName) };
}

const lastSegment = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** What a folder is called: the project folder's name, or the branch of a worktree. The path is secondary. */
export function folderName(cwd: string, folders: readonly StartFolder[]): string {
  const found = folders.find((folder) => folder.cwd === cwd);
  return found && !found.isProjectFolder && found.branch ? found.branch : lastSegment(cwd);
}
