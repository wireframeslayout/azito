import { useEffect, useState } from 'react';
import type { RouteResponse } from '@azito/contract';
import { callApiWithStatus, contractPathAt } from '../../api/contractClient';
import { useApi } from '../../hooks/useApi';
import { useServerStatuses } from '../../hooks/useServerStatuses';
import { refusalOf, type SessionRefusal } from './sessionErrors';

export interface StartFolder {
  cwd: string;
  branch: string | null;
  isProjectFolder: boolean;
}

function useFolderList(projectId: number, serverName: string) {
  const [state, setState] = useState<{ key: string; folders: StartFolder[]; refusal: SessionRefusal | null }>({ key: '', folders: [], refusal: null });
  const [revision, setRevision] = useState(0);
  const key = serverName ? `${projectId}/${serverName}/${revision}` : '';

  useEffect(() => {
    if (!serverName) return;
    let cancelled = false;
    const done = (folders: StartFolder[], refusal: SessionRefusal | null) => { if (!cancelled) setState({ key, folders, refusal }); };
    callApiWithStatus('GET /api/sessions/start-folders', { query: { projectId: String(projectId), serverName } })
      .then(({ status, body }) => {
        if (status === 200 && Array.isArray(body)) done(body, null);
        else done([], refusalOf(body) ?? { error: `HTTP ${status}` });
      })
      .catch((err) => done([], { error: err instanceof Error ? err.message : String(err) }));
    return () => { cancelled = true; };
  }, [projectId, serverName, key]);

  // What was read for another server is not shown for this one.
  const current = state.key === key;
  return {
    folders: current ? state.folders : [],
    refusal: current ? state.refusal : null,
    loading: !!serverName && !current,
    refresh: () => setRevision((r) => r + 1),
  };
}

/** The folders of one server a conversation of this project may start in, as the hub allows them. For naming: none while unknown. */
export function useFolders(projectId: number, serverName: string): StartFolder[] {
  return useFolderList(projectId, serverName).folders;
}

/**
 * Where a conversation of a project may start: the hub's own machine or an agent server, where the project has a folder
 * registered. Why one server cannot be used (`refusal`) is apart from why nothing can be listed at all (`error`).
 */
export function useStartFolders(projectId: number, selectedServer: string) {
  const { servers } = useServerStatuses();
  const rows = useApi<RouteResponse<'GET /api/projects/:id/servers'>>(contractPathAt('GET /api/projects/:id/servers', `/projects/${projectId}/servers`));
  const typeOf = (name: string) => servers.find((server) => server.name === name)?.type;
  const usable = (Array.isArray(rows.data) ? rows.data : [])
    .filter((row) => !!row.workingDirectory && (typeOf(row.serverName) === 'local' || typeOf(row.serverName) === 'agent'))
    // The hub's own machine first: it is what is chosen when nothing is.
    .sort((a, b) => Number(typeOf(b.serverName) === 'local') - Number(typeOf(a.serverName) === 'local'));
  const serverName = selectedServer || usable[0]?.serverName || '';
  const list = useFolderList(projectId, serverName);
  return {
    servers: usable,
    serverName,
    folders: list.folders,
    refusal: list.refusal,
    loading: rows.loading,
    foldersLoading: list.loading,
    error: rows.error,
    refresh: () => { rows.refresh(); list.refresh(); },
  };
}

const lastSegment = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** What a folder is called: the project folder's name, or the branch of a worktree. The path is secondary. */
export function folderName(cwd: string, folders: readonly StartFolder[]): string {
  const found = folders.find((folder) => folder.cwd === cwd);
  return found && !found.isProjectFolder && found.branch ? found.branch : lastSegment(cwd);
}
