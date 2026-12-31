import type { RouteResponse } from '@azito/contract';
import { callApiWithStatus, callApiWithStatusAt, contractPathAt } from '../../../api/contractClient';
import { useLoaded } from '../../../hooks/useLoaded';
import { useServerStatuses } from '../../../hooks/useServerStatuses';

export type WorkflowList = RouteResponse<'GET /api/workflows'>;
export type ExecutionProfileList = RouteResponse<'GET /api/execution-profiles'>;
type ProjectServers = RouteResponse<'GET /api/projects/:id/servers'>;

export interface ServerChoice {
  name: string;
  /** Why a run cannot be had there; null when it can. */
  unusable: 'elsewhere' | 'isolated' | 'noFolder' | null;
}

/** What there is to choose from when a run of a project's thread is started. */
export function useStartChoices(projectId: number) {
  const workflows = useLoaded<WorkflowList>(`workflows:${projectId}`,
    () => callApiWithStatus('GET /api/workflows', { query: { projectId: String(projectId) } }));
  const profiles = useLoaded<ExecutionProfileList>('execution-profiles', () => callApiWithStatus('GET /api/execution-profiles'));
  const rows = useLoaded<ProjectServers>(`servers:${projectId}`,
    () => callApiWithStatusAt('GET /api/projects/:id/servers', contractPathAt('GET /api/projects/:id/servers', `/projects/${projectId}/servers`)));
  const { servers: registered } = useServerStatuses();
  const servers: ServerChoice[] | null = rows.data && rows.data.map((row) => {
    const server = registered.find((candidate) => candidate.name === row.serverName);
    const unusable = server?.type !== 'local' ? 'elsewhere' : server.isolationIntent ? 'isolated' : row.workingDirectory ? null : 'noFolder';
    return { name: row.serverName, unusable };
  });
  return { workflows, profiles, rows, servers };
}
