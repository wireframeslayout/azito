import { useEffect, useState } from 'react';
import type { StorageFilesBackend, StorageStat } from '../files/backend/StorageFilesBackend';

export type StorageUsage = { state: 'loading' } | { state: 'ready'; stat: StorageStat } | { state: 'error' };

/**
 * The project's total size, measured once the first list is shown (`listed`) and again for every new `revision`. Going
 * to another folder changes nothing, so it does not measure: one measurement is up to ten requests to the storage.
 */
export function useStorageUsage(backend: StorageFilesBackend, listed: boolean, revision: number): StorageUsage {
  const [started, setStarted] = useState(listed);
  if (listed && !started) setStarted(true);
  const [usage, setUsage] = useState<StorageUsage>({ state: 'loading' });
  useEffect(() => {
    if (!started) return;
    let active = true;
    backend.stat('').then(
      (stat) => { if (active) setUsage({ state: 'ready', stat }); },
      () => { if (active) setUsage({ state: 'error' }); },
    );
    return () => { active = false; };
  }, [backend, started, revision]);
  return usage;
}
