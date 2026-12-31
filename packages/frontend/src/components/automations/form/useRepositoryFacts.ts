import { useEffect, useState } from 'react';
import type { RouteResponse } from '@azito/contract';
import { callApiWithStatus, callApiWithStatusAt, contractPathAt } from '../../../api/contractClient';
import { useLoaded, type Loaded } from '../../../hooks/useLoaded';

export type ProjectDetail = RouteResponse<'GET /api/projects/:id'>;

export const useProjectDetail = (projectId: number): Loaded<ProjectDetail> => useLoaded<ProjectDetail>(`project:${projectId}`,
  () => callApiWithStatusAt('GET /api/projects/:id', contractPathAt('GET /api/projects/:id', `/projects/${projectId}`)));

/** The names of the labels on the open issues. Ones on none of them can still be written. */
export function useOpenLabels(projectId: number, repositoryId: number | null): string[] {
  const [found, setFound] = useState<{ key: string; labels: string[] }>({ key: '', labels: [] });
  const key = `${projectId}:${repositoryId}`;
  useEffect(() => {
    if (repositoryId === null) return;
    let gone = false;
    const path = contractPathAt('GET /api/projects/:id/remote-issues', `/projects/${projectId}/remote-issues?repo_id=${repositoryId}&state=open&per_page=100`);
    callApiWithStatusAt('GET /api/projects/:id/remote-issues', path).then((result) => {
      if (gone || result.status !== 200) return;
      const issues = result.body as RouteResponse<'GET /api/projects/:id/remote-issues'>;
      setFound({ key, labels: [...new Set(issues.issues.flatMap((issue) => issue.labels.map((label) => label.name)))].sort() });
    }, () => undefined);
    return () => { gone = true; };
  }, [key]);
  return found.key === key ? found.labels : [];
}

/** Whether the chosen repository is public; `undefined` while not asked or not answered. */
export function useRepositoryPublic(projectId: number, repositoryId: number | null): boolean | null | undefined {
  const [found, setFound] = useState<{ key: string; public: boolean | null }>();
  const key = `${projectId}:${repositoryId}`;
  useEffect(() => {
    if (repositoryId === null) return;
    let gone = false;
    const say = (value: boolean | null) => { if (!gone) setFound({ key, public: value }); };
    callApiWithStatus('GET /api/automations/repository-check', { query: { projectId: String(projectId), repositoryId: String(repositoryId) } }).then(
      (result) => say(result.status === 200 ? (result.body as { public: boolean | null }).public : null),
      () => say(null),
    );
    return () => { gone = true; };
  }, [key]);
  return found?.key === key ? found.public : undefined;
}
