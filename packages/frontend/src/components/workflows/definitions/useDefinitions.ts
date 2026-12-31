import type { RouteResponse } from '@azito/contract';
import { readRoute } from '../../../api/readRoute';
import { useLoad, type Loaded } from '../../settings/wiki/useLoad';

export type Definitions = RouteResponse<'GET /api/workflows'>;
export type Definition = Definitions['workflows'][number];
export type DefinitionStep = Definition['workflow']['steps'][number];

export const projectQuery = (projectId: number | undefined): { projectId?: string } =>
  (projectId === undefined ? {} : { projectId: String(projectId) });

/** The definitions of the builtin and global layers, and of the project if one is given. */
export function useDefinitions(projectId: number | undefined): Loaded<Definitions> {
  return useLoad(() => readRoute('GET /api/workflows', { query: projectQuery(projectId) }), String(projectId), { keep: true });
}
