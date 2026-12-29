import { useCallback, useState, useSyncExternalStore } from 'react';

interface Entry {
  /** Undefined until someone writes: each reader then has its own starting value. */
  value: unknown;
  listeners: Set<() => void>;
}

const entries = new Map<string, Entry>();

/**
 * State that everything on the screen holding the same `key` shares, such as two views of one conversation. Nothing is
 * saved: it goes with the last of them, and what is written after that is dropped.
 */
export function useSharedState<T>(key: string, initial: () => T): [T, (next: (current: T) => T) => void] {
  const [first] = useState(initial);
  const subscribe = useCallback((listener: () => void) => {
    const entry = entries.get(key) ?? { value: undefined, listeners: new Set<() => void>() };
    entries.set(key, entry);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      if (entry.listeners.size === 0) entries.delete(key);
    };
  }, [key]);
  const value = useSyncExternalStore(subscribe, () => (entries.get(key)?.value as T | undefined) ?? first);
  const set = useCallback((next: (current: T) => T) => {
    const entry = entries.get(key);
    if (!entry) return;
    entry.value = next((entry.value as T | undefined) ?? first);
    entry.listeners.forEach((listener) => listener());
  }, [key, first]);
  return [value, set];
}
