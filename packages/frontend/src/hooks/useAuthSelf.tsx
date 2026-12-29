import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useApi } from './useApi';
import { callApi } from '../api/contractClient';
import { setReadableRoutes } from '../api/readScope';
import { isClientToken, getUiToken } from '../api/token';
import { applyStorageScope } from '../lib/conversationStorage';
import { LoadingState } from '../components/ui/LoadingState';
import type { AuthSelf } from '../types/client';

interface AuthSelfState {
  /** Null while loading, and when the hub could not say. */
  self: AuthSelf | null;
  loading: boolean;
  failed: boolean;
  refresh: () => void;
}

const AuthSelfContext = createContext<AuthSelfState | null>(null);

function asSelf(data: AuthSelf | null): AuthSelf | null {
  return data && (data.kind === 'operator' || (data.kind === 'client' && data.client)) ? data : null;
}

/**
 * Asks once who this token is, around the whole app. With a device token nothing inside is mounted until the answer is in, so that a
 * `read` device never starts a request it may not make. The UI token waits for nothing.
 */
export function AuthSelfProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ self: AuthSelf | null; loading: boolean }>({ self: null, loading: true });
  const [gated] = useState(() => isClientToken(getUiToken()));

  const load = useCallback(() => {
    const settle = (self: AuthSelf | null) => {
      // Before the children mount and read what is kept. Unknown: nothing is touched.
      if (self) applyStorageScope(self.kind === 'client' && self.client.scope === 'read' ? 'read' : 'full');
      // Before the state update, so that it is in place when the children mount.
      setReadableRoutes(self?.kind === 'client' ? self.readableRoutes ?? null : null);
      setState({ self, loading: false });
    };
    (callApi('GET /api/auth/me') as Promise<unknown> as Promise<AuthSelf>).then((body) => settle(asSelf(body)), () => settle(null));
  }, []);

  useEffect(() => {
    load();
    return () => setReadableRoutes(null);
  }, [load]);

  if (gated && state.loading) return <LoadingState />;
  const failed = !state.loading && state.self === null;
  return <AuthSelfContext.Provider value={{ ...state, failed, refresh: load }}>{children}</AuthSelfContext.Provider>;
}

/** Whose token this screen is using. */
export function useAuthSelf(): AuthSelfState {
  const shared = useContext(AuthSelfContext);
  // Outside the provider (a component on its own) the question is asked here.
  const { data, loading, error, refresh } = useApi<AuthSelf>(shared ? null : '/auth/me');
  if (shared) return shared;
  const self = asSelf(data);
  return { self, loading, failed: !loading && (error !== null || self === null), refresh };
}

/** True for a registered device that may only look. */
export function useIsReadOnly(): boolean {
  const { self } = useAuthSelf();
  return self?.kind === 'client' && self.client.scope === 'read';
}
