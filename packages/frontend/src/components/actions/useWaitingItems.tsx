import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { callApiWithStatus } from '../../api/contractClient';
import { useIsReadOnly } from '../../hooks/useAuthSelf';
import { useLoaded } from '../../hooks/useLoaded';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import { createActionStore, type ActionState, type ActionStore } from './actionStore';
import { DRAFTS_KEY } from './answerDrafts';
import type { WaitingList, WaitingRead } from './actionTypes';

/** Notices that come within this are read once for. */
export const GATHER_MS = 200;

const ActionStoreContext = createContext<ActionStore | null>(null);

async function readWaiting(): Promise<{ status: number; body: unknown }> {
  const { status, body } = await callApiWithStatus('GET /api/waiting-items');
  return { status, body: status === 200 ? { ...(body as WaitingList), receivedAt: performance.now() } : body };
}

/** Reads the list into the store and reads it again when the hub says so. Draws nothing. */
function Reader({ store }: { store: ActionStore }) {
  const { data, dataSeq, error, refresh } = useLoaded<WaitingRead>('waiting-items', readWaiting);
  const gathering = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Before the first effect that reads: the numbers of the reads start over with this reader.
  useState(() => store.attach(refresh));
  useEffect(() => { store.setRead(data, dataSeq, error?.error ?? null); }, [store, data, dataSeq, error]);
  useEffect(() => () => {
    if (gathering.current !== null) clearTimeout(gathering.current);
  }, []);

  const gather = useCallback(() => {
    if (gathering.current !== null) return;
    gathering.current = setTimeout(() => {
      gathering.current = null;
      refresh();
    }, GATHER_MS);
  }, [refresh]);

  useNotificationChannel({
    onWaitingItemsUpdated: gather,
    onHeldAnswerUpdated: ({ id, state }) => {
      store.heldChanged(id, state);
      gather();
    },
    onConnected: refresh,
  });
  return null;
}

/** A `read` device may not read the list: nothing is asked for. */
function GatedReader({ store }: { store: ActionStore }) {
  return useIsReadOnly() ? null : <Reader store={store} />;
}

/** `enabled` false reads nothing and keeps the tree as it is, so that nothing inside is made anew when it changes. */
export function WaitingItemsProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [store] = useState(() => createActionStore(() => window.localStorage));
  useEffect(() => {
    const written = (event: StorageEvent) => {
      if (event.key !== null && event.key !== DRAFTS_KEY) return;
      const field = document.activeElement;
      store.reload(field instanceof HTMLTextAreaElement ? field.closest<HTMLElement>('li[data-row]')?.dataset.row : undefined);
    };
    window.addEventListener('storage', written);
    return () => window.removeEventListener('storage', written);
  }, [store]);
  return (
    <ActionStoreContext.Provider value={store}>
      {enabled && <GatedReader store={store} />}
      {children}
    </ActionStoreContext.Provider>
  );
}

/** Null outside the provider: a part drawn on its own has nothing to count. */
export function useOptionalActionStore(): ActionStore | null {
  return useContext(ActionStoreContext);
}

const noSubscription = () => () => {};

/** What waits, as last read; null before the first read and outside the provider. */
export function useWaitingList(): WaitingRead | null {
  const store = useOptionalActionStore();
  return useSyncExternalStore(store?.subscribe ?? noSubscription, () => store?.getState().list ?? null);
}

export function useActionStore(): ActionStore {
  const store = useContext(ActionStoreContext);
  if (!store) throw new Error('useActionStore is used outside WaitingItemsProvider');
  return store;
}

/** `select` returns a part of the state or a value made of numbers, text or truth: a new object each time would never settle. */
export function useActionState<T>(store: ActionStore, select: (state: ActionState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.getState()));
}
