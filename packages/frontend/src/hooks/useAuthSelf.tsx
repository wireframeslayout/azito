import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { useApi } from './useApi';
import { callApiWithStatus } from '../api/contractClient';
import { setReadableRoutes } from '../api/readScope';
import { isClientToken, getUiToken } from '../api/token';
import { confirmedScope } from '../lib/browserScope';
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

/** How long to wait before asking again while the app is held back; the last one repeats. */
export const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000];
/** An answer not here by then counts as a failure; it is still used when it comes, if nothing was asked since. */
export const ANSWER_TIMEOUT_MS = 10_000;

export interface BlockedScreenProps {
  onRetry: () => void;
  checking: boolean;
}

interface Asked {
  self: AuthSelf | null;
  /** No answer yet. */
  loading: boolean;
  checking: boolean;
  /** The app is not drawn: a device token whose scope was never learnt. */
  blocked: boolean;
  failures: number;
}

/**
 * Asks who this token is, around the whole app. With a device token nothing inside is mounted until the answer is in, so that a
 * `read` device never starts a request it may not make. Where the hub cannot say, the app opens only if it had said before what
 * this key may do (or has no such question to answer); otherwise it is asked again. The UI token waits for nothing.
 */
export function AuthSelfProvider({ children, blockedScreen: BlockedScreen }: { children: ReactNode; blockedScreen: ComponentType<BlockedScreenProps> }) {
  const [state, setState] = useState<Asked>({ self: null, loading: true, checking: true, blocked: false, failures: 0 });
  const [gated] = useState(() => isClientToken(getUiToken()));

  const latest = useRef(0);

  const load = useCallback(() => {
    const request = ++latest.current;
    const asked = getUiToken();
    setState((current) => ({ ...current, checking: true }));
    const settle = (self: AuthSelf | null, unanswerable = false) => {
      // Asked again since, or said of another token: the screen is being made again for the new one.
      if (request !== latest.current || getUiToken() !== asked) return;
      const known = self ? (self.kind === 'client' && self.client.scope === 'read' ? 'read' : 'full') : confirmedScope();
      // Before the children mount and read what is kept.
      if (known) applyStorageScope(known);
      // Before the state update, so that it is in place when the children mount.
      setReadableRoutes(self?.kind === 'client' ? self.readableRoutes ?? null : null);
      setState((current) => ({
        self, loading: false, checking: false,
        blocked: gated && !known && !unanswerable,
        failures: self ? 0 : current.failures + 1,
      }));
    };
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; settle(null); }, ANSWER_TIMEOUT_MS);
    // A failure that comes after the time is up has been counted already; that there is no such route is still news.
    const fail = (unanswerable: boolean) => { if (!timedOut || unanswerable) settle(null, unanswerable); };
    callApiWithStatus('GET /api/auth/me').then(
      ({ status, body }) => {
        clearTimeout(timer);
        const self = status === 200 ? asSelf(body as unknown as AuthSelf) : null;
        // A hub from before this route has nothing to say, ever.
        if (self) settle(self);
        else fail(status === 404);
      },
      () => { clearTimeout(timer); fail(false); },
    );
  }, [gated]);

  useEffect(() => {
    load();
    return () => {
      latest.current++;
      setReadableRoutes(null);
    };
  }, [load]);

  useEffect(() => {
    if (!state.blocked || state.checking) return;
    const timer = setTimeout(load, RETRY_DELAYS_MS[Math.min(state.failures, RETRY_DELAYS_MS.length) - 1]);
    return () => clearTimeout(timer);
  }, [state, load]);

  if (gated && state.loading) return <LoadingState />;
  const failed = !state.loading && state.self === null;
  return (
    <AuthSelfContext.Provider value={{ self: state.self, loading: state.loading, failed, refresh: load }}>
      {state.blocked ? <BlockedScreen onRetry={load} checking={state.checking} /> : children}
    </AuthSelfContext.Provider>
  );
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
