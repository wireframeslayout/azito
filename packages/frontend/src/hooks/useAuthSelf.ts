import { useApi } from './useApi';
import type { AuthSelf } from '../types/client';

/** Whose token this screen is using. `self` stays null while loading, and when the hub could not say. */
export function useAuthSelf(): { self: AuthSelf | null; loading: boolean; failed: boolean; refresh: () => void } {
  const { data, loading, error, refresh } = useApi<AuthSelf>('/auth/me');
  const self = data && (data.kind === 'operator' || (data.kind === 'client' && data.client)) ? data : null;
  return { self, loading, failed: !loading && (error !== null || self === null), refresh };
}
