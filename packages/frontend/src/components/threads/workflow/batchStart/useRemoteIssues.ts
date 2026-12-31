import { useCallback, useEffect, useRef, useState } from 'react';
import type { RouteResponse } from '@azito/contract';
import { callApiAt } from '../../../../api/contractClient';

export type RemoteIssue = RouteResponse<'GET /api/projects/:id/remote-issues'>['issues'][number];

interface Read {
  key: string;
  issues: RemoteIssue[];
  page: number;
  hasMore: boolean;
  loading: boolean;
  error: string | null;
}

/**
 * The open issues of a repository, a page at a time, or those found for `query`. An answer to what was asked before is
 * dropped, so that nothing is shown under another search.
 */
export function useRemoteIssues(projectId: number, repoId: number | null, query: string) {
  const key = `${repoId ?? ''}:${query}`;
  const [read, setRead] = useState<Read>({ key, issues: [], page: 0, hasMore: false, loading: true, error: null });
  const asked = useRef(0);

  const load = useCallback((page: number) => {
    if (repoId === null) return;
    const mine = ++asked.current;
    setRead((held) => ({
      key, page: page - 1, hasMore: false, loading: true, error: null, issues: page > 1 && held.key === key ? held.issues : [],
    }));
    const answered = query === ''
      ? callApiAt('GET /api/projects/:id/remote-issues', `/projects/${projectId}/remote-issues?repo_id=${repoId}&page=${page}&per_page=20`)
      : callApiAt('GET /api/projects/:id/remote-issues/search', `/projects/${projectId}/remote-issues/search?repo_id=${repoId}&q=${encodeURIComponent(query)}`)
        .then(({ issues }) => ({ issues, hasMore: false }));
    answered.then(({ issues, hasMore }) => {
      if (mine !== asked.current) return;
      setRead((held) => ({
        key, page, hasMore, loading: false, error: null,
        issues: [...held.issues, ...issues.filter((issue) => !issue.isPullRequest)],
      }));
    }, (err: unknown) => {
      if (mine !== asked.current) return;
      setRead((held) => ({ ...held, loading: false, error: err instanceof Error ? err.message : String(err) }));
    });
  }, [projectId, repoId, query, key]);

  useEffect(() => load(1), [load]);

  const own = read.key === key;
  return {
    issues: own ? read.issues : [],
    hasMore: own && read.hasMore,
    loading: !own || read.loading,
    error: own ? read.error : null,
    more: () => load(read.page + 1),
    retry: () => load(read.page + 1),
  };
}
