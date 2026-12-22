import { useEffect, useState } from 'react';
import type { StorageFilesBackend, StorageStat } from '../files/backend/StorageFilesBackend';

export type StorageUsage = { state: 'loading' } | { state: 'ready'; stat: StorageStat } | { state: 'error' };

/** The project's total size. `ready` holds it back until the list is shown; a new `revision` measures again. */
export function useStorageUsage(backend: StorageFilesBackend, ready: boolean, revision: number): StorageUsage {
  const [usage, setUsage] = useState<StorageUsage>({ state: 'loading' });
  useEffect(() => {
    if (!ready) return;
    let active = true;
    backend.stat('').then(
      (stat) => { if (active) setUsage({ state: 'ready', stat }); },
      () => { if (active) setUsage({ state: 'error' }); },
    );
    return () => { active = false; };
  }, [backend, ready, revision]);
  return usage;
}
