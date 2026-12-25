import type { RouteResponse } from '@azito/contract';
import { contractPathAt } from '../api/contractClient';
import type { SearchChat } from '../lib/globalSearch/searchIndex';
import { useApi } from './useApi';

/** The conversations the search palette can open. None where they cannot be listed (a read-only device). */
export function useSearchChats(): SearchChat[] {
  const { data } = useApi<RouteResponse<'GET /api/sessions'>>(contractPathAt('GET /api/sessions', '/sessions'));
  return Array.isArray(data) ? data : [];
}
