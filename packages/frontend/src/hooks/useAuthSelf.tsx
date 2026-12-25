import { createContext, useContext, type ReactNode } from 'react';
import { useApi } from './useApi';
import type { AuthSelf } from '../types/client';

interface AuthSelfState {
  /** Null while loading, and when the hub could not say. */
  self: AuthSelf | null;
  loading: boolean;
  failed: boolean;
  refresh: () => void;
}

const AuthSelfContext = createContext<AuthSelfState | null>(null);

function useFetchedSelf(path: string | null): AuthSelfState {
  const { data, loading, error, refresh } = useApi<AuthSelf>(path);
  const self = data && (data.kind === 'operator' || (data.kind === 'client' && data.client)) ? data : null;
  return { self, loading, failed: path !== null && !loading && (error !== null || self === null), refresh };
}

/** Asks once for the whole app, so that the screens that depend on it do not each wait for their own answer. */
export function AuthSelfProvider({ children }: { children: ReactNode }) {
  return <AuthSelfContext.Provider value={useFetchedSelf('/auth/me')}>{children}</AuthSelfContext.Provider>;
}

/** Whose token this screen is using. */
export function useAuthSelf(): AuthSelfState {
  const shared = useContext(AuthSelfContext);
  const own = useFetchedSelf(shared ? null : '/auth/me');
  return shared ?? own;
}

/** True for a registered device that may only look. */
export function useIsReadOnly(): boolean {
  const { self } = useAuthSelf();
  return self?.kind === 'client' && self.client.scope === 'read';
}
