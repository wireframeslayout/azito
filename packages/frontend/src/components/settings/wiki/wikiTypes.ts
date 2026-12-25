import type { RouteResponse } from '@azito/contract';

export type PageSummary = RouteResponse<'GET /api/wiki/pages'>[number];
export type SearchHit = RouteResponse<'GET /api/wiki/search'>[number];
export type PageDetail = RouteResponse<'GET /api/wiki/pages/:pageId'>;
export type Proposal = RouteResponse<'GET /api/wiki/proposals'>[number];
export type ProposalDetail = RouteResponse<'GET /api/wiki/proposals/:id'>;
export type HistoryEntry = RouteResponse<'GET /api/wiki/history'>[number];
export type WikiSettings = RouteResponse<'GET /api/wiki/settings'>;
export type DiffLine = ProposalDetail['diff'][number];
export type WikiScope = PageSummary['scope'];
export type PageKind = PageSummary['kind'];

export const PAGE_KINDS: PageKind[] = ['rule', 'procedure', 'fact', 'caution'];

export interface Project {
  id: number;
  name: string;
}

export interface PageRef {
  scope: WikiScope;
  pageId: string;
}

/** `all`, `global`, or one project's id as text. */
export type ScopeFilter = 'all' | 'global' | `${number}`;

export type WikiView = 'pages' | 'proposals' | 'history' | 'settings';

export const scopeKey = (scope: WikiScope): string => (scope.type === 'global' ? 'global' : `project-${scope.projectId}`);
export const pageKey = (ref: PageRef): string => `${scopeKey(ref.scope)}/${ref.pageId}`;

export function inScope(scope: WikiScope, filter: ScopeFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'global') return scope.type === 'global';
  return scope.type === 'project' && String(scope.projectId) === filter;
}
